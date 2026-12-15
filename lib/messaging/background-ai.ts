import { browser } from 'wxt/browser';
import { generateOllamaBatches, ollama } from '../../core/ai/Ollama';
import { autofillGenerationQuestions, canRefreshOllamaDraft, matchesGenerationScope, type GenerationError } from '../../core/ai/AnswerGeneration';
import { recordImport, type GenerationSession } from '../../core/ai/GenerationSession';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { applicationBlocksAI, employerAIRestriction } from '../../core/classification/ApplicationAIPolicy';
import { resumeAnswerContext } from '../../core/classification/SavedAnswerContext';
import { resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { readApplicationResumes } from '../storage/application-resumes';
import { applicationId } from '../../core/classification/ApplicationQuestions';
import { approvedOperation, preflight } from '../../core/execution/Preflight';
import { reviewFieldIdentity } from '../../components/classification/ReviewRevision';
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
import { routeExecution } from './execution-routing';
import { routeScan } from './scan-routing';
import { trackedJob } from '../../core/applications/identity';
import { preparationTracker, recordExecution } from '../applications/preparation';

const alarmName = 'applypilot-local-ai-recovery';
const jobs = new Map<string, { tabId: number; controller: AbortController; stop?: () => void }>();
const verifiedAnswer = ({ status, verification }: Pick<OperationResult, 'status' | 'verification'>) =>
  (status === 'FILLED' || status === 'ALREADY_CORRECT') && verification === 'verified';

const updater = ({ request }: GenerationSession) => (change: Parameters<typeof updateGenerationSession>[3]) =>
  updateGenerationSession(request.scope.tabId, request.scope.profileId, request.requestId, change);

async function cancelPreviousPipeline(session: GenerationSession) {
  await updater(session)((active) => ['prompt-ready', 'generating', 'response-ready', 'applying'].includes(active.status) ? {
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
    if (reply.issue !== 'tab-changed') break;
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
  if (!profile || profiles.activeProfileId !== profileId) throw new Error('The active applicant changed. Scan the application and retry.');
  if (!scan || !reply.state || reply.issue) throw new Error(`The application could not be rescanned (${reply.issue ?? 'no scan'}). Scan the page and retry.`);
  if (session.pageUrl !== reply.state.pageUrl) throw new Error('The application URL changed. Scan the current page and retry.');
  if (Object.keys(settings).some((key) => settings[key as keyof typeof settings] !== request.preferences[key as keyof typeof settings])) {
    throw new Error('Local AI settings changed. Retry Autofill Application.');
  }
  const pageUrl = reply.state.pageUrl ?? scan.application.url;
  const pageId = reply.state.pageId;
  const resumes = pageUrl ? await readApplicationResumes({ tabId, profileId, pageId, pageUrl, applicationId: applicationId(scan, pageId) }) : {};
  const resolved = resolveApplicationResume(resumes, stored, profileId, preferences, settings.includeResume);
  const savedResumeContext = resumeAnswerContext(resolved.savedResume);
  if (session.resumeRevision !== savedResumeContext) throw new Error('The application resume changed. Scan the application and retry.');
  const current = { tabId, profile, scan, pageId, documents: resolved.context, manualJobDescription: resumes.jobDescription?.text,
    savedResumeContext, savedPreferences: analysis.settings.savedAnswers };
  if (!matchesGenerationScope(request, current)) throw new Error('The application or resume context changed. Scan and retry.');
  if (applicationBlocksAI(scan, current.manualJobDescription)) throw new Error(employerAIRestriction);
  const plan = { scan, tabId, profile, documentId: current.pageId, settings: analysis.settings, mappings: analysis.mappings,
    documents: { snapshot: stored, preferences }, documentRevision: current.documents?.revision, savedResumeContext };
  return { current, plan, windowId, pageUrl };
}

function backgroundEngine(session: GenerationSession, slot: 'execution' | 'priorExecution' = 'execution') {
  const update = updater(session);
  const initial = session[slot];
  const owner = initial?.owner ?? session.request.requestId;
  let writes = Promise.resolve<unknown>(undefined);
  const engine = createExecutionCoordinator((execution) => {
    writes = writes.then(() => update((active) => ({ ...active, [slot]: { ...execution, owner } })));
  }, { initial, continueOnFieldChange: true, deliver: (request) => routeExecution(request, owner, true) });
  return { engine, flushed: () => writes };
}

async function applyResponse(session: GenerationSession, output: string, signal: AbortSignal) {
  const { request } = session;
  const { current, plan: inputs, windowId, pageUrl } = await contextFor(session, signal);
  const { tabId, profile, scan, pageId } = current;
  const update = updater(session);
  const fields = new Map(scan.fields.map((field) => [field.id, field]));
  const basePlan = buildAutofillPlan(inputs);
  const imported = ollama.importResponse(output, request, { ...current, plan: basePlan });
  if (!imported.ok) {
    await update((active) => active.status === 'response-ready' ? { ...active, status: 'failed', pendingResponse: undefined,
      failureStage: imported.error.code === 'invalid-response' ? 'generation' : 'validation',
      issues: [imported.error], error: imported.error.message } : undefined);
    return;
  }
  const batchIds = new Set(session.batchIssues?.map(({ questionId }) => questionId));
  imported.value.issues = [...imported.value.issues.filter(({ questionId }) => !batchIds.has(questionId)),
    ...session.batchIssues ?? []];
  const trace = { requestId: request.requestId, tabId, count: imported.value.response.answers.length };
  traceAutofill('AI_RESPONSE_VALIDATED', trace);
  const overrides: Record<string, AnswerOverride> = {};
  const readyAnswers = new Set(imported.value.response.answers.filter(({ status }) => status === 'ready').map(({ questionId }) => questionId));
  const draftKey = `${answerDraftPrefix}${tabId}.${profile.id}`;
  const draftScope = JSON.stringify([request.scope.applicationId, profile.id]);
  await navigator.locks.request(draftKey, async () => {
    const stored = (await browser.storage.session.get(draftKey))[draftKey] as
      { scope?: string; drafts?: Record<string, { field: string; override: AnswerOverride }> } | undefined;
    const drafts = stored?.scope === draftScope ? { ...stored.drafts } : {};
    for (const question of request.questions) {
      const field = fields.get(question.fieldId);
      const proposed = imported.value.overrides[question.fieldId];
      if (!field || !proposed) continue;
      const existing = drafts[field.id]?.override;
      const refresh = canRefreshOllamaDraft(existing?.proposal, request.preferences.autoFillDrafts, request.scope.jobRevision,
        request.regenerate?.includes(question.id));
      if (existing?.source === 'override' || existing?.skip || existing?.review === 'rejected' || existing?.savedAnswerId ||
        existing?.source === 'ai-generated' && existing.proposal?.questionRevision === question.revision &&
          existing.proposal.profileRevision === request.scope.profileRevision && existing.proposal.documentRevision === request.scope.documentRevision &&
          (!!existing.review || !refresh) ||
        existing?.proposal && existing.proposal.updatedAt !== existing.proposal.createdAt) continue;
      drafts[field.id] = { field: reviewFieldIdentity(field), override: proposed };
      if (request.preferences.autoFillDrafts && readyAnswers.has(question.id)) {
        overrides[field.id] = { ...proposed, review: 'approved' };
      }
    }
    signal.throwIfAborted();
    await browser.storage.session.set({ [draftKey]: { scope: draftScope, drafts } });
  });
  traceAutofill('AI_ANSWERS_MAPPED', { ...trace, fieldIds: Object.keys(imported.value.overrides) });
  const reviewed = buildAutofillPlan({ ...inputs, overrides });
  const operations = reviewed.entries.flatMap((entry) => {
    const field = fields.get(entry.fieldId);
    const override = overrides[entry.fieldId];
    const operation = field && override && approvedOperation(entry, field, override);
    return operation ? [operation] : [];
  });
  const origin = preflight(reviewed, scan, tabId, pageId, profile);
  const executable = new Set(operations.map(({ field }) => field.id));
  for (const { id, fieldId } of request.questions) {
    if (overrides[fieldId] && (!origin || !executable.has(fieldId))) {
      imported.value.issues.push({ code: 'execution-failed', questionId: id, message: 'The validated answer could not be added to the current fill plan.' });
    }
  }
  signal.throwIfAborted();
  const claimed = await update((active) => {
    if (active.status !== 'response-ready') return;
    const importedSession = recordImport(active, imported.value);
    if (operations.length && origin) return { ...importedSession, status: 'applying' };
    const firstFailure = importedSession.issues.find(({ code }) => code !== 'stale-scope') ?? importedSession.issues[0];
    if (firstFailure && !importedSession.answers.some(({ status }) => status !== 'ready')) {
      const failureStage = firstFailure.code === 'execution-failed' ? 'execution' :
        firstFailure.code === 'generation-failed' || firstFailure.code === 'invalid-response' ? 'generation' : 'validation';
      return { ...importedSession, status: 'failed', failureStage, error: firstFailure.message };
    }
    return importedSession;
  });
  if (!claimed) return;
  const listing = pageUrl && trackedJob(scan, pageUrl, true);
  const track = listing ? preparationTracker(listing, profile.id) : undefined;
  if (track) {
    const generated = imported.value.response.answers.filter(({ status }) => status === 'ready').length;
    const unresolved = request.questions.length - generated;
    void track('AI_ANSWERS_IMPORTED', `imported:${request.requestId}:${generated}:${unresolved}`, (record) => {
      const summary = record.answers.find(({ requestId }) => requestId === request.requestId);
      if (summary) Object.assign(summary, { generated, unresolved });
    });
  }
  if (!origin || !operations.length) return;
  const settings = await readExecutionSettings();
  signal.throwIfAborted();
  const execution = backgroundEngine(session);
  const job = jobs.get(request.requestId);
  if (job) job.stop = execution.engine.stop;
  const scope = { sessionId: request.requestId, planId: reviewed.id, pageId, scanId: scan.id, origin };
  traceAutofill('AI_TEXTAREA_FILL_STARTED', { ...trace, fieldIds: operations.map(({ operation }) => operation.fieldId) });
  const result = await execution.engine.start({ scope, tabId, windowId, profileId: profile.id, profileUpdatedAt: profile.updatedAt,
    deferred: [] }, operations, settings);
  await execution.flushed();
  if (result && track) recordExecution(track, result, reviewed, operations, inputs.documents.snapshot.documents);
  const verified = result?.results.filter(verifiedAnswer) ?? [];
  traceAutofill('AI_TEXTAREA_VERIFIED', { ...trace, count: verified.length, fieldIds: verified.map(({ fieldId }) => fieldId) });
  traceAutofill(verified.length === operations.length ? 'AUTOFILL_COMPLETED' : 'AUTOFILL_FAILED',
    { ...trace, count: verified.length, reason: result?.issue ?? result?.status });
  const verifiedFields = new Set(verified.map(({ fieldId }) => fieldId));
  const questionIds = new Map(request.questions.map(({ id, fieldId }) => [fieldId, id]));
  const executionIssues = operations.filter(({ field }) => !verifiedFields.has(field.id)).map(({ field }): GenerationError => {
    const reason = result?.results.find(({ fieldId }) => fieldId === field.id)?.status ?? result?.issue;
    return { code: 'execution-failed', questionId: questionIds.get(field.id),
      message: reason ? `The textarea write could not be verified (${reason}).` : 'The textarea write could not be verified.' };
  });
  await update((active) => active.status === 'applying' ? { ...active, status: verified.length !== operations.length ? 'failed' :
      verified.length === request.questions.length && imported.value.response.answers.every(({ status }) => status === 'ready') &&
        !imported.value.issues.length && !active.profileFillFailed ? 'completed' : 'review-required',
    failureStage: executionIssues.length ? 'execution' : undefined,
    issues: [...active.issues, ...executionIssues],
    error: verified.length === operations.length ? undefined : 'Some answers could not be verified. Check the form and review the drafts.' } : undefined);
}

async function currentQuestions(session: GenerationSession, signal: AbortSignal) {
  const { current, plan } = await contextFor(session, signal);
  const application = { ...current, plan: buildAutofillPlan(plan) };
  const eligible = new Map(autofillGenerationQuestions(application, session.request.preferences.textareaMode)
    .map(({ id, revision }) => [id, revision]));
  return { application, questions: session.request.questions.filter(({ id, revision }) => eligible.get(id) === revision) };
}

async function receive(session: GenerationSession, output: string, batchIssues: GenerationError[], signal: AbortSignal) {
  const ready = { status: 'response-ready' as const, request: session.request, pendingResponse: output, batchIssues,
    questionsProcessed: session.request.questions.length, processing: undefined };
  traceAutofill('AI_RESPONSE_RECEIVED', { tabId: session.request.scope.tabId, requestId: session.request.requestId });
  if (await updater(session)((active) => active.status === 'generating' ? { ...active, ...ready } : undefined)) {
    await applyResponse({ ...session, ...ready }, output, signal);
  }
}

async function resume(session: GenerationSession) {
  const { request } = session;
  if (request.pipelineRevision !== ollamaPipelineRevision) return cancelPreviousPipeline(session);
  const { tabId } = request.scope;
  if (jobs.has(request.requestId)) return;
  const controller = new AbortController();
  const { signal } = controller;
  jobs.set(request.requestId, { tabId, controller });
  const update = updater(session);
  try {
    if (session.status === 'applying') {
      const execution = session.execution;
      const done = Boolean(execution?.status === 'COMPLETED' && execution.results.length === execution.operations.length &&
        execution.results.every(verifiedAnswer));
      const complete = done && execution?.results.length === request.questions.length &&
        session.answers.every(({ status }) => status === 'ready') && !session.issues.length && !session.profileFillFailed;
      await update((active) => ({ ...active, status: complete ? 'completed' : done ? 'review-required' : 'failed',
        ...(!done && { error: 'Autofill was interrupted. Review the current form and retry.',
          failureStage: 'execution' as const,
          execution: execution && busySession(execution) ? { ...execution, status: 'FAILED', completedAt: Date.now() } : execution }) }));
      return;
    }
    if (session.status === 'response-ready' && session.pendingResponse) {
      await applyResponse(session, session.pendingResponse, signal);
      return;
    }
    if (session.apiDispatched) throw new Error('Local AI generation was interrupted. Click Autofill Application to retry.');
    const { application, questions } = await currentQuestions(session, signal);
    signal.throwIfAborted();
    const sent = new Set(questions.map(({ id }) => id));
    const rejected = request.questions.filter(({ id }) => !sent.has(id)).map(({ id }): GenerationError =>
      ({ code: 'stale-scope', questionId: id, message: 'The field changed before generation.' }));
    if (!questions.length) {
      await update((active) => active.status === 'generating' ? { ...active, status: 'failed', failureStage: 'preflight', issues: rejected,
        error: 'The unanswered fields changed. Scan the application and retry.' } : undefined);
      return;
    }
    if (!await update((active) => active.status === 'generating' && !active.apiDispatched ? { ...active, apiDispatched: true } : undefined)) return;
    traceAutofill('AI_GENERATION_STARTED', { tabId, requestId: request.requestId, count: questions.length });
    // Chrome resets the idle timer when an extension API runs. Limit this to an active, bounded request.
    const heartbeat = setInterval(() => { void browser.runtime.getPlatformInfo().catch(() => {}); }, 20_000);
    try {
      const { output, issues } = await generateOllamaBatches({ ...request, questions }, signal, async (processed) => {
        if (processed > 0) await contextFor(session, signal);
        const questionsProcessed = processed + request.questions.length - questions.length;
        if (!await update((active) => active.status === 'generating' ? { ...active, questionsProcessed } : undefined)) {
          controller.abort();
          signal.throwIfAborted();
        }
      }, {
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
          const validated = ollama.importResponse(output, batch, application);
          return validated.ok ? { issues: validated.value.issues, answers: validated.value.response.answers } :
            { issues: batch.questions.map(({ id }) => ({ ...validated.error, questionId: id })) };
        },
        record: async (attempts) => {
          await update((active) => active.status === 'generating' ?
            { ...active, questionAttempts: { ...active.questionAttempts, ...attempts } } : undefined);
        },
      });
      await receive(session, output, [...issues.map(({ claims, ...issue }) => session.captureDiagnostics ? { ...issue, claims } : issue), ...rejected], signal);
    }
    finally { clearInterval(heartbeat); }
  } catch (error) {
    await update((active) => ['generating', 'response-ready', 'applying'].includes(active.status) ? { ...active,
      status: signal.aborted ? 'cancelled' : 'failed', pendingResponse: undefined,
      failureStage: signal.aborted ? undefined : active.status === 'applying' ? 'execution' :
        active.status === 'response-ready' ? 'validation' : !active.apiDispatched ? 'preflight' : 'generation',
      error: signal.aborted ? undefined : error instanceof Error ? error.message : 'Local AI generation failed.' } : undefined);
  } finally { jobs.delete(request.requestId); }
}

export async function startBackgroundAutofill(session: GenerationSession, windowId: number) {
  if (session.request.pipelineRevision !== ollamaPipelineRevision) {
    await cancelPreviousPipeline(session);
    return false;
  }
  const claimed = { ...session, status: 'generating' as const, windowId, startedAt: Date.now() };
  await browser.alarms.create(alarmName, { periodInMinutes: 0.5 });
  if (!await updater(session)((active) => active.status === 'prompt-ready' ? claimed : undefined)) return false;
  void resume(claimed);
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

export async function cancelBackgroundAutofill(session: GenerationSession) {
  const requestId = session.request.requestId;
  const job = jobs.get(requestId);
  const cancelled = await updater(session)((active) => ['prompt-ready', 'generating', 'response-ready', 'applying'].includes(active.status) ?
    { ...active, status: 'cancelled', pendingResponse: undefined } : undefined);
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
    for (const slot of aiOnly ? ['execution'] as const : ['execution', 'priorExecution'] as const) {
      const execution = active[slot];
      if (!execution || execution.tabId !== tabId || execution.profileId !== profileId ||
        execution.windowId !== active.windowId || busySession(execution) || slot === 'priorExecution' && !execution.owner) continue;
      // The content script rechecks the original execution owner, page and live field value.
      const undo = backgroundEngine(active, slot);
      restored = Boolean(await undo.engine.undo()) || restored;
      await undo.flushed();
    }
    return restored;
  });
}
