import { browser } from 'wxt/browser';
import { ollama } from '../../core/ai/Ollama';
import { matchesGenerationScope, requiredGenerationQuestions } from '../../core/ai/AnswerGeneration';
import { canFillBackgroundDraft } from '../../core/ai/BackgroundDraftPolicy';
import { recordImport, type GenerationSession } from '../../core/ai/GenerationSession';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { applicationBlocksAI, employerAIRestriction } from '../../core/classification/ApplicationAIPolicy';
import { resumeAnswerContext } from '../../core/classification/SavedAnswerContext';
import { resumeContextSource } from '../../core/documents/ResumeContext';
import { approvedOperation, preflight } from '../../core/execution/Preflight';
import { reviewFieldIdentity } from '../../components/classification/ReviewRevision';
import type { AnswerOverride } from '../../models/classification';
import { activeDocument } from '../../models/document';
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

const updater = ({ request }: GenerationSession) => (change: Parameters<typeof updateGenerationSession>[3]) =>
  updateGenerationSession(request.scope.tabId, request.scope.profileId, request.requestId, change);

async function contextFor(session: GenerationSession) {
  const { request, windowId } = session;
  const { tabId, profileId } = request.scope;
  if (windowId === undefined) throw new Error('The application tab changed. Scan it again.');
  const [profiles, settings, stored, preferences, analysis, reply] = await Promise.all([
    profileRepository.read(), readGenerationPreferences(), documentRepository.list(), readDocumentPreferences(), mappingRepository.read(),
    routeScan({ type: 'applypilot/scanner-request', action: 'scan', tabId, windowId, requestId: crypto.randomUUID() }, 'scanned-tab'),
  ]);
  const profile = profiles.profiles.find(({ id }) => id === profileId);
  const scan = reply.state?.latest;
  if (!profile || profiles.activeProfileId !== profileId || !scan || !reply.state || reply.issue ||
    session.pageUrl !== reply.state.pageUrl || session.resumeRevision !== resumeAnswerContext(activeDocument(stored, profileId, 'RESUME')) ||
    Object.keys(settings).some((key) => settings[key as keyof typeof settings] !== request.preferences[key as keyof typeof settings])) {
    throw new Error('The application, applicant, or AI settings changed. Scan the application and retry.');
  }
  const current = { tabId, profile, scan, pageId: reply.state.pageId, documents: resumeContextSource(stored, profileId, preferences),
    savedResumeContext: resumeAnswerContext(activeDocument(stored, profileId, 'RESUME')), savedPreferences: analysis.settings.savedAnswers };
  if (!matchesGenerationScope(request, current)) throw new Error('The application or applicant context changed. Scan and retry.');
  if (applicationBlocksAI(scan)) throw new Error(employerAIRestriction);
  const plan = { scan, tabId, profile, documentId: current.pageId, settings: analysis.settings, mappings: analysis.mappings,
    documents: { snapshot: stored, preferences }, documentRevision: current.documents?.revision };
  return { current, plan, windowId, pageUrl: reply.state.pageUrl ?? scan.application.url };
}

function backgroundEngine(session: GenerationSession, slot: 'execution' | 'priorExecution' = 'execution') {
  const update = updater(session);
  const initial = session[slot];
  const owner = initial?.owner ?? session.request.requestId;
  let writes = Promise.resolve<unknown>(undefined);
  const engine = createExecutionCoordinator((execution) => {
    writes = writes.then(() => update((active) => ({ ...active, [slot]: execution })));
  }, { initial, deliver: (request) => routeExecution(request, owner, true) });
  return { engine, flushed: () => writes };
}

async function applyResponse(session: GenerationSession, output: string, signal: AbortSignal) {
  const { request } = session;
  const { current, plan: inputs, windowId, pageUrl } = await contextFor(session);
  const { tabId, profile, scan, pageId } = current;
  const update = updater(session);
  const fields = new Map(scan.fields.map((field) => [field.id, field]));
  const basePlan = buildAutofillPlan(inputs);
  const imported = ollama.importResponse(output, request, { ...current, plan: basePlan });
  if (!imported.ok) throw new Error(imported.error.message);
  const trace = { requestId: request.requestId, tabId, count: imported.value.response.answers.length };
  traceAutofill('AI_RESPONSE_VALIDATED', trace);
  const overrides: Record<string, AnswerOverride> = {};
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
      if (existing?.source === 'override' || existing?.skip || existing?.review === 'rejected' || existing?.savedAnswerId ||
        existing?.proposal && existing.proposal.updatedAt !== existing.proposal.createdAt) continue;
      drafts[field.id] = { field: reviewFieldIdentity(field), override: proposed };
      if (request.preferences.autoFillDrafts && canFillBackgroundDraft(question, proposed.answer ?? '')) {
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
  signal.throwIfAborted();
  const claimed = await update((active) => active.status === 'response-ready' ? {
    ...recordImport(active, imported.value), ...(operations.length && origin ? { status: 'applying' } : {}),
  } : undefined);
  if (!claimed) return;
  const listing = pageUrl && trackedJob(scan, pageUrl, true);
  const track = listing ? preparationTracker(listing, profile.id) : undefined;
  if (track) {
    const generated = Object.keys(imported.value.overrides).length;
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
  const verified = result?.results.filter(({ status, verification }) => status === 'FILLED' && verification === 'verified') ?? [];
  traceAutofill('AI_TEXTAREA_VERIFIED', { ...trace, count: verified.length, fieldIds: verified.map(({ fieldId }) => fieldId) });
  traceAutofill(verified.length === operations.length ? 'AUTOFILL_COMPLETED' : 'AUTOFILL_FAILED',
    { ...trace, count: verified.length, reason: result?.issue ?? result?.status });
  await update((active) => active.status === 'applying' ? { ...active, status: verified.length !== operations.length ? 'failed' :
      verified.length === request.questions.length && !imported.value.issues.length ? 'completed' : 'review-required',
    error: verified.length === operations.length ? undefined : 'Some answers could not be verified. Check the form and review the drafts.' } : undefined);
}

async function assertQuestionsCurrent(session: GenerationSession) {
  const { current, plan } = await contextFor(session);
  const eligible = new Map(requiredGenerationQuestions({ ...current, plan: buildAutofillPlan(plan) }).map(({ id, revision }) => [id, revision]));
  if (!session.request.questions.every(({ id, revision }) => eligible.get(id) === revision)) {
    throw new Error('The unanswered fields changed. Scan the application and retry.');
  }
}

async function receive(session: GenerationSession, output: string, signal: AbortSignal) {
  const ready: GenerationSession = { ...session, status: 'response-ready', pendingResponse: output };
  traceAutofill('AI_RESPONSE_RECEIVED', { tabId: session.request.scope.tabId, requestId: session.request.requestId });
  if (await updater(session)((active) => active.status === 'generating' ? { ...active, status: ready.status, pendingResponse: output } : undefined)) {
    await applyResponse(ready, output, signal);
  }
}

async function resume(session: GenerationSession) {
  const { request } = session;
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
        execution.results.every(({ status, verification }) => status === 'FILLED' && verification === 'verified'));
      await update((active) => ({ ...active, status: done ? 'completed' : 'failed',
        ...(!done && { error: 'Autofill was interrupted. Review the current form and retry.',
          execution: execution && busySession(execution) ? { ...execution, status: 'FAILED', completedAt: Date.now() } : execution }) }));
      return;
    }
    if (session.status === 'response-ready' && session.pendingResponse) {
      await applyResponse(session, session.pendingResponse, signal);
      return;
    }
    if (session.apiDispatched) throw new Error('Local AI generation was interrupted. Click Autofill Application to retry.');
    await assertQuestionsCurrent(session);
    signal.throwIfAborted();
    if (!await update((active) => active.status === 'generating' && !active.apiDispatched ? { ...active, apiDispatched: true } : undefined)) return;
    traceAutofill('AI_GENERATION_STARTED', { tabId, requestId: request.requestId, count: request.questions.length });
    // Chrome resets the idle timer when an extension API runs. Limit this to an active, bounded request.
    const heartbeat = setInterval(() => { void browser.runtime.getPlatformInfo().catch(() => {}); }, 20_000);
    try { await receive(session, await ollama.generate(request, signal), signal); }
    finally { clearInterval(heartbeat); }
  } catch (error) {
    await update((active) => ['generating', 'response-ready', 'applying'].includes(active.status) ? { ...active,
      status: signal.aborted ? 'cancelled' : 'failed', pendingResponse: undefined,
      error: signal.aborted ? undefined : error instanceof Error ? error.message : 'Local AI generation failed.' } : undefined);
  } finally { jobs.delete(request.requestId); }
}

export async function startBackgroundAutofill(session: GenerationSession, windowId: number) {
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

export async function undoBackgroundAutofill(tabId: number, profileId: string, requestId: string) {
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
        execution.windowId !== active.windowId || busySession(execution) || slot === 'priorExecution' && !execution.owner) continue;
      // The content script rechecks the original execution owner, page and live field value.
      const undo = backgroundEngine(active, slot);
      restored = Boolean(await undo.engine.undo()) || restored;
      await undo.flushed();
    }
    return restored;
  });
}
