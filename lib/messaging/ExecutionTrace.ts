import type { ExecutionIssue, ExecutionStage, TransportCode } from '../../models/execution';

export function transportError(error: unknown): TransportCode {
  const message = error instanceof Error ? error.message : '';
  if (/extension context invalidated/i.test(message)) return 'CONTEXT_INVALIDATED';
  if (/receiving end does not exist|could not establish connection/i.test(message)) return 'NO_RECEIVER';
  if (/message (?:port|channel) closed|asynchronous response/i.test(message)) return 'CHANNEL_CLOSED';
  if (/no tab with id|frame.*(?:removed|not found)|document.*(?:removed|not found)/i.test(message)) return 'TARGET_GONE';
  return 'API_ERROR';
}

export function transportIssue(code: TransportCode, endpoint: 'panel' | 'content'): ExecutionIssue {
  switch (code) {
    case 'NO_RECEIVER': return endpoint === 'content' ? 'CONTENT_UNAVAILABLE' : 'CONTEXT_INVALIDATED';
    case 'CONTEXT_INVALIDATED': return endpoint === 'content' ? 'CONTENT_UNAVAILABLE' : 'CONTEXT_INVALIDATED';
    case 'CHANNEL_CLOSED': return 'CHANNEL_CLOSED';
    case 'TARGET_GONE': return 'DOCUMENT_CHANGED';
    default: return 'TRANSPORT_ERROR';
  }
}

export function traceExecution(requestId: string, stage: ExecutionStage | 'PLAN_VALIDATED' | 'CONTENT_RESPONSE_SENT' |
  'WORKER_RESPONSE_SENT' | 'PANEL_RESPONSE_RECEIVED' | 'TRANSPORT_FAILURE', code?: string) {
  if (import.meta.env.DEV) console.debug('[ApplyPilot execution]', { requestId, stage, code });
}
