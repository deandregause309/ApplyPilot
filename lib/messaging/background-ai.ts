import { browser } from 'wxt/browser';
import { codexLocal, codexBridge } from '../../core/ai/CodexLocal';
import { openAI } from '../../core/ai/OpenAI';
import { matchesGenerationScope } from '../../core/ai/AnswerGeneration';
import { canFillBackgroundDraft } from '../../core/ai/BackgroundDraftPolicy';
import { recordImport, type GenerationSession } from '../../core/ai/GenerationSession';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { aiEligible, questionRevision } from '../../core/classification/ApplicationQuestions';
import { resumeAnswerContext } from '../../core/classification/SavedAnswerContext';
import { resumeContextSource } from '../../core/documents/ResumeContext';
import { approvedOperation, preflight } from '../../core/execution/Preflight';
import { reviewFieldIdentity } from '../../components/classification/ReviewRevision';
import { codexBridgeOrigin, openAIOrigin } from '../../models/ai';
import type { AnswerOverride } from '../../models/classification';
import { activeDocument } from '../../models/document';
import { createExecutionCoordinator, busySession } from '../execution/ExecutionCoordinator';
import { answerDraftPrefix } from '../storage/answer-draft-migration';
import { pendingAutomaticSessions, readCodexBridgeToken, readGenerationPreferences, readGenerationSession, readOpenAIKey, updateGenerationSession } from '../storage/ai';
import { mappingRepository } from '../storage/classification';
import { documentRepository, readDocumentPreferences } from '../storage/documents';
import { readExecutionSettings } from '../storage/execution';
import { profileRepository } from '../storage/profiles';
import { traceAutofill } from './AutofillTrace';
import { routeExecution } from './execution-routing';
import { routeScan } from './scan-routing';
import { trackedJob } from '../../core/applications/identity';
import { preparationTracker, recordExecution } from '../applications/preparation';

const alarmName = 'applypilot-codex-recovery';
const jobs = new Map<string, { tabId: number; provider: GenerationSession['request']['preferences']['provider']; controller: AbortController; stop?: () => void }>();

const updater = ({ request }: GenerationSession) => (change: Parameters<typeof updateGenerationSession>[3]) =>
  updateGenerationSession(request.scope.tabId, request.scope.profileId, request.requestId, change);

async function contextFor(session: GenerationSession) {
  const { request, windowId } = session;
  const { tabId, profileId } = request.scope;
  if (windowId === undefined) throw new Error('The application tab changed. Scan it again.');
  const [profiles, settings, stored, preferences, analysis, reply] = await Promise.all([
    profileRepository.read(), readGenerationPreferences(), documentRepository.list(), readDocumentPreferences(), mappingRepository.read(),
    routeScan({ type: 'applypilot/scanner-request', action: 'latest', tabId, windowId, requestId: crypto.randomUUID() }, 'scanned-tab'),
  ]);
  const profile = profiles.profiles.find(({ id }) => id === profileId);
  const scan = reply.state?.latest;
  if (!profile || profiles.activeProfileId !== profileId || !scan || !reply.state || reply.issue ||
    Object.keys(settings).some((key) => settings[key as keyof typeof settings] !== request.preferences[key as keyof typeof settings])) {
    throw new Error('The application, applicant, or AI settings changed. Scan the application and retry.');
  }
  const current = { tabId, profile, scan, pageId: reply.state.pageId, documents: resumeContextSource(stored, profileId, preferences),
    savedResumeContext: resumeAnswerContext(activeDocument(stored, profileId, 'RESUME')), savedPreferences: analysis.settings.savedAnswers };
  if (!matchesGenerationScope(request, current)) throw new Error('The application or applicant context changed. Scan and retry.');
  const plan = { scan, tabId, profile, documentId: current.pageId, settings: analysis.settings, mappings: analysis.mappings,
    documents: { snapshot: stored, preferences }, documentRevision: current.documents?.revision };
  return { current, plan, windowId, pageUrl: reply.state.pageUrl ?? scan.application.url };
}

function backgroundEngine(session: GenerationSession) {
  const update = updater(session);
  let writes = Promise.resolve<unknown>(undefined);
  const engine = createExecutionCoordinator((execution) => {
    writes = writes.then(() => update((active) => ({ ...active, execution })));
  }, { initial: session.execution, deliver: (request) => routeExecution(request, session.request.requestId, true) });
  return { engine, flushed: () => writes };
}

async function applyResponse(session: GenerationSession, output: string, signal: AbortSignal) {
  const { request } = session;
  const { current, plan: inputs, windowId, pageUrl } = await contextFor(session);
  const { tabId, profile, scan, pageId } = current;
  const update = updater(session);
  const fields = new Map(scan.fields.map((field) => [field.id, field]));
  const basePlan = buildAutofillPlan(inputs);
  const provider = request.preferences.provider === 'OPENAI_API' ? openAI : codexLocal;
  const imported = provider.importResponse(output, request, { ...current, plan: basePlan });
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
      if (!session.reviewOnly && request.preferences.autoFillDrafts && canFillBackgroundDraft(question, proposed.answer ?? '')) {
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
  await update((active) => active.status === 'applying' ? { ...active, status: verified.length === operations.length ? 'completed' : 'failed',
    error: verified.length === operations.length ? undefined : 'Some answers could not be verified. Check the form and review the drafts.' } : undefined);
}

async function assertQuestionsCurrent(session: GenerationSession) {
  const { current } = await contextFor(session);
  if (current.scan.application.status !== 'detected' || !session.request.questions.some(({ fieldId, revision }) =>
    current.scan.fields.some((field) => field.id === fieldId && aiEligible(field) && questionRevision(field) === revision))) {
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
  const { request, startedAt } = session;
  const { tabId } = request.scope;
  if (jobs.has(request.requestId)) return;
  const controller = new AbortController();
  const { signal } = controller;
  jobs.set(request.requestId, { tabId, provider: request.preferences.provider, controller });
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
    if (request.preferences.provider === 'OPENAI_API') {
      if (session.apiDispatched) throw new Error('The OpenAI request was interrupted. Retry Autofill to start a new request.');
      const key = await readOpenAIKey();
      if (!key || !await browser.permissions.contains({ origins: [openAIOrigin] })) {
        throw new Error('Configure OpenAI API access, model and key in AI settings, then retry.');
      }
      await assertQuestionsCurrent(session);
      signal.throwIfAborted();
      if (!await update((active) => active.status === 'generating' && !active.apiDispatched ? { ...active, apiDispatched: true } : undefined)) return;
      traceAutofill('AI_GENERATION_STARTED', { tabId, requestId: request.requestId, count: request.questions.length });
      await receive(session, await openAI.generate(request, key, signal), signal);
      return;
    }
    const token = await readCodexBridgeToken();
    if (!token || !await browser.permissions.contains({ origins: [codexBridgeOrigin] })) {
      throw new Error('Pair the Codex bridge and allow local access in AI settings, then retry Autofill.');
    }
    const deadline = (startedAt ?? Date.now()) + 120_000;
    if (!session.bridgeAccepted) {
      await assertQuestionsCurrent(session);
      const status = await codexBridge(token, { action: 'status' }, signal);
      if (status.signedIn !== true) throw new Error('Codex CLI is unavailable or signed out. Run codex login, then retry.');
      const { requestId } = request;
      await codexBridge(token, { action: 'generate', requestId, prompt: codexLocal.prompt(request), questionIds: request.questions.map(({ id }) => id) }, signal);
      await update((active) => active.status === 'generating' ? { ...active, bridgeAccepted: true } : undefined);
      traceAutofill('AI_GENERATION_STARTED', { tabId, requestId, count: request.questions.length });
    }
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const result = await codexBridge(token, { action: 'result', requestId: request.requestId }, signal);
      if (result.status === 'complete' && typeof result.output === 'string') {
        await receive(session, result.output, signal);
        return;
      }
      if (result.status !== 'pending') throw new Error('Codex did not complete generation. Check CLI sign-in and usage limits, then retry.');
      await new Promise((resolve) => setTimeout(resolve, 1250));
    }
    throw new Error('Codex generation timed out. Retry with fewer questions.');
  } catch (error) {
    await update((active) => ['generating', 'response-ready', 'applying'].includes(active.status) ? { ...active,
      status: signal.aborted ? 'cancelled' : 'failed', pendingResponse: undefined,
      error: signal.aborted ? undefined : error instanceof Error ? error.message : 'AI autofill could not finish.' } : undefined);
  } finally { jobs.delete(request.requestId); }
}

export async function startBackgroundAutofill(session: GenerationSession, windowId: number) {
  const claimed = { ...session, status: 'generating' as const, windowId, startedAt: Date.now() };
  if (!await updater(session)((active) => active.status === 'prompt-ready' ? claimed : undefined)) return false;
  await browser.alarms.create(alarmName, { periodInMinutes: 0.5 });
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
  for (const [requestId, job] of jobs) {
    if (job.tabId !== tabId) continue;
    job.stop?.();
    job.controller.abort();
    if (job.provider === 'CODEX_LOCAL') void readCodexBridgeToken().then((token) =>
      token ? codexBridge(token, { action: 'cancel', requestId }) : undefined).catch(() => {});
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
  const token = session.request.preferences.provider === 'CODEX_LOCAL' && await readCodexBridgeToken();
  if (token) void codexBridge(token, { action: 'cancel', requestId }).catch(() => {});
  return true;
}

export async function undoBackgroundAutofill(tabId: number, profileId: string, requestId: string) {
  const session = await readGenerationSession(tabId, profileId);
  if (!session?.execution || session.request.requestId !== requestId || session.status === 'applying' || busySession(session.execution)) return false;
  return await navigator.locks.request(`background-ai-undo:${requestId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    const active = await readGenerationSession(tabId, profileId);
    if (!active?.execution || active.request.requestId !== requestId || active.execution.tabId !== tabId ||
      active.execution.profileId !== profileId || (await profileRepository.read()).activeProfileId !== profileId) return false;
    // Undo uses the original execution owner and page ID. The content script rechecks both against the live document.
    const undo = backgroundEngine(active);
    const result = await undo.engine.undo();
    await undo.flushed();
    return Boolean(result);
  });
}
