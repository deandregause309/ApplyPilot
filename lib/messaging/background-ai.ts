import { browser } from 'wxt/browser';
import { generateOllamaBatches, maxOllamaAttempts, ollama } from '../../core/ai/Ollama';
import { autofillGenerationQuestions, matchesGenerationScope, type CurrentApplication, type GenerationError, type GenerationRequest } from '../../core/ai/AnswerGeneration';
import { generationPending, isGeneratedExecution, type GenerationSession } from '../../core/ai/GenerationSession';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { applicationBlocksAI, employerAIRestriction } from '../../core/classification/ApplicationAIPolicy';
import { resumeAnswerContext } from '../../core/classification/SavedAnswerContext';
import { resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { applicationResumeIdentity } from '../../core/documents/ApplicationResumeIdentity';
import { readApplicationResumes } from '../storage/application-resumes';
import { resumeAssociationRevision } from '../storage/resume-associations';
import type { ResumeAssociations } from '../../models/application-resume';
import { applicationId } from '../../core/classification/ApplicationQuestions';
import { approvedOperation, preflight } from '../../core/execution/Preflight';
import type { AnswerOverride } from '../../models/classification';
import { ollamaPipelineRevision } from '../../models/ai';
import type { OperationResult } from '../../models/execution';
import { createExecutionCoordinator, busySession } from '../execution/ExecutionCoordinator';
import { answerDraftPrefix } from '../storage/answer-draft-migration';
import { pendingAutomaticSessions, readGenerationPreferences, readGenerationSession, updateGenerationSession } from '../storage/ai';
import { mappingRepository } from '../storage/classification';
import { documentRepository, readDocumentPreferences } from '../storage/documents';
import { readExecutionSettings } from '../storage/execution';
import { profileRepository } from '../storage/profiles';
import { traceAutofill } from './AutofillTrace';
import { executionProtocolVersion, panelResponseMs } from './execution';
import { routeExecution } from './execution-routing';
import { routeScan } from './scan-routing';
import { trackedJob } from '../../core/applications/identity';
import { preparationTracker, recordExecution } from '../applications/preparation';

const alarmName = 'applypilot-local-ai-recovery';
class ScanUnavailable extends Error {}
const jobs = new Map<string, { tabId: number; controller: AbortController; stop?: () => void }>();
const verifiedAnswer = ({ status, verification }: Pick<OperationResult, 'status' | 'verification'>) =>
  (status === 'FILLED' || status === 'ALREADY_CORRECT') && verification === 'verified';

const updater = ({ request }: GenerationSession) => (change: Parameters<typeof updateGenerationSession>[3]) =>
  updateGenerationSession(request.scope.tabId, request.scope.profileId, request.requestId, change);

async function cancelPreviousPipeline(session: GenerationSession) {
  await updater(session)((active) => generationPending(active) ? {
    ...active, status: 'cancelled', pendingResponse: undefined, processing: undefined,
    execution: active.execution && busySession(active.execution) ?
      { ...active.execution, status: 'FAILED', completedAt: Date.now() } : active.execution,
  } : undefined);
}

async function rescanApplication(tabId: number, windowId: number, signal: AbortSignal) {
  const scan = () => routeScan({ type: 'applypilot/scanner-request', action: 'scan', tabId, windowId,
    requestId: crypto.randomUUID() }, 'scanned-tab');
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
  const [profiles, settings, stored, preferences, analysis, reply] = await Promise.all([
    profileRepository.read(), readGenerationPreferences(), documentRepository.list(), readDocumentPreferences(), mappingRepository.read(),
    rescanApplication(tabId, windowId, signal),
  ]);
  signal.throwIfAborted();
  const profile = profiles.profiles.find(({ id }) => id === profileId);
  const scan = reply.state?.latest;
  if (!profile) throw new Error('The applicant profile was removed. Scan the application and retry.');
  if (!scan || !reply.state || reply.issue) {
    const message = `The application could not be rescanned (${reply.issue ?? 'no scan'}). Scan the page and retry.`;
    if (!reply.issue || ['timeout', 'scan-execution', 'content-unavailable'].includes(reply.issue)) throw new ScanUnavailable(message);
    throw new Error(message);
  }
  if (session.pageUrl !== reply.state.pageUrl) throw new Error('The application URL changed. Scan the current page and retry.');
  if (Object.keys(settings).some((key) => settings[key as keyof typeof settings] !== request.preferences[key as keyof typeof settings])) {
    throw new Error('Local AI settings changed. Retry Autofill Application.');
  }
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
  }, { initial, append: slot === 'execution', continueOnFieldChange: true, deliver: (request) => routeExecution(request, owner, true) });
  return { engine, flushed: () => writes };
}

async function fillQuestion(session: GenerationSession, batch: GenerationRequest, answer: unknown,
  execution: ReturnType<typeof backgroundEngine>, signal: AbortSignal) {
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
  if (!validated || !field) return imported.value.issues[0];
  const proposed = imported.value.overrides[field.id];
  if (!await update((active) => active.status === 'generating' ?
    { ...active, answers: [...active.answers.filter(({ questionId }) => questionId !== validated.questionId), validated] } : undefined)) return;
  if (validated.status === 'needs_information') return;
  if (!proposed) return;
  const draftKey = answerDraftPrefix + tabId + '.' + profile.id;
  const draftScope = JSON.stringify([request.scope.applicationId, profile.id]);
  return navigator.locks.request(draftKey, async (): Promise<GenerationError | undefined> => {
    const stored = (await browser.storage.session.get(draftKey))[draftKey] as
      { scope?: string; drafts?: Record<string, { override: AnswerOverride }> } | undefined;
    const existing = stored?.scope === draftScope ? stored.drafts?.[field.id]?.override : undefined;
    if (existing?.source === 'override' || existing?.skip || existing?.savedAnswerId || existing?.review === 'rejected' ||
      existing?.proposal && existing.proposal.updatedAt !== existing.proposal.createdAt) {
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
    if (!await update((active) => active.status === 'generating' ?
      { ...active, processing: { ids: [question.id], stage: 'filling' } } : undefined)) return;
    const scope = { sessionId: request.requestId, planId: plan.id, pageId, scanId: scan.id, origin };
    traceAutofill('AI_TEXTAREA_FILL_STARTED', { requestId: request.requestId, tabId, fieldIds: [field.id] });
    const result = await execution.engine.start({ scope, tabId, windowId, profileId: profile.id, profileUpdatedAt: profile.updatedAt,
      deferred: [] }, [operation], settings);
    await execution.flushed();
    if (result?.results.some((row) => row.fieldId === field.id && verifiedAnswer(row))) {
      const checked = await routeScan({ type: 'applypilot/scanner-request', action: 'latest', tabId, windowId,
        requestId: crypto.randomUUID() }, 'scanned-tab');
      const revision = checked.state?.pageId === pageId ? checked.state.latest?.fields.find(({ id }) => id === field.id)?.valueRevision : undefined;
      if (revision) await update((active) => ({ ...active, filledValueRevisions: { ...active.filledValueRevisions, [field.id]: revision } }));
      traceAutofill('AI_TEXTAREA_VERIFIED', { requestId: request.requestId, tabId, fieldIds: [field.id], count: 1 });
      return;
    }
    const reason = result?.results.find(({ fieldId }) => fieldId === field.id)?.status ?? result?.issue;
    return { code: 'execution-failed', questionId: question.id,
      message: 'The textarea write could not be verified' + (reason ? ' (' + reason + ').' : '.') };
  }).catch((error: unknown): GenerationError => {
    signal.throwIfAborted();
    return { code: 'execution-failed', questionId: question.id,
      message: error instanceof Error ? error.message : 'The textarea write could not be completed.' };
  });
}

async function resume(candidate: GenerationSession) {
  const { request } = candidate;
  if (request.pipelineRevision !== ollamaPipelineRevision) return cancelPreviousPipeline(candidate);
  const { tabId } = request.scope;
  if (jobs.has(request.requestId)) return;
  const controller = new AbortController();
  const { signal } = controller;
  jobs.set(request.requestId, { tabId, controller });
  const update = updater(candidate);
  try {
    const session = await readGenerationSession(tabId, request.scope.profileId);
    if (!session || session.request.requestId !== request.requestId || session.status !== 'generating') return;
    const completed = new Set(session.completedQuestions);
    traceAutofill('AI_GENERATION_STARTED', { tabId, requestId: request.requestId, count: request.questions.length - completed.size });
    // The restart checkpoint is the question. Preserve any DOM write already verified and journaled.
    const interrupted = session.execution;
    if (interrupted && busySession(interrupted)) {
      await routeExecution({ type: 'applypilot/execution-request', action: 'finish', requestId: crypto.randomUUID(),
        protocol: executionProtocolVersion, expiresAt: Date.now() + panelResponseMs, panelId: request.requestId,
        scope: interrupted.scope, tabId, windowId: interrupted.windowId, profileId: interrupted.profileId,
        profileUpdatedAt: interrupted.profileUpdatedAt }, interrupted.owner ?? request.requestId, true);
      session.execution = { ...interrupted, status: 'FAILED', completedAt: Date.now(), currentField: null };
      await update((active) => ({ ...active, execution: session.execution }));
    }
    const execution = backgroundEngine(session);
    const job = jobs.get(request.requestId);
    if (job) job.stop = execution.engine.stop;
    let application: CurrentApplication | undefined;
    for (const question of request.questions) {
      const { id, revision, fieldId } = question;
      if (completed.has(id)) continue;
      signal.throwIfAborted();
      const settle = async (issues: GenerationError[]) => {
        completed.add(id);
        if (await update((active) => active.status === 'generating' ? { ...active, completedQuestions: [...completed],
          questionsProcessed: completed.size, processing: undefined, issues: [...active.issues, ...issues.map(({ claims, ...issue }) =>
            active.captureDiagnostics ? { ...issue, claims } : issue)] } : undefined)) return;
        controller.abort();
        signal.throwIfAborted();
      };
      const attempts = session.dispatchCounts?.[id] ?? 0;
      try {
        const { current, plan } = await contextFor(session, signal);
        application = { ...current, plan: buildAutofillPlan(plan) };
      } catch (error) {
        if (!(error instanceof ScanUnavailable)) throw error;
        await settle([{ questionId: id, code: 'execution-failed', message: error.message }]);
        continue;
      }
      const context = application;
      const answer = session.answers.find(({ questionId }) => questionId === id);
      if (answer?.status === 'needs_information' || answer && session.execution?.results.some((row) => row.fieldId === fieldId && verifiedAnswer(row))) {
        await settle([]);
        continue;
      }
      if (!autofillGenerationQuestions(context, 'ALL_TEXTAREAS', true, undefined, false, request.applicant.additionalFacts)
        .some((eligible) => eligible.id === id && eligible.revision === revision)) {
        await settle([{ questionId: id, code: 'stale-scope', message: 'The field changed before generation. Its current value was kept.' }]);
        continue;
      }
      if (attempts >= maxOllamaAttempts && !answer) {
        await settle([{ questionId: id, code: 'generation-failed', message: 'Ollama was interrupted and the question exhausted its retry budget.' }]);
        continue;
      }
      const writeIssues: GenerationError[] = [];
      const apply = async (answer: unknown, batch: GenerationRequest) => {
        try {
          const issue = await fillQuestion(session, batch, answer, execution, signal);
          if (issue) writeIssues.push({ ...issue, questionId: issue.questionId ?? id });
        } catch (error) {
          if (!(error instanceof ScanUnavailable)) throw error;
          writeIssues.push({ questionId: id, code: 'execution-failed', message: error.message });
        }
      };
      const batch = { ...request, questions: [question] };
      if (answer) {
        await apply(answer, batch);
        await settle(writeIssues);
        continue;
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
            draftAttempts: { ...active.draftAttempts, [id]: [...active.draftAttempts?.[id] ?? [], attempt].slice(-2) },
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
      await settle([...issues, ...writeIssues]);
    }
    await update((active) => {
      if (active.status !== 'generating') return;
      const allIssues = active.issues;
      const verified = active.execution?.results.filter(verifiedAnswer).length ?? 0;
      const complete = verified === request.questions.length && !allIssues.length && !active.profileFillFailed &&
        active.answers.every(({ status }) => status === 'ready');
      const failureStage = allIssues.some(({ code }) => code === 'execution-failed') ? 'execution' :
        allIssues.some(({ code }) => code === 'generation-failed' || code === 'invalid-response') ? 'generation' : 'validation';
      return { ...active, questionsProcessed: request.questions.length, processing: undefined, issues: allIssues,
        status: complete ? 'completed' : verified ? 'review-required' : allIssues.length ? 'failed' : 'needs-information',
        failureStage: allIssues.length ? failureStage : undefined,
        error: !verified && allIssues.length ? allIssues[0]?.message : undefined };
    });
    const listing = session.pageUrl && application && trackedJob(application.scan, session.pageUrl, true);
    if (listing) {
      const final = await readGenerationSession(tabId, request.scope.profileId);
      if (final?.request.requestId === request.requestId) {
        const generated = final.answers.filter(({ status }) => status !== 'needs_information').length;
        const completeIds = new Set(final.answers.filter(({ status }) => status === 'ready').map(({ questionId }) => questionId));
        const unresolved = request.questions.length - (final.execution?.results.filter((result) =>
          verifiedAnswer(result) && completeIds.has(result.fieldId)).length ?? 0);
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
    await update((active) => ['generating', 'response-ready', 'applying'].includes(active.status) ? { ...active,
      status: signal.aborted ? 'cancelled' : 'failed', pendingResponse: undefined,
      processing: undefined, failureStage: signal.aborted ? undefined : 'preflight',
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
    { ...active, status: 'generating', windowId, startedAt: Date.now(), processing: { ids: [], stage: 'queued' } } : undefined)) return false;
  void resume(session);
  return true;
}

export function installBackgroundAIRecovery() {
  const recover = async () => {
    const sessions = await pendingAutomaticSessions();
    if (!sessions.length && !jobs.size) await browser.alarms.clear(alarmName);
    for (const session of sessions) {
      if (session.status === 'prompt-ready' && session.windowId !== undefined) void startBackgroundAutofill(session, session.windowId);
      else void resume(session);
    }
  };
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && Object.entries(changes).some(([key, change]) => key.startsWith('application.ai-session.') &&
      (change.newValue as GenerationSession | undefined)?.status === 'prompt-ready')) void recover().catch(() => {});
  });
  browser.alarms.onAlarm.addListener(({ name }) => { if (name === alarmName) void recover().catch(() => {}); });
  void recover().catch(() => {});
}

export function stopBackgroundAIForTab(tabId: number) {
  for (const job of jobs.values()) {
    if (job.tabId !== tabId) continue;
    job.stop?.();
    job.controller.abort();

  }
  void pendingAutomaticSessions().then(async (sessions) => {
    for (const session of sessions.filter(({ request }) => request.scope.tabId === tabId)) await cancelBackgroundAutofill(session);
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
