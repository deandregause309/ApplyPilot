import { browser } from 'wxt/browser';
import { isExecutionReply, type ExecutionRequest } from '../messaging/execution';
import type { ExecutionIssue, ExecutionSession, ExecutionSettings, OperationResult } from '../../models/execution';
import type { PreparedOperation } from '../../core/execution/Preflight';

export const failedOperation = (result: OperationResult) => !['FILLED', 'ALREADY_CORRECT', 'SKIPPED_EXISTING_VALUE',
  'SKIPPED_REVIEW_REQUIRED', 'UNSUPPORTED', 'CANCELLED', 'RESTORED'].includes(result.status);
export const busySession = (session: ExecutionSession | null) => Boolean(session &&
  ['VALIDATING', 'RUNNING', 'CANCELLING', 'UNDOING'].includes(session.status));

type Envelope = 'type' | 'requestId' | 'scope' | 'tabId' | 'windowId' | 'profileId' | 'profileUpdatedAt';
type StripEnvelope<T> = T extends ExecutionRequest ? Omit<T, Envelope> : never;
type Action = StripEnvelope<ExecutionRequest>;
type Batch = Omit<ExecutionSession, 'status' | 'startedAt' | 'completedAt' | 'operations' | 'currentField' |
  'issue' | 'results' | 'restorations' | 'newFields' | 'undoDurationMs'>;

async function send(session: ExecutionSession, action: Action) {
  const { scope, tabId, windowId, profileId, profileUpdatedAt } = session;
  const requestId = crypto.randomUUID();
  const payload: ExecutionRequest = { ...action, type: 'applypilot/execution-request', requestId,
    scope, tabId, windowId, profileId, profileUpdatedAt };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response: unknown = await Promise.race([
      browser.runtime.sendMessage(payload),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), 5000); }),
    ]);
    if (isExecutionReply(response) && response.requestId === requestId) return response;
  } catch { /* A closed tab or unloaded extension ends the batch. */ }
  finally { clearTimeout(timer); }
  return { issue: 'DISCONNECTED' as const, result: null };
}

export function createExecutionCoordinator(publish: (session: ExecutionSession) => void) {
  let state: ExecutionSession | null = null;
  let stopRequested = false;
  let stopping: Promise<unknown> | undefined;
  let begun = false;
  function update(patch: Partial<ExecutionSession>) {
    if (!state) return;
    state = { ...state, ...patch };
    publish(state);
  }
  return {
    get busy() { return busySession(state); },
    async start(batch: Batch, operations: PreparedOperation[], settings: ExecutionSettings) {
      if (busySession(state) || !operations.length) return null;
      stopRequested = false;
      stopping = undefined;
      begun = false;
      state = { ...batch, operations: operations.map(({ row }) => row), status: 'VALIDATING', startedAt: Date.now(),
        completedAt: null, currentField: null, issue: null, results: [], restorations: [], newFields: 0, undoDurationMs: null };
      const session = state;
      publish(session);
      const results: OperationResult[] = [];
      const initial = await send(session, { action: 'begin', approved: operations.map(({ operation: { id, fieldId, frameId, kind, reviewed, overwrite } }) =>
        ({ id, fieldId, frameId, kind, reviewed, overwrite })), settings });
      let issue = initial.issue;
      if (!issue) {
        begun = true;
        if (!stopRequested) update({ status: 'RUNNING' });
        for (const { row, operation } of operations) {
          if (stopRequested || issue) break;
          update({ currentField: row.label });
          const response = await send(session, { action: 'step', operation });
          issue = response.issue;
          if (!response.result) { issue ??= 'DISCONNECTED'; break; }
          results.push(response.result);
          update({ results: [...results] });
          if (response.result.status === 'STALE_PLAN') issue = 'STALE_PLAN';
          if (response.result.status === 'CANCELLED') stopRequested = true;
        }
        await stopping;
        const final = await send(session, { action: 'finish' });
        issue ??= final.issue;
      }
      begun = false;
      update({ currentField: null, completedAt: Date.now(), issue,
        status: stopRequested ? 'CANCELLED' : issue ? 'FAILED' : results.some(failedOperation) ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED' });
      return state;
    },
    stop() {
      if (!state || !['VALIDATING', 'RUNNING', 'CANCELLING'].includes(state.status)) return;
      if (stopRequested) return;
      stopRequested = true;
      update({ status: 'CANCELLING' });
      if (begun) stopping = send(state, { action: 'stop' });
    },
    async undo() {
      if (!state || busySession(state)) return;
      const session = state;
      const pending = session.results.filter(({ id, undo }) => undo && !session.restorations.some((result) => result.id === id)).reverse();
      if (!pending.length) return;
      const previous = [...session.restorations];
      const start = performance.now();
      let issue: ExecutionIssue | null = null;
      update({ status: 'UNDOING' });
      for (const { id } of pending) {
        const response = await send(session, { action: 'undo', operationId: id });
        if (response.issue || !response.result) { issue = response.issue ?? 'STALE_PLAN'; break; }
        previous.push(response.result);
        update({ restorations: [...previous] });
      }
      update({ issue, undoDurationMs: performance.now() - start,
        status: issue || previous.some((result) => result.status !== 'RESTORED') ? 'PARTIALLY_UNDONE' : 'UNDONE' });
    },
    setNewFields(count: number) { update({ newFields: count }); },
  };
}

export function sanitizedExecutionReport(session: ExecutionSession, detailed: boolean) {
  const { status, issue, startedAt, completedAt, newFields, undoDurationMs } = session;
  const sanitize = ({ status, handler, durationMs, verificationMs, attempts, verification, validation }: OperationResult) =>
    ({ status, handler, durationMs, verificationMs, attempts, verification, validation });
  const results = session.results.map(sanitize);
  return { status, issue, newFields, durationMs: completedAt === null ? null : completedAt - startedAt,
    undoDurationMs, total: session.operations.length, completed: results.length,
    filled: results.filter((result) => result.status === 'FILLED').length,
    alreadyCorrect: results.filter((result) => result.status === 'ALREADY_CORRECT').length,
    failed: session.results.filter(failedOperation).length,
    ...(detailed ? { results, restorations: session.restorations.map(sanitize) } : {}) };
}
