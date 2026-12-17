import { browser } from 'wxt/browser';
import { autofillGenerationQuestions, prepareGeneration } from '../../core/ai/AnswerGeneration';
import { retainedGenerationProgress, startGeneration } from '../../core/ai/GenerationSession';
import { sameRegisteredResume, type ApplicationJob } from '../../core/ai/ApplicationQueue';
import { applicationId, questionId } from '../../core/classification/ApplicationQuestions';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { resumeAnswerContext } from '../../core/classification/SavedAnswerContext';
import { applicationResumeIdentity } from '../../core/documents/ApplicationResumeIdentity';
import { resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { orderOperations } from '../../core/execution/Preflight';
import { reviewFieldIdentity } from '../../components/classification/ReviewRevision';
import { createExecutionCoordinator } from '../execution/ExecutionCoordinator';
import { readGenerationPreferences, readGenerationSession, saveGenerationSession } from '../storage/ai';
import { documentRepository, readDocumentPreferences } from '../storage/documents';
import { readApplicationResumes } from '../storage/application-resumes';
import { resumeAssociationKey, resumeAssociationRevision } from '../storage/resume-associations';
import { profileRepository } from '../storage/profiles';
import { mappingRepository } from '../storage/classification';
import { readExecutionSettings } from '../storage/execution';
import { rescanApplication, startBackgroundAutofill } from '../messaging/background-ai';
import { executionProtocolVersion, isExecutionRequest, panelResponseMs } from '../messaging/execution';
import { routeExecution } from '../messaging/execution-routing';
import { normalizeApplicationUrl, trackedJob } from '../../core/applications/identity';
import { preparationTracker, recordExecution } from './preparation';
import { assessReadiness } from '../../core/ats/Readiness';
import { issueText } from '../../models/execution';
import type { DeferredField } from '../../models/execution';
import { transition } from '../../core/applications/status';
import { migrateOllamaModel } from '../../models/ai';

export class ApplicationPaused extends Error {}
export class ApplicationRescanFailed extends Error {}

export async function prepareApplication(job: ApplicationJob, signal: AbortSignal,
  checkpoint: (patch: Partial<ApplicationJob>) => Promise<void>) {
  const { tabId, windowId, pageId, applicationUrl, applicantProfileId: profileId, requestId } = job;
  const prior = await readGenerationSession(tabId, profileId);
  if (prior?.request.requestId === requestId) {
    if (prior.status === 'prompt-ready') await startBackgroundAutofill(prior, windowId);
    return;
  }
  async function scanOriginal() {
    signal.throwIfAborted();
    const tab = await browser.tabs.get(tabId);
    if (tab.discarded) throw new ApplicationPaused('Reopen the discarded tab to revalidate the application.');
    if (tab.windowId !== windowId || tab.url && normalizeApplicationUrl(tab.url) !== applicationUrl) {
      throw new Error('The original application tab changed.');
    }
    const reply = await rescanApplication(tabId, windowId, signal, job.documentId);
    signal.throwIfAborted();
    const scan = reply.state?.latest;
    if (reply.issue || !scan || !reply.state) throw new ApplicationRescanFailed('The original application could not be rescanned.');
    if (reply.state.pageUrl !== applicationUrl || reply.state.pageId !== pageId || applicationId(scan, pageId) !== job.applicationId) {
      throw new Error('The application document changed. Scan the current page and start Autofill again.');
    }
    return scan;
  }
  const [profiles, prefs, snapshot, documentPreferences, analysis, executionSettings, initialScan] = await Promise.all([
    profileRepository.read(), job.preferences ? migrateOllamaModel(job.preferences) : readGenerationPreferences(),
    documentRepository.list(profileId), readDocumentPreferences(),
    mappingRepository.read(), readExecutionSettings(), scanOriginal(),
  ]);
  const profile = profiles.profiles.find(({ id, updatedAt }) => id === profileId && updatedAt === job.applicantProfileRevision);
  if (!profile) throw new Error('The registered applicant profile changed or was removed.');
  const resumeScope = { tabId, pageId, pageUrl: applicationUrl, profileId, applicationId: job.applicationId,
    identity: applicationResumeIdentity(initialScan, applicationUrl) };
  let execution = job.execution;
  // Only a verified operation in this job can explain a change to the website attachment.
  const attachedByJob = () => job.operations.find(({ operation }) => operation.attachment?.category === 'RESUME' &&
    execution?.results.some(({ id, status }) => id === operation.id &&
      ['FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED'].includes(status)))?.operation.attachment;
  const checkResumes = async () => {
    const resumes = await readApplicationResumes(resumeScope);
    const attached = attachedByJob();
    if (job.resumeSelection !== undefined && !sameRegisteredResume(job.resumeSelection, resumes, Boolean(attached)) ||
      job.manualJobRevision !== undefined && (resumes.jobDescription?.revision ?? null) !== job.manualJobRevision) {
      throw new Error('The registered resume or job description changed. Start Autofill again for the updated application.');
    }
    return attached && resumes.attachment?.document?.checksum !== attached.checksum ? { ...resumes, attachment: undefined } : resumes;
  };
  let resumes = await checkResumes();
  const waiting = () => resumes.associations?.tailored?.status === 'extracting' ||
    !resumes.associations?.tailored && prefs.includeResume &&
    [resumes.attachment, resumes.fallback].some((item) => item?.status === 'extracting' || item?.status === 'detected');
  if (waiting() && Date.now() - job.createdAt < 90_000) throw new ApplicationPaused('Waiting for the registered resume to finish extraction.');
  const resolved = resolveApplicationResume(resumes, snapshot, profileId, documentPreferences, prefs.includeResume);
  const savedResumeContext = resumeAnswerContext(resolved.savedResume);
  if (job.resumeRevision !== undefined && !job.resumeExtractionPending && !attachedByJob() && job.resumeRevision !== resolved.context?.revision) {
    throw new Error('The registered document evidence changed. Start Autofill again for the updated application.');
  }
  const planFor = (scan: typeof initialScan) => buildAutofillPlan({ scan, tabId, profile, documentId: pageId,
    settings: analysis.settings, mappings: analysis.mappings, documents: { snapshot, preferences: documentPreferences },
    documentRevision: resolved.context?.revision, savedResumeContext });
  const initialPlan = planFor(initialScan);
  const listing = trackedJob(initialScan, applicationUrl, true);
  const track = listing && preparationTracker(listing, profileId);
  let profileFillFailed = job.profileFillFailed;
  if (!job.preparedScan && job.operations.length) {
    const scope = { sessionId: job.profileExecutionId, planId: initialPlan.id, pageId, scanId: initialScan.id, origin: new URL(applicationUrl).origin };
    const previous = new Set(execution?.results.map(({ fieldId }) => fieldId));
    if (execution && !execution.completedAt) {
      await routeExecution({ type: 'applypilot/execution-request', action: 'finish', protocol: executionProtocolVersion,
        requestId: crypto.randomUUID(), panelId: requestId, expiresAt: Date.now() + panelResponseMs,
        tabId, windowId, profileId, profileUpdatedAt: profile.updatedAt, scope: execution.scope }, requestId, 'profile');
    }
    const live = new Map(initialScan.fields.map((field) => [field.id, field]));
    const reviewedBatch = job.operations.some(({ operation }) => operation.reviewed || operation.overwrite);
    if (reviewedBatch && !job.executionAttempts && job.operations.some(({ field }) => {
      const current = live.get(field.id);
      return !current || current.hasValue !== field.hasValue || current.valueRevision !== field.valueRevision ||
        reviewFieldIdentity(current) !== reviewFieldIdentity(field);
    })) throw new Error(issueText.STALE_SCAN);
    const operations = job.operations.flatMap((prepared) => {
      const field = live.get(prepared.field.id);
      if (!field || previous.has(field.id) || reviewFieldIdentity(prepared.field) !== reviewFieldIdentity(field) ||
        prepared.operation.overwrite && (job.executionAttempts > 0 || prepared.field.valueRevision !== field.valueRevision) ||
        prepared.operation.kind === 'ATTACH_FILE' && job.executionAttempts > 0) return [];
      return [{ ...prepared, field }];
    });
    if (!operations.length && !previous.size && !job.executionAttempts) throw new Error(issueText.STALE_SCAN);
    profileFillFailed ||= operations.length + previous.size !== job.operations.length;
    if (operations.length && job.executionAttempts < 2) {
      const planned = new Set(job.operations.map(({ operation }) => operation.fieldId));
      const deferred = initialPlan.entries.flatMap(({ status, fieldId }): DeferredField[] => {
        if (planned.has(fieldId) || !['NEEDS_REVIEW', 'AMBIGUOUS', 'UNSUPPORTED_FIELD'].includes(status)) return [];
        return [{ id: fieldId, label: live.get(fieldId)?.label ?? 'Unlabelled field',
          reason: status === 'UNSUPPORTED_FIELD' ? 'unsupported' : 'review' }];
      });
      await checkpoint({ status: 'FILLING', executionAttempts: job.executionAttempts + 1 });
      await track?.('AUTOFILL_STARTED', 'start:' + scope.sessionId);
      let journal = Promise.resolve();
      let journalFailure: unknown;
      const engine = createExecutionCoordinator((current) => {
        execution = { ...current, owner: requestId };
        const entry = execution;
        journal = journal.then(() => checkpoint({ execution: entry })).catch((error: unknown) => {
          if (!signal.aborted) journalFailure ??= error;
        });
      }, { continueOnFieldChange: true, deliver: async (request) => {
        await journal;
        if (request.action === 'begin' || request.action === 'step') {
          if (journalFailure) throw journalFailure;
          signal.throwIfAborted();
          await checkResumes();
        }
        if (!isExecutionRequest(request)) throw new Error('The registered fill plan is invalid.');
        return routeExecution(request, requestId, 'profile');
      } });
      signal.addEventListener('abort', engine.stop, { once: true });
      try {
        const priorExecution = execution;
        const result = await engine.start({ scope, tabId, windowId, profileId, profileUpdatedAt: profile.updatedAt, deferred },
          orderOperations(operations), executionSettings);
        await journal;
        if (journalFailure) throw journalFailure;
        if (result && priorExecution) {
          execution = { ...result, owner: requestId, results: [...priorExecution.results, ...result.results] };
        }
        profileFillFailed ||= result?.status !== 'COMPLETED';
        if (track && execution) {
          const saved = new Map(operations.flatMap(({ operation }) => operation.value.type === 'text' && operation.value.savedAnswer ?
            [[operation.fieldId, operation.value.savedAnswer.id] as const] : []));
          recordExecution(track, execution, { ...initialPlan, entries: initialPlan.entries.map((entry) =>
            saved.has(entry.fieldId) ? { ...entry, savedAnswerId: saved.get(entry.fieldId) } : entry) }, operations, snapshot.documents);
        }
      } finally { signal.removeEventListener('abort', engine.stop); }
    } else if (operations.length) profileFillFailed = true;
  }
  await checkpoint({ preparedScan: true, execution, profileFillFailed, status: 'VERIFYING' });
  const scan = job.operations.length ? await scanOriginal() : initialScan;
  resumes = await checkResumes();
  const current = { scan, tabId, pageId, profile, plan: planFor(scan), documents: resolved.context,
    manualJobDescription: resumes.jobDescription?.text, savedResumeContext, savedPreferences: analysis.settings.savedAnswers };
  const excludedQuestionIds = [...new Set([...job.excludedQuestionIds ?? [],
    ...job.operations.filter(({ operation }) => operation.kind === 'SET_TEXTAREA' || operation.kind === 'SET_CONTENTEDITABLE')
      .map(({ operation }) => questionId(operation.fieldId))])];
  const questions = autofillGenerationQuestions(current, prefs.textareaMode).filter(({ id }) => !excludedQuestionIds.includes(id));
  const request = prepareGeneration(current, questions.map(({ id }) => id), prefs, '', [], { allowEmpty: true });
  if (!request) throw new Error('The registered questions could not be prepared.');
  signal.throwIfAborted();
  const baseline = new Map(initialScan.fields.filter(({ visible }) => visible).map(({ id, required }) => [id, required]));
  const newFieldIds = scan.fields.filter(({ visible, id, required }) =>
    visible && (!baseline.has(id) || required && baseline.get(id) === false)).map(({ id }) => id);
  if (execution) execution = { ...execution, newFields: newFieldIds.length };
  const readiness = assessReadiness(scan, execution ?? null, new Set(newFieldIds));
  const requiredRemaining = readiness.required - readiness.completed;
  const previousAI = prior?.execution;
  const hasPreviousUndo = previousAI?.results.some(({ id, undo }) => undo && !previousAI.restorations.some((item) => item.id === id));
  const priorExecution = execution ?? (hasPreviousUndo ? previousAI : prior?.priorExecution);
  const session = { ...startGeneration({ ...request, requestId }), ...retainedGenerationProgress(prior, request, scan.fields),
    windowId, pageId, pageUrl: applicationUrl, documentId: job.documentId,
    resumeRevision: savedResumeContext, resumeAssociationKey: resumeAssociationKey(resumeScope),
    resumeAssociationRevision: resumeAssociationRevision(resumes.associations), captureDiagnostics: job.captureDiagnostics,
    priorExecution, profileFillFailed, profileFillIssue: execution?.issue, requiredRemaining, excludedQuestionIds, newFieldIds };
  await saveGenerationSession(questions.length ? session : { ...session, reconciledScanId: scan.id,
    status: profileFillFailed || requiredRemaining ? 'review-required' : 'completed' });
  if (!questions.length && readiness.required > 0 && readiness.allDetectedComplete && !readiness.issues.length &&
    scan.frames.every(({ access }) => access === 'accessible')) {
    void track?.('SCAN_COMPLETED', 'readiness:' + requestId, (record, events) => {
      transition(record, 'READY_TO_SUBMIT', 'autofill', Date.now(), events);
    }).catch(() => {});
  }
  if (questions.length) {
    void track?.('AI_GENERATION_STARTED', 'generation:' + requestId, (record) => {
      if (record.answers.some((row) => row.requestId === requestId)) return false;
      record.answers = [...record.answers, { requestId, generated: 0, approved: [], unresolved: questions.length }].slice(-500);
    }).catch(() => {});
    await startBackgroundAutofill(session, windowId);
  }
}
