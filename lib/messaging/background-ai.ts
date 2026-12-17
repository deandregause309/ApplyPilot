import { browser } from 'wxt/browser';
import { generateOllamaBatches, maxOllamaAttempts, ollama } from '../../core/ai/Ollama';
import { autofillGenerationQuestions, matchesGenerationScope, prepareGeneration, validateGeneratedAnswer,
  type CurrentApplication, type GenerationError, type GenerationRequest } from '../../core/ai/AnswerGeneration';
import { generationPending, isGeneratedExecution, type GenerationSession } from '../../core/ai/GenerationSession';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { applicationBlocksAI, employerAIRestriction } from '../../core/classification/ApplicationAIPolicy';
import { resumeAnswerContext } from '../../core/classification/SavedAnswerContext';
import { resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { applicationResumeIdentity } from '../../core/documents/ApplicationResumeIdentity';
import { readApplicationResumes } from '../storage/application-resumes';
import { resumeAssociationRevision } from '../storage/resume-associations';
import type { ResumeAssociations } from '../../models/application-resume';
import { applicationId, questionRevision } from '../../core/classification/ApplicationQuestions';
import { maxFields } from '../../models/scanner';
import { approvedOperation, preflight } from '../../core/execution/Preflight';
import type { AnswerOverride } from '../../models/classification';
import { migrateOllamaModel, ollamaPipelineRevision } from '../../models/ai';
import type { OperationResult } from '../../models/execution';
import { createExecutionCoordinator, busySession } from '../execution/ExecutionCoordinator';
import { answerDraftPrefix } from '../storage/answer-draft-migration';
import { migrateQueueSessions, pendingAutomaticSessions, readGenerationSession, sessionPrefix, updateGenerationSession } from '../storage/ai';
import { readQueueRecord, watchQueueRecords } from '../storage/application-queue';
import { mappingRepository } from '../storage/classification';
import { documentRepository, readDocumentPreferences } from '../storage/documents';
import { readExecutionSettings } from '../storage/execution';
import { profileRepository } from '../storage/profiles';
import { traceAutofill } from './AutofillTrace';
import { executionProtocolVersion, panelResponseMs } from './execution';
import { routeExecution } from './execution-routing';
import { routeScan } from './scan-routing';
import { normalizeApplicationUrl, trackedJob } from '../../core/applications/identity';
import { preparationTracker, recordExecution } from '../applications/preparation';
import { applicationJobKey, compareQuestionTurns, type ApplicationJob } from '../../core/ai/ApplicationQueue';
import { assessReadiness } from '../../core/ats/Readiness';

const alarmName = 'applypilot-local-ai-recovery';
class ScanUnavailable extends Error {}
class DiscardedApplication extends Error {}
const jobs = new Map<string, { tabId: number; pageId?: string; pageUrl?: string; createdAt: string;
  controller: AbortController; stop?: () => void }>();
const verifiedAnswer = ({ status, verification }: Pick<OperationResult, 'status' | 'verification'>) =>
  (status === 'FILLED' || status === 'ALREADY_CORRECT') && verification === 'verified';
const maxFillAttempts = 2;

async function applicationDrafts(request: GenerationRequest) {
  const { tabId, profileId, applicationId } = request.scope;
  const key = answerDraftPrefix + tabId + '.' + profileId;
  const stored = (await browser.storage.session.get(key))[key] as
    { scope?: string; drafts?: Record<string, { override: AnswerOverride }> } | undefined;
  return stored?.scope === JSON.stringify([applicationId, profileId]) ? stored.drafts : undefined;
}

function protectsAnswer(existing?: AnswerOverride) {
  return Boolean(existing && (existing.source === 'override' || existing.skip || existing.savedAnswerId ||
    existing.review === 'rejected' || existing.proposal && existing.proposal.updatedAt !== existing.proposal.createdAt));
}

const updater = ({ request }: GenerationSession) => (change: Parameters<typeof updateGenerationSession>[3]) =>
  updateGenerationSession(request.scope.tabId, request.scope.profileId, request.requestId, change);

async function cancelPreviousPipeline(session: GenerationSession) {
  await updater(session)((active) => generationPending(active) ? {
    ...active, status: 'cancelled', pendingResponse: undefined, processing: undefined,
    execution: active.execution && busySession(active.execution) ?
      { ...active.execution, status: 'FAILED', completedAt: Date.now() } : active.execution,
  } : undefined);
}

export async function rescanApplication(tabId: number, windowId: number, signal: AbortSignal, documentId?: string) {
  const scan = () => routeScan({ type: 'applypilot/scanner-request', action: 'scan', tabId, windowId,
    requestId: crypto.randomUUID() }, 'scanned-tab', documentId);
  let reply = await scan();
  // A live form can briefly report the tab as loading while Chrome finishes network requests.
  for (const delay of [250, 750, 1500]) {
    if (!reply.issue || !['tab-changed', 'timeout', 'scan-execution', 'content-unavailable'].includes(reply.issue)) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    signal.throwIfAborted();
    reply = await scan();
  }
  return reply;
}

async function contextFor(session: GenerationSession, signal: AbortSignal) {
  const { request, windowId } = session;
  const { tabId, profileId } = request.scope;
  if (windowId === undefined) throw new Error('The application tab changed. Scan it again.');
  const tab = await browser.tabs.get(tabId);
  if (tab.discarded) throw new DiscardedApplication('Reopen the discarded application tab to revalidate it.');
  if (tab.windowId !== windowId) throw new Error('The application tab changed. Scan it again.');
  if ([tab.pendingUrl, tab.url].some((url) => url && normalizeApplicationUrl(url) !== session.pageUrl)) {
    throw new Error('The application URL changed. Scan the current page and retry.');
  }
  const settings = request.preferences;
  const [profiles, stored, preferences, analysis, reply] = await Promise.all([
    profileRepository.read(), documentRepository.list(profileId), readDocumentPreferences(), mappingRepository.read(),
    rescanApplication(tabId, windowId, signal, session.documentId),
  ]);
  signal.throwIfAborted();
  const profile = profiles.profiles.find(({ id }) => id === profileId);
  const scan = reply.state?.latest;
  if (!profile) throw new Error('The applicant profile was removed. Scan the application and retry.');
  if (!scan || !reply.state || reply.issue) {
    if (reply.issue === 'tab-changed' || session.documentId && reply.issue === 'content-unavailable') {
      throw new Error('The application document changed or is unavailable. Scan it again.');
    }
    const message = `The application could not be rescanned (${reply.issue ?? 'no scan'}). Scan the page and retry.`;
    if (!reply.issue || ['timeout', 'scan-execution', 'content-unavailable'].includes(reply.issue)) throw new ScanUnavailable(message);
    throw new Error(message);
  }
  if (session.pageUrl !== reply.state.pageUrl) throw new Error('The application URL changed. Scan the current page and retry.');
  const pageUrl = reply.state.pageUrl ?? scan.application.url;
  const pageId = reply.state.pageId;
  if (session.pageId && session.pageId !== pageId) throw new Error('The application document changed. Scan it again.');
  const resumes = pageUrl ? await readApplicationResumes({ tabId, profileId, pageId, pageUrl, applicationId: applicationId(scan, pageId),
    identity: applicationResumeIdentity(scan, pageUrl) }) : {};
  const resolved = resolveApplicationResume(resumes, stored, profileId, preferences, settings.includeResume);
  if (session.resumeAssociationRevision !== undefined && session.resumeAssociationRevision !== resumeAssociationRevision(resumes.associations)) {
    throw new Error('The application resume selection changed. Retry Autofill Application.');
  }
  const savedResumeContext = resumeAnswerContext(resolved.savedResume);
  if (session.resumeRevision !== savedResumeContext) throw new Error('The application resume changed. Scan the application and retry.');
  const current = { tabId, profile, scan, pageId, documents: resolved.context, manualJobDescription: resumes.jobDescription?.text,
    savedResumeContext, savedPreferences: analysis.settings.savedAnswers };
  if (!matchesGenerationScope(request, current)) throw new Error('The application, applicant or resume context changed. Scan and retry.');
  if (applicationBlocksAI(scan, current.manualJobDescription)) throw new Error(employerAIRestriction);
  const plan = { scan, tabId, profile, documentId: current.pageId, settings: analysis.settings, mappings: analysis.mappings,
    documents: { snapshot: stored, preferences }, documentRevision: current.documents?.revision,
    jobRevision: request.scope.jobRevision, savedResumeContext };
  return { current, plan, windowId, pageUrl };
}

function backgroundEngine(session: GenerationSession, slot: 'execution' | 'priorExecution' = 'execution') {
  const update = updater(session);
  const initial = session[slot];
  const owner = initial?.owner ?? session.request.requestId;
  let writes = Promise.resolve<unknown>(undefined);
  const engine = createExecutionCoordinator((execution) => {
    writes = writes.then(() => update((active) => ({ ...active, [slot]: { ...execution, owner } })));
  }, { initial, append: slot === 'execution', continueOnFieldChange: true,
    stepResponseMs: slot === 'execution' ? 2 * panelResponseMs : undefined,
    deliver: async (request) => {
      const background = slot === 'execution' ? true : 'profile';
      if (background !== true || request.action !== 'step') return routeExecution(request, owner, background);
      // Persist the operation ID and scope before the original document can write a value.
      await writes;
      const reply = await routeExecution(request, owner, true);
      if (reply.issue !== 'CONTENT_TIMEOUT' && reply.issue !== 'CHANNEL_CLOSED' && reply.issue !== 'TRANSPORT_ERROR') return reply;
      const { id, fieldId, frameId } = request.operation;
      const { result } = await routeExecution({ ...request, action: 'recover', operationId: id, requestId: crypto.randomUUID() }, owner, true);
      return result?.valueRevision && result.fieldId === fieldId && result.frameId === frameId && verifiedAnswer(result) ?
        { ...reply, issue: null, result } : reply;
    } });
  return { engine, flushed: () => writes };
}

async function fillQuestion(session: GenerationSession, batch: GenerationRequest, answer: unknown,
  execution: ReturnType<typeof backgroundEngine>, signal: AbortSignal): Promise<GenerationError | undefined> {
  const [question] = batch.questions;
  if (!question) return;
  const { request } = session;
  const { current, plan: inputs, windowId } = await contextFor(session, signal);
  const { tabId, profile, scan, pageId } = current;
  const update = updater(session);
  const field = scan.fields.find(({ id }) => id === question.fieldId);
  const imported = ollama.importResponse(JSON.stringify({ schemaVersion: 1, requestId: request.requestId, answers: [answer] }),
    { ...batch, requestId: request.requestId }, { ...current, plan: buildAutofillPlan(inputs) });
  if (!imported.ok) return imported.error;
  const [validated] = imported.value.response.answers;
  if (!validated || !field) return imported.value.issues[0] ?? { code: 'execution-failed', questionId: question.id,
    message: 'The textarea is no longer available in this application.' };
  const proposed = imported.value.overrides[field.id];
  if (!await update((active) => active.status === 'generating' ?
    { ...active, answers: [...active.answers.filter(({ questionId }) => questionId !== validated.questionId), validated] } : undefined)) return;
  if (validated.status === 'needs_information') return;
  if (!proposed) return { code: 'stale-scope', questionId: question.id,
    message: 'The textarea changed before filling. Its current value was kept.' };
  const draftKey = answerDraftPrefix + tabId + '.' + profile.id;
  return navigator.locks.request(draftKey, async (): Promise<GenerationError | undefined> => {
    if (protectsAnswer((await applicationDrafts(request))?.[field.id]?.override)) {
      return { code: 'stale-scope', questionId: question.id, message: 'A manual answer or field choice was kept.' };
    }
    const plan = buildAutofillPlan({ ...inputs, overrides: { [field.id]: proposed }, automaticTextarea: field.id });
    const entry = plan.entries.find(({ fieldId }) => fieldId === field.id);
    const operation = entry && approvedOperation(entry, field, proposed, undefined, true);
    const origin = preflight(plan, scan, tabId, pageId, profile);
    if (!origin || !operation) return { code: 'execution-failed', questionId: question.id,
      message: entry?.warnings[0] ?? 'The validated answer could not be added to the current fill plan.' };
    const settings = await readExecutionSettings();
    signal.throwIfAborted();
    if (!await update((active) => active.status === 'generating' && (active.fillAttempts?.[question.id] ?? 0) < maxFillAttempts ?
      { ...active, processing: { ids: [question.id], stage: 'filling' },
        fillAttempts: { ...active.fillAttempts, [question.id]: (active.fillAttempts?.[question.id] ?? 0) + 1 } } : undefined)) {
      return { code: 'execution-failed', questionId: question.id, message: 'The textarea write exhausted its retry budget.' };
    }
    const scope = { sessionId: request.requestId, planId: plan.id, pageId, scanId: scan.id, origin };
    traceAutofill('AI_TEXTAREA_FILL_STARTED', { requestId: request.requestId, tabId, fieldIds: [field.id] });
    const result = await execution.engine.start({ scope, tabId, windowId, profileId: profile.id, profileUpdatedAt: profile.updatedAt,
      deferred: [] }, [operation], { ...settings, retries: 0, rescan: true });
    await execution.flushed();
    const last = result?.results.findLast((row) => row.fieldId === field.id);
    if (last?.valueRevision && verifiedAnswer(last)) {
      await update((active) => ({ ...active, filledValueRevisions: { ...active.filledValueRevisions, [field.id]: last.valueRevision! } }));
      traceAutofill('AI_TEXTAREA_VERIFIED', { requestId: request.requestId, tabId, fieldIds: [field.id], count: 1 });
      return;
    }
    const reason = last?.status ?? result?.issue;
    return { code: 'execution-failed', questionId: question.id,
      message: 'The textarea write could not be verified' + (reason ? ' (' + reason + ').' : '.') };
  }).catch((error: unknown): GenerationError => {
    signal.throwIfAborted();
    return { code: 'execution-failed', questionId: question.id,
      message: error instanceof Error ? error.message : 'The textarea write could not be completed.' };
  });
}

async function resume(candidate: GenerationSession) {
  let { request } = candidate;
  if (request.pipelineRevision !== ollamaPipelineRevision) return cancelPreviousPipeline(candidate);
  const { tabId } = request.scope;
  if (jobs.has(request.requestId)) return;
  const controller = new AbortController();
  const { signal } = controller;
  jobs.set(request.requestId, { tabId, pageId: candidate.pageId, pageUrl: candidate.pageUrl, createdAt: candidate.createdAt, controller });
  const update = updater(candidate);
  try {
    const session = await readGenerationSession(tabId, request.scope.profileId);
    if (!session || session.request.requestId !== request.requestId || session.status !== 'generating') return;
    const applicationJob = await readQueueRecord<ApplicationJob>(applicationJobKey(tabId));
    if (applicationJob?.requestId === request.requestId &&
      (applicationJob.status === 'CANCELLED' || applicationJob.replacementTabId !== undefined)) {
      await cancelBackgroundAutofill(session);
      return;
    }
    // The inference lock is held here. Upgrade only the next turn's request snapshots.
    const preferences = migrateOllamaModel(session.request.preferences);
    const reconciliation = session.reconciliationRequest;
    request = { ...session.request, preferences };
    let extra = reconciliation && { ...reconciliation, preferences: migrateOllamaModel(reconciliation.preferences) };
    if (!await update((active) => active.status === 'generating' ? {
      ...active, request, reconciliationRequest: extra, lastTurnAt: Date.now(), availableAt: undefined, pausedReason: undefined,
    } : undefined)) return;
    session.request = request;
    const completed = new Set(session.completedQuestions);
    traceAutofill('AI_GENERATION_STARTED', { tabId, requestId: request.requestId, count: request.questions.length - completed.size });
    // The original document can return a verified write when the previous worker missed its reply.
    const interrupted = session.execution;
    if (interrupted && busySession(interrupted)) {
      const owner = interrupted.owner ?? request.requestId;
      const envelope = { type: 'applypilot/execution-request' as const,
        protocol: executionProtocolVersion, panelId: request.requestId,
        scope: interrupted.scope, tabId, windowId: interrupted.windowId, profileId: interrupted.profileId,
        profileUpdatedAt: interrupted.profileUpdatedAt };
      const operation = interrupted.operations.at(-1);
      let results = interrupted.results;
      if (operation && !results.some(({ id }) => id === operation.id)) {
        const { result } = await routeExecution({ ...envelope, action: 'recover', operationId: operation.id,
          requestId: crypto.randomUUID(), expiresAt: Date.now() + panelResponseMs }, owner, true);
        if (result?.fieldId === operation.fieldId && result.frameId === operation.frameId && result.valueRevision && verifiedAnswer(result)) {
          results = [...results, result];
        }
      }
      await routeExecution({ ...envelope, action: 'finish', requestId: crypto.randomUUID(),
        expiresAt: Date.now() + panelResponseMs }, owner, true);
      session.execution = { ...interrupted, results, status: 'FAILED', completedAt: Date.now(), currentField: null };
      await update((active) => ({ ...active, execution: session.execution }));
    }
    const execution = backgroundEngine(session);
    const job = jobs.get(request.requestId);
    if (job) job.stop = execution.engine.stop;
    let application: CurrentApplication | undefined;
    let work = request.questions;
    for (let index = 0; ; index++) {
      if (index === work.length) {
        if (session.reconciliationPass || extra || request.regenerate?.length) break;
        const { current, plan } = await contextFor(session, signal);
        application = { ...current, plan: buildAutofillPlan(plan) };
        const drafts = await applicationDrafts(request);
        const known = new Set(request.questions.map(({ id }) => id));
        const ids = autofillGenerationQuestions(application, request.preferences.textareaMode).filter(({ id, fieldId }) =>
          !known.has(id) && !session.excludedQuestionIds?.includes(id) && !protectsAnswer(drafts?.[fieldId]?.override)).slice(0, maxFields - known.size).map(({ id }) => id);
        const checkpoint = await readGenerationSession(tabId, request.scope.profileId);
        if (checkpoint?.request.requestId !== request.requestId || checkpoint.status !== 'generating') return;
        const retry = new Set(checkpoint.issues.filter(({ kind }) => kind === 'scan-unavailable').map(({ questionId }) => questionId));
        const recoverable = request.questions.filter(({ id }) => retry.has(id));
        for (const { id } of recoverable) completed.delete(id);
        extra = ids.length ? prepareGeneration(application, ids, request.preferences) ?? undefined : undefined;
        if (extra) request = { ...request, questions: [...request.questions, ...extra.questions] };
        work = [...request.questions, ...recoverable];
        if (!await update((active) => active.status === 'generating' ?
          { ...active, request, reconciliationRequest: extra, reconciliationPass: true, completedQuestions: [...completed],
            issues: active.issues.filter(({ questionId }) => !retry.has(questionId)) } : undefined)) return;
        session.reconciliationPass = true;
        if (index === work.length) break;
      }
      const question = work[index]!;
      const { id, revision, fieldId } = question;
      if (completed.has(id)) continue;
      signal.throwIfAborted();
      const settle = async (issues: GenerationError[]) => {
        completed.add(id);
        if (await update((active) => active.status === 'generating' ? { ...active, completedQuestions: [...completed],
          questionsProcessed: completed.size, processing: undefined, issues: [...active.issues, ...issues.map(({ claims, ...issue }) => ({
            ...issue, ...(active.captureDiagnostics && { claims }),
          }))] } : undefined)) return;
        controller.abort();
        signal.throwIfAborted();
      };
      const attempts = session.dispatchCounts?.[id] ?? 0;
      try {
        const { current, plan } = await contextFor(session, signal);
        application = { ...current, plan: buildAutofillPlan(plan) };
      } catch (error) {
        if (!(error instanceof ScanUnavailable)) throw error;
        await settle([{ questionId: id, code: 'execution-failed', kind: 'scan-unavailable', message: error.message }]);
        return;
      }
      const context = application;
      const answer = session.answers.find(({ questionId }) => questionId === id);
      if (answer?.status === 'needs_information' || answer && session.execution?.results.some((row) =>
        row.fieldId === fieldId && row.valueRevision && verifiedAnswer(row))) {
        await settle([]);
        return;
      }
      const source = extra?.questions.some((item) => item.id === id) ? extra : request;
      if (protectsAnswer((await applicationDrafts(request))?.[fieldId]?.override) ||
        !autofillGenerationQuestions(context, source.regenerate?.includes(id) ? 'ALL_TEXTAREAS' : request.preferences.textareaMode,
          true, undefined, false, source.applicant.additionalFacts)
        .some((eligible) => eligible.id === id && eligible.revision === revision)) {
        await settle([{ questionId: id, code: 'stale-scope', message: 'The field changed before generation. Its current value was kept.' }]);
        return;
      }
      if (attempts >= maxOllamaAttempts && !answer) {
        await settle([{ questionId: id, code: 'generation-failed', message: 'Ollama was interrupted and the question exhausted its retry budget.' }]);
        return;
      }
      const writeIssues: GenerationError[] = [];
      const apply = async (answer: unknown, batch: GenerationRequest) => {
        try {
          if (!answer || typeof answer !== 'object') return;
          const checked = validateGeneratedAnswer(answer as Record<string, unknown>, batch, question);
          if (!checked.ok) {
            writeIssues.push(checked.error);
            return;
          }
          if (!await update((active) => active.status === 'generating' ? { ...active,
            answers: [...active.answers.filter(({ questionId }) => questionId !== id), checked.value] } : undefined)) return;
          if (checked.value.status === 'needs_information') return;
          const issue = await fillQuestion(session, batch, checked.value, execution, signal);
          if (issue) writeIssues.push({ ...issue, questionId: issue.questionId ?? id });
        } catch (error) {
          if (!(error instanceof ScanUnavailable)) throw error;
          writeIssues.push({ questionId: id, code: 'execution-failed', message: error.message });
        }
      };
      const batch = { ...source, questions: [question] };
      if (answer) {
        await apply(answer, batch);
        await settle(writeIssues);
        return;
      }
      const { issues } = await generateOllamaBatches(batch, signal, async () => {}, {
        attempts: maxOllamaAttempts - attempts,
        dispatch: async (generate) => {
          const queued = Date.now();
          await update((active) => active.status === 'generating' ? { ...active, processing: { ids: [id], stage: 'queued' } } : undefined);
          return navigator.locks.request('applypilot-ollama-generation', { signal }, async () => {
            signal.throwIfAborted();
            if (!await update((active) => active.status === 'generating' ? { ...active,
              dispatchCounts: { ...active.dispatchCounts, [id]: (active.dispatchCounts?.[id] ?? 0) + 1 },
              queueWaitMs: { ...active.queueWaitMs, [id]: (active.queueWaitMs?.[id] ?? 0) + Date.now() - queued } } : undefined)) {
              controller.abort();
              signal.throwIfAborted();
            }
            // Keep Chrome awake during the bounded model request. Queued jobs can recover from storage.
            const heartbeat = setInterval(() => { void browser.runtime.getPlatformInfo().catch(() => {}); }, 20_000);
            try { return await generate(); }
            finally { clearInterval(heartbeat); }
          });
        },
        evidence: async (ids, { messages, rawResponse, resumeContext, jobContext, ...diagnostics }) => {
          void rawResponse; void resumeContext; void jobContext;
          await update((active) => active.status === 'generating' ? { ...active,
            ...(active.captureDiagnostics && { lastPrompt: messages }),
            requestEvidence: { ...active.requestEvidence, ...Object.fromEntries(ids.map((id) => [id, diagnostics])) },
          } : undefined);
        },
        inspect: session.captureDiagnostics ? async (id, attempt) => {
          await update((active) => active.status === 'generating' ? { ...active,
            draftAttempts: { ...active.draftAttempts, [id]: [...active.draftAttempts?.[id] ?? [], attempt].slice(-maxOllamaAttempts) },
          } : undefined).catch(() => {});
        } : undefined,
        stage: async (ids, stage) => {
          await update((active) => active.status === 'generating' ? { ...active, processing: { ids, stage } } : undefined);
        },
        validate: (output, batch) => {
          const validated = ollama.importResponse(output, batch, context);
          return validated.ok ? { issues: validated.value.issues, answers: validated.value.response.answers } :
            { issues: batch.questions.map(({ id }) => ({ ...validated.error, questionId: id })) };
        },
        answer: apply,
        record: async (attempts) => {
          await update((active) => active.status === 'generating' ?
            { ...active, questionAttempts: { ...active.questionAttempts, ...attempts,
              [id]: { ...attempts[id]!, attempts: active.dispatchCounts?.[id] ?? attempts[id]!.attempts } } } : undefined);
        },
      });
      const transient = issues.some(({ kind }) => kind === 'transient');
      if (transient && !(session.transientRetries?.[id])) {
        await update((active) => active.status === 'generating' ? { ...active, processing: { ids: [id], stage: 'queued' },
          transientRetries: { ...active.transientRetries, [id]: 1 },
          availableAt: Date.now() + 3_000, pausedReason: 'Waiting for Local AI to recover.',
          dispatchCounts: { ...active.dispatchCounts, [id]: 0 } } : undefined);
        return;
      }
      await settle([...issues, ...writeIssues]);
      return;
    }
    // The journal records what happened during the write. The scanned value revision
    // establishes whether that exact value is still present at completion.
    const stored = await readGenerationSession(tabId, request.scope.profileId);
    if (stored?.request.requestId !== request.requestId || stored.status !== 'generating') return;
    if (!await update((active) => active.status === 'generating' ?
      { ...active, processing: { ids: [], stage: 'verifying' } } : undefined)) return;
    let finalContext = await contextFor(session, signal);
    const recoveryIssues = new Map<string, GenerationError>();
    for (const answer of stored.answers) {
      if (answer.status === 'needs_information') continue;
      const question = request.questions.find(({ id }) => id === answer.questionId);
      const field = finalContext.current.scan.fields.find(({ id }) => id === question?.fieldId);
      if (!question || field?.hasValue !== false || questionRevision(field) !== question.revision ||
        (stored.fillAttempts?.[question.id] ?? 0) >= maxFillAttempts ||
        stored.issues.some(({ code, questionId }) => code === 'stale-scope' && questionId === question.id)) continue;
      const source = extra?.questions.some(({ id }) => id === question.id) ? extra : request;
      const failure = await fillQuestion(session, { ...source, questions: [question] }, answer, execution, signal);
      if (failure) recoveryIssues.set(question.id, failure);
    }
    if (stored.answers.some(({ status }) => status !== 'needs_information')) finalContext = await contextFor(session, signal);
    application = { ...finalContext.current, plan: buildAutofillPlan(finalContext.plan) };
    const finalScan = application.scan;
    const known = new Set(request.questions.map(({ id }) => id));
    const drafts = await applicationDrafts(request);
    const late = request.regenerate?.length ? [] : autofillGenerationQuestions(application, request.preferences.textareaMode)
      .filter(({ id, fieldId }) => !known.has(id) && !session.excludedQuestionIds?.includes(id) && !protectsAnswer(drafts?.[fieldId]?.override));
    await update((active) => {
      if (active.status !== 'generating') return;
      const verifiedIds = new Set<string>();
      const allIssues = [...active.issues];
      const revisions = { ...active.filledValueRevisions };
      for (const question of request.questions) {
        const { id, fieldId, revision } = question;
        const answer = active.answers.find(({ questionId }) => questionId === id);
        const result = active.execution?.results.findLast((row) => row.fieldId === fieldId);
        const field = finalScan.fields.find(({ id }) => id === fieldId);
        if (field?.hasValue && !field.invalid && !field.adapter?.invalid && questionRevision(field) === revision &&
          result?.valueRevision && result.valueRevision === field.valueRevision && verifiedAnswer(result)) {
          revisions[fieldId] = result.valueRevision;
          verifiedIds.add(id);
        } else {
          delete revisions[fieldId];
          if (answer && answer.status !== 'needs_information' && !allIssues.some(({ questionId, code }) =>
            questionId === id && code === 'stale-scope')) {
            allIssues.push(recoveryIssues.get(id) ?? { questionId: id, code: 'execution-failed',
              message: field?.hasValue ? 'The field now contains a different or invalid value. Its current value was kept.' :
                field ? 'The validated answer could not be verified in the current textarea.' : 'The textarea is no longer present on the application.' });
          }
        }
      }
      const verified = verifiedIds.size;
      const issues = allIssues.filter(({ code, questionId }) => code !== 'execution-failed' || !questionId || !verifiedIds.has(questionId));
      for (const { id } of late) issues.push({ questionId: id, code: 'stale-scope',
        message: 'The question appeared after the additional scan. Run Autofill again to answer it.' });
      const complete = verified === request.questions.length && !issues.length && !active.profileFillFailed &&
        active.answers.every(({ status }) => status === 'ready');
      const failureStage = issues.some(({ code }) => code === 'execution-failed') ? 'execution' :
        issues.some(({ code }) => code === 'generation-failed' || code === 'invalid-response') ? 'generation' : 'validation';
      const readiness = assessReadiness(finalScan, active.execution ?? active.priorExecution ?? null, new Set());
      const requiredRemaining = readiness.required - readiness.completed;
      return { ...active, questionsProcessed: request.questions.length, processing: undefined, issues, requiredRemaining,
        reconciledScanId: finalScan.id, filledValueRevisions: revisions,
        lateQuestionRevisions: Object.fromEntries(late.map(({ id, revision }) => [id, revision])),
        status: complete ? 'completed' : verified ? 'review-required' : issues.length ? 'failed' : 'needs-information',
        failureStage: issues.length ? failureStage : undefined,
        error: !verified && issues.length ? issues[0]?.message : undefined };
    });
    const listing = session.pageUrl && application && trackedJob(application.scan, session.pageUrl, true);
    if (listing) {
      const final = await readGenerationSession(tabId, request.scope.profileId);
      if (final?.request.requestId === request.requestId) {
        const generated = final.answers.filter(({ status }) => status !== 'needs_information').length;
        const completeIds = new Set(final.answers.filter(({ status }) => status === 'ready').map(({ questionId }) => questionId));
        const unresolved = request.questions.filter(({ id, fieldId }) =>
          !completeIds.has(id) || !final.filledValueRevisions?.[fieldId]).length;
        const track = preparationTracker(listing, request.scope.profileId);
        if (final.execution && application?.plan) {
          recordExecution(track, { ...final.execution, status: final.status === 'completed' ? 'COMPLETED' : 'COMPLETED_WITH_ERRORS' },
            application.plan, [], []);
        }
        void track('AI_ANSWERS_IMPORTED', 'autofill:' + request.requestId, (record) => {
          const summary = record.answers.find(({ requestId }) => requestId === request.requestId);
          if (summary) Object.assign(summary, { generated, unresolved });
        });
      }
    }
  } catch (error) {
    if (error instanceof DiscardedApplication && !signal.aborted) {
      await update((active) => active.status === 'generating' ? { ...active, processing: undefined,
        pausedReason: error.message, availableAt: Date.now() + 30_000 } : undefined);
      return;
    }
    await update((active) => ['generating', 'response-ready', 'applying'].includes(active.status) ? { ...active,
      status: signal.aborted ? 'cancelled' : 'failed', pendingResponse: undefined,
      processing: undefined, failureStage: signal.aborted ? undefined : 'preflight',
      issues: signal.aborted ? active.issues : [...active.issues, ...active.request.questions
        .filter(({ id }) => !active.completedQuestions?.includes(id))
        .map(({ id }) => ({ questionId: id, code: 'stale-scope' as const,
          message: error instanceof Error ? error.message : 'The application could not be rechecked.' }))],
      error: signal.aborted ? undefined : error instanceof Error ? error.message : 'Local AI generation failed.' } : undefined);
  } finally { jobs.delete(request.requestId); }
}

export async function startBackgroundAutofill(session: GenerationSession, windowId: number) {
  if (session.request.pipelineRevision !== ollamaPipelineRevision) {
    await cancelPreviousPipeline(session);
    return false;
  }
  await browser.alarms.create(alarmName, { periodInMinutes: 0.5 });
  if (!await updater(session)((active) => active.status === 'prompt-ready' ?
    { ...active, status: 'generating', windowId, startedAt: Date.now(), processing: { ids: [], stage: 'queued' } } : undefined)) {
    const existing = await readGenerationSession(session.request.scope.tabId, session.request.scope.profileId);
    if (existing?.request.requestId !== session.request.requestId || existing.status === 'cancelled') return false;
  }
  kickInferenceQueue();
  return true;
}

let pumping = false;
let wakeRequested = false;
function kickInferenceQueue() {
  wakeRequested = true;
  if (pumping) return;
  pumping = true;
  void navigator.locks.request(alarmName, async () => {
    do {
      wakeRequested = false;
      const sessions = await pendingAutomaticSessions();
      const now = Date.now();
      const next = sessions.filter(({ status, availableAt }) =>
        (status === 'prompt-ready' || status === 'generating') && (availableAt ?? 0) <= now)
        .sort(compareQuestionTurns)[0];
      if (next) {
        wakeRequested = true;
        if (next.status === 'prompt-ready') await startBackgroundAutofill(next, next.windowId!);
        else await resume(next);
      } else if (!sessions.length) await browser.alarms.clear(alarmName);
      else {
        const nextTime = Math.min(...sessions.map(({ availableAt }) => availableAt ?? Infinity));
        if (Number.isFinite(nextTime)) setTimeout(kickInferenceQueue, Math.max(50, nextTime - Date.now()));
      }
    } while (wakeRequested);
  }).catch((error: unknown) => { wakeRequested = false; console.error(error); }).finally(() => {
    pumping = false;
    if (wakeRequested) kickInferenceQueue();
  });
}

export function installBackgroundAIRecovery() {
  watchQueueRecords(sessionPrefix, () => {
    if (!pumping) kickInferenceQueue();
  });
  browser.alarms.onAlarm.addListener(({ name }) => { if (name === alarmName) kickInferenceQueue(); });
  browser.tabs.onUpdated.addListener((_id, change) => { if (change.discarded === false) kickInferenceQueue(); });
  const recover = async () => {
    await migrateQueueSessions();
    if ((await pendingAutomaticSessions()).length && !await browser.alarms.get(alarmName)) {
      await browser.alarms.create(alarmName, { periodInMinutes: 0.5 });
    }
    kickInferenceQueue();
  };
  browser.runtime.onStartup.addListener(() => { void recover().catch(console.error); });
  void recover().catch(console.error);
}

export function stopBackgroundAIForTab(tabId: number, pageId?: string, observedAt = Date.now(), nextPageUrl?: string) {
  const applies = (jobPageId: string | undefined, createdAt: string, pageUrl?: string) =>
    (!pageId || jobPageId === pageId) && Date.parse(createdAt) <= observedAt && (!nextPageUrl || pageUrl !== nextPageUrl);
  for (const job of jobs.values()) {
    if (job.tabId !== tabId || !applies(job.pageId, job.createdAt, job.pageUrl)) continue;
    job.stop?.();
    job.controller.abort();

  }
  void pendingAutomaticSessions().then(async (sessions) => {
    for (const session of sessions.filter(({ request, pageId: id, createdAt, pageUrl }) => request.scope.tabId === tabId &&
      applies(id, createdAt, pageUrl))) await cancelBackgroundAutofill(session);
  }).catch(() => {});
}

export function stopBackgroundAIForResume(key: string) {
  void pendingAutomaticSessions().then(async (sessions) => {
    const matching = sessions.filter((session) => session.resumeAssociationKey === key);
    if (!matching.length) return;
    const revision = resumeAssociationRevision((await browser.storage.local.get(key))[key] as ResumeAssociations | undefined);
    await Promise.all(matching.filter((session) => session.resumeAssociationRevision !== revision).map(cancelBackgroundAutofill));
  }).catch(() => {});
}

export async function cancelBackgroundAutofill(session: GenerationSession) {
  const requestId = session.request.requestId;
  const job = jobs.get(requestId);
  const cancelled = await updater(session)((active) => generationPending(active) ?
    { ...active, status: 'cancelled', pendingResponse: undefined, processing: undefined } : undefined);
  if (!cancelled) return false;
  job?.stop?.();
  job?.controller.abort();

  return true;
}

export async function undoBackgroundAutofill(tabId: number, profileId: string, requestId: string, aiOnly = false) {
  return await navigator.locks.request(`background-ai-undo:${requestId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    const active = await readGenerationSession(tabId, profileId);
    if (!active || active.request.requestId !== requestId ||
      ['prompt-ready', 'generating', 'response-ready', 'applying'].includes(active.status) ||
      (await profileRepository.read()).activeProfileId !== profileId) return false;
    let restored = false;
    for (const slot of ['execution', 'priorExecution'] as const) {
      const execution = active[slot];
      if (!execution || execution.tabId !== tabId || execution.profileId !== profileId ||
        execution.windowId !== active.windowId || busySession(execution) ||
        slot === 'priorExecution' && (!execution.owner || aiOnly && !isGeneratedExecution(execution))) continue;
      // The content script rechecks the original execution owner, page and live field value.
      const undo = backgroundEngine(active, slot);
      restored = Boolean(await undo.engine.undo()) || restored;
      await undo.flushed();
    }
    return restored;
  });
}
