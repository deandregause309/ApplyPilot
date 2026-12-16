import { isSemanticField } from '../../core/classification/SemanticFieldRegistry';
import { executionIssues, executionStages, executionStatuses, fillKinds, handlerIds, transportCodes,
  type ExecutionDelivery, type ExecutionIssue, type ExecutionScope, type ExecutionSettings,
  type FillOperation, type FillValue, type OperationApproval, type OperationRef, type OperationResult } from '../../models/execution';
import { maxFields } from '../../models/scanner';
import { documentByteLimit, documentCategories, documentMimes, type AttachmentReference } from '../../models/document';

export const executionProtocolVersion = 2;
export const panelResponseMs = 5000;
export const contentResponseMs = 4200;

type Action = { action: 'begin'; approved: OperationApproval[]; settings: ExecutionSettings } |
  { action: 'step'; operation: FillOperation } | { action: 'undo'; operationId: string } |
  { action: 'stop' | 'finish' };
type RecoveryAction = { action: 'recover'; operationId: string };
type RequestEnvelope = {
  type: 'applypilot/execution-request'; requestId: string; scope: ExecutionScope;
  tabId: number; windowId: number; profileId: string; profileUpdatedAt: string; panelId: string;
  protocol: number; expiresAt: number;
};
export type ExecutionRequest = Action & RequestEnvelope;
export type ExecutionRecoveryRequest = RecoveryAction & RequestEnvelope;
export type ExecutionCommand = (Action | RecoveryAction | { action: 'check-file'; operation: FillOperation }) & {
  type: 'applypilot/execution-command'; requestId: string; scope: ExecutionScope; owner: string;
  protocol: number; expiresAt: number; backgroundText?: true; backgroundProfile?: true;
};
export interface ExecutionReply {
  type: 'applypilot/execution-reply'; requestId: string; issue: ExecutionIssue | null; result: OperationResult | null;
  protocol: number; delivery: ExecutionDelivery;
  owner?: string;
}
export const executionReply = (requestId: string, issue: ExecutionIssue | null = null, result: OperationResult | null = null,
  delivery: ExecutionDelivery = { stage: 'CONTENT_RECEIVED' }): ExecutionReply =>
  ({ type: 'applypilot/execution-reply', protocol: executionProtocolVersion, requestId, issue, result, delivery });

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const int = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const real = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const frame = (value: unknown) => value === 'main' || uuid(value);
const supportedFileMimes = new Set<string>(Object.values(documentMimes));
export function isSecureApplicationOrigin(value: string) {
  try {
    const url = new URL(value);
    return url.origin === value && (url.protocol === 'https:' ||
      url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  } catch { return false; }
}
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
    typeof value.rescan === 'boolean' && typeof value.detailedReports === 'boolean' &&
    (value.dropdowns === undefined || object(value.dropdowns) &&
      ['enabled', 'searchable', 'autocomplete', 'multiple', 'protectExisting'].every((key) =>
        typeof (value.dropdowns as Record<string, unknown>)[key] === 'boolean'));
}
function fillValue(value: unknown): value is FillValue {
  if (!object(value)) return false;
  switch (value.type) {
    case 'text': return typeof value.text === 'string' && value.text.length <= 16000 &&
      (value.documentContextRevision === undefined || typeof value.documentContextRevision === 'string' && value.documentContextRevision.length <= 2048) &&
      (value.savedAnswer === undefined || object(value.savedAnswer) && uuid(value.savedAnswer.id) &&
        typeof value.savedAnswer.revision === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value.savedAnswer.revision) &&
        ['EXACT', 'NORMALIZED', 'SIMILAR', 'PARTIAL'].some((kind) => kind === (value.savedAnswer as Record<string, unknown>).match)) &&
      (value.expectedCallingCode === undefined || typeof value.expectedCallingCode === 'string' && /^[1-9]\d{0,2}$/.test(value.expectedCallingCode));
    case 'checked': return typeof value.checked === 'boolean';
    case 'options': return Array.isArray(value.ids) && value.ids.length > 0 && value.ids.length <= 80 &&
      value.ids.every(uuid) && new Set(value.ids).size === value.ids.length && (value.partial === undefined || value.partial === true);
    case 'search': {
      const answer = (item: unknown): item is string => typeof item === 'string' && item.trim().length > 0 && item.length <= 180 &&
        Array.from(item).every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);
      return answer(value.answer) && isSemanticField(value.semantic) &&
        (value.country === undefined || typeof value.country === 'string' && value.country.length <= 80) &&
        (value.additional === undefined || Array.isArray(value.additional) && value.additional.length <= 7 &&
          value.additional.every(answer) && new Set([value.answer, ...value.additional]).size === value.additional.length + 1);
    }
    case 'document': return attachmentRef(value.reference) && (value.payload === undefined || object(value.payload) &&
      typeof value.payload.filename === 'string' && value.payload.filename.length > 0 && value.payload.filename.length <= 255 &&
      !/[\\/]/.test(value.payload.filename) && Array.from(value.payload.filename).every((character) => character.charCodeAt(0) >= 32) &&
      typeof value.payload.mime === 'string' && supportedFileMimes.has(value.payload.mime) &&
      int(value.payload.size, 1, documentByteLimit) && value.payload.checksum === value.reference.checksum &&
      typeof value.payload.base64 === 'string' && value.payload.base64.length === 4 * Math.ceil(Number(value.payload.size) / 3) &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(value.payload.base64));
    default: return false;
  }
}
function attachmentRef(value: unknown): value is AttachmentReference {
  return object(value) && uuid(value.documentId) && typeof value.checksum === 'string' && /^[a-f\d]{64}$/.test(value.checksum) &&
    documentCategories.some((category) => category === value.category);
}
export function sameAttachment(left: AttachmentReference | undefined, right: AttachmentReference | undefined) {
  return left?.documentId === right?.documentId && left?.checksum === right?.checksum && left?.category === right?.category;
}
function approval(value: unknown): value is OperationApproval {
  return object(value) && fillKinds.some((kind) => kind === value.kind) &&
    (value.kind === 'ATTACH_FILE' ? value.reviewed === true && attachmentRef(value.attachment) : value.attachment === undefined) &&
    typeof value.reviewed === 'boolean' && typeof value.overwrite === 'boolean' && (!value.overwrite || value.reviewed) && ref(value);
}
function action(value: Record<string, unknown>) {
  switch (value.action) {
    case 'begin': return isExecutionSettings(value.settings) && Array.isArray(value.approved) && value.approved.length > 0 &&
      value.approved.length <= maxFields && value.approved.every(approval) &&
      new Set(value.approved.map(({ id }) => id)).size === value.approved.length &&
      new Set(value.approved.map(({ fieldId }) => fieldId)).size === value.approved.length;
    case 'step': case 'check-file': {
      const operation = value.operation;
      if (!object(operation)) return false;
      const answer = operation.value;
      if (!approval(operation) || !fillValue(answer)) return false;
      const { kind } = operation;
      if (kind === 'ATTACH_FILE') return answer.type === 'document' && sameAttachment(operation.attachment, answer.reference) &&
        ((value.type === 'applypilot/execution-command' && value.action === 'step') === Boolean(answer.payload));
      if (value.action === 'check-file') return false;
      if (answer.type === 'options' && answer.partial && (!operation.reviewed || !['SELECT_MULTIPLE', 'SELECT_CUSTOM_OPTION'].includes(kind))) return false;
      if (answer.type === 'search' && ['SELECT_OPTION', 'SELECT_MULTIPLE'].includes(kind)) return operation.reviewed && (kind !== 'SELECT_OPTION' || !answer.additional?.length);
      if (kind === 'SELECT_CUSTOM_OPTION') return answer.type === 'options' || answer.type === 'search' && operation.reviewed;
      if (kind === 'SET_CHECKBOX') return answer.type === 'checked' || answer.type === 'options';
      return kind.startsWith('SELECT_') ? answer.type === 'options' :
        answer.type === 'text' && (answer.expectedCallingCode === undefined || kind === 'SET_TEXT');
    }
    case 'undo': case 'recover': return uuid(value.operationId);
    case 'stop': case 'finish': return true;
    default: return false;
  }
}
export function isExecutionRequest(value: unknown): value is ExecutionRequest {
  return object(value) && value.type === 'applypilot/execution-request' && uuid(value.requestId) && scope(value.scope) &&
    value.protocol === executionProtocolVersion && int(value.expiresAt, 0, Number.MAX_SAFE_INTEGER) &&
    int(value.tabId, 0, Number.MAX_SAFE_INTEGER) && int(value.windowId, 0, Number.MAX_SAFE_INTEGER) &&
    uuid(value.panelId) && uuid(value.profileId) && typeof value.profileUpdatedAt === 'string' &&
    Number.isFinite(Date.parse(value.profileUpdatedAt)) && value.action !== 'check-file' && value.action !== 'recover' && action(value);
}

export function executionEnvelope(value: unknown, type: ExecutionRequest['type'] | ExecutionCommand['type'] | ExecutionReply['type']) {
  if (!object(value) || value.type !== type || !uuid(value.requestId)) return null;
  return { requestId: value.requestId, compatible: value.protocol === executionProtocolVersion };
}

export function executionOwner(documentId: string | undefined, panelId: string) {
  // Chrome omits documentId for native side panels. This fallback comes from the
  // already authenticated extension page and is regenerated when that page reloads.
  return documentId && (uuid(documentId) || /^[a-f0-9]{32}$/i.test(documentId)) ? documentId : panelId;
}
export function isExecutionCommand(value: unknown): value is ExecutionCommand {
  return object(value) && value.type === 'applypilot/execution-command' && uuid(value.requestId) && scope(value.scope) &&
    (value.backgroundText === undefined || value.backgroundText === true && value.action === 'begin') &&
    (value.backgroundProfile === undefined || value.backgroundProfile === true && value.action === 'begin') &&
    value.protocol === executionProtocolVersion && int(value.expiresAt, 0, Number.MAX_SAFE_INTEGER) &&
    typeof value.owner === 'string' && (uuid(value.owner) || /^[a-f0-9]{32}$/i.test(value.owner)) && action(value);
}
export function isExecutionReply(value: unknown): value is ExecutionReply {
  if (!object(value) || value.type !== 'applypilot/execution-reply' || !uuid(value.requestId) ||
    value.protocol !== executionProtocolVersion || !isExecutionDelivery(value.delivery) ||
    !(value.owner === undefined || typeof value.owner === 'string' && (uuid(value.owner) || /^[a-f0-9]{32}$/i.test(value.owner))) ||
    !(value.issue === null || executionIssues.some((issue) => issue === value.issue))) return false;
  const result = value.result;
  return result === null || (object(result) && executionStatuses.some((status) => status === result.status) &&
    (result.handler === null || handlerIds.some((handler) => handler === result.handler)) && uuid(result.sessionId) &&
    real(result.startedAt) && real(result.completedAt) && real(result.durationMs) &&
    int(result.attempts, 0, 3) && real(result.verificationMs) &&
    (result.valueRevision === undefined || uuid(result.valueRevision)) &&
    ['verified', 'rejected', 'unavailable'].some((item) => item === result.verification) &&
    ['valid', 'invalid', 'unavailable'].some((item) => item === result.validation) &&
    (result.error === null || executionStatuses.some((status) => status === result.error)) &&
    (result.selectedLabels === undefined || Array.isArray(result.selectedLabels) && result.selectedLabels.length <= 24 &&
      result.selectedLabels.every((label: unknown) => typeof label === 'string' && label.length <= 180)) &&
    typeof result.undo === 'boolean' && ref(result));
}

function isExecutionDelivery(value: unknown): value is ExecutionDelivery {
  return object(value) && executionStages.some((stage) => stage === value.stage) &&
    (value.code === undefined || transportCodes.some((code) => code === value.code));
}
