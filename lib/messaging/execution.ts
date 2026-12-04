import { isSemanticField } from '../../core/classification/SemanticFieldRegistry';
import { executionIssues, executionStatuses, fillKinds, handlerIds, type ExecutionIssue, type ExecutionScope, type ExecutionSettings,
  type FillOperation, type FillValue, type OperationApproval, type OperationRef, type OperationResult } from '../../models/execution';
import { maxFields } from '../../models/scanner';

type Action = { action: 'begin'; approved: OperationApproval[]; settings: ExecutionSettings } |
  { action: 'step'; operation: FillOperation } | { action: 'undo'; operationId: string } |
  { action: 'stop' | 'finish' };
export type ExecutionRequest = Action & {
  type: 'applypilot/execution-request'; requestId: string; scope: ExecutionScope;
  tabId: number; windowId: number; profileId: string; profileUpdatedAt: string;
};
export type ExecutionCommand = Action & {
  type: 'applypilot/execution-command'; requestId: string; scope: ExecutionScope; owner: string;
};
export interface ExecutionReply {
  type: 'applypilot/execution-reply'; requestId: string; issue: ExecutionIssue | null; result: OperationResult | null;
}
export const executionReply = (requestId: string, issue: ExecutionIssue | null = null, result: OperationResult | null = null): ExecutionReply =>
  ({ type: 'applypilot/execution-reply', requestId, issue, result });

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const int = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const real = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const frame = (value: unknown) => value === 'main' || uuid(value);
const origin = (value: unknown) => {
  if (typeof value !== 'string') return false;
  try { const url = new URL(value); return url.origin === value && ['https:', 'http:'].includes(url.protocol); }
  catch { return false; }
};
function scope(value: unknown): value is ExecutionScope {
  return object(value) && uuid(value.sessionId) && uuid(value.planId) && uuid(value.pageId) && uuid(value.scanId) && origin(value.origin);
}
function ref(value: unknown): value is OperationRef {
  return object(value) && uuid(value.id) && uuid(value.fieldId) && frame(value.frameId);
}
export function isExecutionSettings(value: unknown): value is ExecutionSettings {
  return object(value) && int(value.retries, 0, 2) && int(value.operationTimeout, 300, 3000) &&
    int(value.verificationTimeout, 100, 800) && typeof value.highlightFailures === 'boolean' &&
    typeof value.rescan === 'boolean' && typeof value.detailedReports === 'boolean';
}
function fillValue(value: unknown): value is FillValue {
  if (!object(value)) return false;
  switch (value.type) {
    case 'text': return typeof value.text === 'string' && value.text.length <= 16000 &&
      (value.expectedCallingCode === undefined || typeof value.expectedCallingCode === 'string' && /^[1-9]\d{0,2}$/.test(value.expectedCallingCode));
    case 'checked': return typeof value.checked === 'boolean';
    case 'options': return Array.isArray(value.ids) && value.ids.length > 0 && value.ids.length <= 80 &&
      value.ids.every(uuid) && new Set(value.ids).size === value.ids.length;
    case 'search': return typeof value.answer === 'string' && value.answer.length > 0 && value.answer.length <= 180 && isSemanticField(value.semantic);
    default: return false;
  }
}
function approval(value: unknown): value is OperationApproval {
  return object(value) && fillKinds.some((kind) => kind === value.kind) &&
    typeof value.reviewed === 'boolean' && typeof value.overwrite === 'boolean' && (!value.overwrite || value.reviewed) && ref(value);
}
function action(value: Record<string, unknown>) {
  switch (value.action) {
    case 'begin': return isExecutionSettings(value.settings) && Array.isArray(value.approved) && value.approved.length > 0 &&
      value.approved.length <= maxFields && value.approved.every(approval) &&
      new Set(value.approved.map(({ id }) => id)).size === value.approved.length &&
      new Set(value.approved.map(({ fieldId }) => fieldId)).size === value.approved.length;
    case 'step': return object(value.operation) && fillValue(value.operation.value) && approval(value.operation);
    case 'undo': return uuid(value.operationId);
    case 'stop': case 'finish': return true;
    default: return false;
  }
}
export function isExecutionRequest(value: unknown): value is ExecutionRequest {
  return object(value) && value.type === 'applypilot/execution-request' && uuid(value.requestId) && scope(value.scope) &&
    int(value.tabId, 0, Number.MAX_SAFE_INTEGER) && int(value.windowId, 0, Number.MAX_SAFE_INTEGER) &&
    uuid(value.profileId) && typeof value.profileUpdatedAt === 'string' && Number.isFinite(Date.parse(value.profileUpdatedAt)) && action(value);
}
export function isExecutionCommand(value: unknown): value is ExecutionCommand {
  return object(value) && value.type === 'applypilot/execution-command' && uuid(value.requestId) && scope(value.scope) &&
    typeof value.owner === 'string' && (uuid(value.owner) || /^[a-f0-9]{32}$/i.test(value.owner)) && action(value);
}
export function isExecutionReply(value: unknown): value is ExecutionReply {
  if (!object(value) || value.type !== 'applypilot/execution-reply' || !uuid(value.requestId) ||
    !(value.issue === null || executionIssues.some((issue) => issue === value.issue))) return false;
  const result = value.result;
  return result === null || (object(result) && executionStatuses.some((status) => status === result.status) &&
    (result.handler === null || handlerIds.some((handler) => handler === result.handler)) && uuid(result.sessionId) &&
    real(result.startedAt) && real(result.completedAt) && real(result.durationMs) &&
    int(result.attempts, 0, 3) && real(result.verificationMs) &&
    ['verified', 'rejected', 'unavailable'].some((item) => item === result.verification) &&
    ['valid', 'invalid', 'unavailable'].some((item) => item === result.validation) &&
    (result.error === null || executionStatuses.some((status) => status === result.error)) &&
    typeof result.undo === 'boolean' && ref(result));
}
