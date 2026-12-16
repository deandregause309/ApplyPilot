import { browser } from 'wxt/browser';
import { executionEnvelope, executionProtocolVersion, executionReply, isExecutionReply, panelResponseMs,
  type ExecutionRequest } from '../messaging/execution';
import { executionRecovery, executionStages, type ExecutionIssue, type ExecutionSession, type ExecutionSettings,
  type OperationResult, type TransportCode } from '../../models/execution';
import type { PreparedOperation } from '../../core/execution/Preflight';
import { traceExecution, transportError, transportIssue } from '../messaging/ExecutionTrace';

export const failedOperation = ({ status }: Pick<OperationResult, 'status'>) => !['FILLED', 'FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED', 'ALREADY_CORRECT', 'SKIPPED_EXISTING_VALUE',
  'SKIPPED_REVIEW_REQUIRED', 'UNSUPPORTED', 'CANCELLED', 'RESTORED'].includes(status);
export const busySession = (session: ExecutionSession | null) => Boolean(session &&
  ['VALIDATING', 'RUNNING', 'CANCELLING', 'UNDOING'].includes(session.status));

type Envelope = 'type' | 'requestId' | 'scope' | 'tabId' | 'windowId' | 'profileId' | 'profileUpdatedAt' | 'panelId' | 'protocol' | 'expiresAt';
type StripEnvelope<T> = T extends ExecutionRequest ? Omit<T, Envelope> : never;
type Action = StripEnvelope<ExecutionRequest>;
type Batch = Omit<ExecutionSession, 'status' | 'startedAt' | 'completedAt' | 'operations' | 'currentField' |
  'issue' | 'results' | 'restorations' | 'transfers' | 'newFields' | 'undoDurationMs'>;

const uncertainDelivery = (issue: ExecutionIssue | null) =>
  issue !== null && ['PANEL_TIMEOUT', 'CONTENT_TIMEOUT', 'CHANNEL_CLOSED', 'TRANSPORT_ERROR', 'UNEXPECTED_REPLY', 'PROTOCOL_MISMATCH'].includes(issue);

async function send(session: ExecutionSession, action: Action, panelId: string, deliver: (request: ExecutionRequest) => Promise<unknown>,
  responseTimeoutMs = panelResponseMs) {
  const { scope, tabId, windowId, profileId, profileUpdatedAt } = session;
  const requestId = crypto.randomUUID();
  const payload: ExecutionRequest = { ...action, type: 'applypilot/execution-request', requestId,
    scope, tabId, windowId, profileId, profileUpdatedAt, panelId, protocol: executionProtocolVersion, expiresAt: Date.now() + responseTimeoutMs };
  const failure = (issue: ExecutionIssue, code?: TransportCode) => {
    traceExecution(requestId, 'TRANSPORT_FAILURE', code ?? issue);
    return executionReply(requestId, issue, null, { stage: 'PANEL_DISPATCHED', ...(code ? { code } : {}) });
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (action.action === 'begin') traceExecution(requestId, 'PLAN_VALIDATED');
    traceExecution(requestId, 'PANEL_DISPATCHED', action.action);
    const timeout = Symbol();
    const response: unknown = await Promise.race([
      deliver(payload),
      new Promise((resolve) => { timer = setTimeout(() => resolve(timeout), responseTimeoutMs); }),
    ]);
    if (response === timeout) return failure('PANEL_TIMEOUT');
    const envelope = executionEnvelope(response, 'applypilot/execution-reply');
    if (envelope?.requestId === requestId && !envelope.compatible) return failure('PROTOCOL_MISMATCH');
    if (isExecutionReply(response) && response.requestId === requestId) {
      traceExecution(requestId, 'PANEL_RESPONSE_RECEIVED', response.issue ?? response.result?.status);
      if ((action.action === 'step' || action.action === 'undo') && !response.issue && !response.result) {
        return { ...response, issue: 'UNEXPECTED_REPLY' as const };
      }
      return response;
    }
    return failure(response == null ? 'CONTEXT_INVALIDATED' : 'UNEXPECTED_REPLY');
  } catch (error) {
    const code = transportError(error);
    return failure(transportIssue(code, 'panel'), code);
  }
  finally { clearTimeout(timer); }
}

export function createExecutionCoordinator(publish: (session: ExecutionSession) => void, options: {
  deliver?: (request: ExecutionRequest) => Promise<unknown>; initial?: ExecutionSession; continueOnFieldChange?: boolean;
  append?: boolean; stepResponseMs?: number;
} = {}) {
  const panelId = crypto.randomUUID();
  const deliver = options.deliver ?? ((request) => browser.runtime.sendMessage(request));
  async function dispatch(session: ExecutionSession, action: Action, publishTransfer = true) {
    const response = await send(session, action, panelId, deliver, action.action === 'step' ? options.stepResponseMs : undefined);
    if (publishTransfer && state?.scope.sessionId === session.scope.sessionId) {
      update({ owner: response.owner ?? state.owner, transfers: [...state.transfers, { requestId: response.requestId, action: action.action,
        issue: response.issue, resultStatus: response.result?.status, ...response.delivery }] });
    }
    return response;
  }
  let state: ExecutionSession | null = options.initial ?? null;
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
      const prior = options.append && state?.scope.sessionId === batch.scope.sessionId ? state : undefined;
      state = { ...batch, operations: operations.map(({ row }) => row), status: 'VALIDATING', startedAt: Date.now(),
        completedAt: null, currentField: null, issue: null, results: [], restorations: [], transfers: [], newFields: 0, undoDurationMs: null };
      const session = state;
      if (!prior) publish(session);
      const results: OperationResult[] = [];
      let issue: ExecutionIssue | null = null;
      let rejected: ExecutionSession | undefined;
      try {
        const initial = await dispatch(session, { action: 'begin', approved: operations.map(({ operation: { id, fieldId, frameId, kind, reviewed, overwrite, attachment } }) =>
          ({ id, fieldId, frameId, kind, reviewed, overwrite, ...(attachment ? { attachment } : {}) })), settings }, !prior);
        issue = initial.issue;
        if (!issue) {
          begun = true;
          if (prior) {
            results.push(...prior.results);
            update({ operations: [...prior.operations, ...session.operations], results: [...results], startedAt: prior.startedAt,
              transfers: [...prior.transfers, ...state.transfers], restorations: prior.restorations });
          }
          if (!stopRequested) update({ status: 'RUNNING' });
          for (const { row, operation } of operations) {
            if (stopRequested || issue) break;
            update({ currentField: row.label });
            const response = await dispatch(session, { action: 'step', operation });
            issue = response.issue;
            if (!response.result) break;
            results.push(response.result);
            update({ results: [...results] });
            if (response.result.status === 'STALE_PLAN' && !options.continueOnFieldChange) issue = 'STALE_PLAN';
            if (response.result.status === 'CANCELLED') stopRequested = true;
          }
        }
      } catch {
        issue = 'INTERNAL_ERROR';
      } finally {
        // Finish is scope-checked in the content script. After a transport failure,
        // it can release a surviving session without delaying the failure UI.
        if (uncertainDelivery(issue)) void send(session, { action: 'finish' }, panelId, deliver);
        else if (begun) {
          await stopping;
          const final = await dispatch(session, { action: 'finish' });
          issue ??= final.issue;
        }
        if (prior && !begun) {
          // A rejected begin leaves the previous content scope available for Undo.
          state = prior;
          publish(prior);
          rejected = { ...session, status: 'FAILED', issue, completedAt: Date.now() };
        } else {
          update({ currentField: null, completedAt: Date.now(), issue,
            status: stopRequested ? 'CANCELLED' : issue ? 'FAILED' : results.some(failedOperation) ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED' });
        }
        begun = false;
      }
      return rejected ?? state;
    },
    stop() {
      if (!state || !['VALIDATING', 'RUNNING', 'CANCELLING'].includes(state.status)) return;
      if (stopRequested) return;
      stopRequested = true;
      update({ status: 'CANCELLING' });
      if (begun) stopping = dispatch(state, { action: 'stop' });
    },
    async undo(session = state) {
      if (!session || busySession(state)) return;
      const pending = session.results.filter(({ id, undo }) => undo && !session.restorations.some((result) => result.id === id)).reverse();
      if (!pending.length) return;
      state = session;
      const previous = [...session.restorations];
      const start = performance.now();
      let issue: ExecutionIssue | null = null;
      update({ status: 'UNDOING' });
      try {
        for (const { id } of pending) {
          const response = await dispatch(session, { action: 'undo', operationId: id });
          if (response.issue || !response.result) { issue = response.issue ?? 'STALE_PLAN'; break; }
          previous.push(response.result);
          update({ restorations: [...previous] });
        }
      } catch {
        issue = 'INTERNAL_ERROR';
      } finally {
        update({ issue, undoDurationMs: performance.now() - start,
          status: issue || previous.some((result) => result.status !== 'RESTORED') ? 'PARTIALLY_UNDONE' : 'UNDONE' });
      }
      return state;
    },
    setNewFields(count: number) { update({ newFields: count }); },
  };
}

export function sanitizedExecutionReport(session: ExecutionSession, detailed: boolean) {
  const { status, issue, startedAt, completedAt, newFields, undoDurationMs } = session;
  const sanitize = ({ status, handler, durationMs, verificationMs, attempts, verification, validation }: OperationResult) =>
    ({ status, handler, durationMs, verificationMs, attempts, verification, validation });
  const results = session.results.map(sanitize);
  const failure = issue ? session.transfers.find((transfer) => transfer.issue === issue) :
    session.transfers.findLast(({ resultStatus }) => resultStatus && failedOperation({ status: resultStatus }));
  const transfer = failure ?? session.transfers.findLast(({ resultStatus }) => resultStatus) ?? session.transfers.at(-1);
  const transfers = (detailed ? session.transfers : transfer ? [transfer] : []).map((entry) => {
    const stage = executionStages.indexOf(entry.stage);
    const dispatched = stage >= executionStages.indexOf('CONTENT_DISPATCHED');
    const acknowledged = stage >= executionStages.indexOf('CONTENT_RECEIVED');
    return { ...entry, dispatched: stage === 0 ? null : dispatched,
      contentAcknowledged: dispatched && !acknowledged || stage === 0 ? null : acknowledged,
      handlerStarted: dispatched && !acknowledged || stage === 0 ? null : stage >= executionStages.indexOf('HANDLER_STARTED') };
  });
  return { status, issue, newFields, durationMs: completedAt === null ? null : completedAt - startedAt,
    failureCode: issue ?? failure?.resultStatus ?? null, failureStage: issue || failure ? transfer?.stage ?? null : null,
    recovery: executionRecovery(issue), transfers,
    undoDurationMs, total: session.operations.length, completed: results.length,
    filled: results.filter((result) => result.status === 'FILLED').length,
    textareasFilled: results.filter(({ status, handler }) => status === 'FILLED' && handler === 'SET_TEXTAREA').length,
    filesSelected: results.filter(({ status }) => ['FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED'].includes(status)).length,
    uploadsPending: results.filter(({ status }) => status === 'UPLOAD_PENDING').length,
    uploadsConfirmed: results.filter(({ status }) => status === 'UPLOAD_CONFIRMED').length,
    alreadyCorrect: results.filter((result) => result.status === 'ALREADY_CORRECT').length,
    failed: session.results.filter(failedOperation).length,
    ...(detailed ? { results, restorations: session.restorations.map(sanitize) } : {}) };
}
