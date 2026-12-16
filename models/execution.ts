import type { SemanticField } from '../core/classification/SemanticFieldRegistry';
import type { AttachmentPayload, AttachmentReference } from './document';

export const fillKinds = ['SET_TEXT', 'SET_TEXTAREA', 'SET_CONTENTEDITABLE', 'SET_NUMBER', 'SET_DATE',
  'SELECT_OPTION', 'SELECT_RADIO', 'SET_CHECKBOX', 'SELECT_MULTIPLE', 'SELECT_CUSTOM_OPTION', 'ATTACH_FILE'] as const;
export type FillKind = (typeof fillKinds)[number];
export const adapterHandlerIds = ['greenhouse-combobox', 'greenhouse-phone', 'lever-location'] as const;
export type AdapterHandlerId = (typeof adapterHandlerIds)[number];
export const handlerIds = [...fillKinds, ...adapterHandlerIds] as const;

export interface OperationRef { id: string; fieldId: string; frameId: string }
export type FillValue = { type: 'text'; text: string; expectedCallingCode?: string; documentContextRevision?: string;
  savedAnswer?: { id: string; revision: string; match: 'EXACT' | 'NORMALIZED' | 'SIMILAR' | 'PARTIAL' | 'NO_MATCH' | 'CONTEXT_MISMATCH' } } | { type: 'checked'; checked: boolean } |
  { type: 'options'; ids: string[]; partial?: true } |
  { type: 'search'; answer: string; semantic: SemanticField; country?: string; additional?: string[] } |
  { type: 'document'; reference: AttachmentReference; payload?: AttachmentPayload };
export interface FillOperation extends OperationRef {
  kind: FillKind;
  value: FillValue;
  reviewed: boolean;
  overwrite: boolean;
  attachment?: AttachmentReference;
}
export type OperationApproval = Omit<FillOperation, 'value'>;
export interface ExecutionScope {
  sessionId: string;
  planId: string;
  pageId: string;
  scanId: string;
  origin: string;
}
export interface ExecutionSettings {
  retries: number;
  operationTimeout: number;
  verificationTimeout: number;
  highlightFailures: boolean;
  rescan: boolean;
  detailedReports: boolean;
  dropdowns?: DropdownPreferences;
}
export interface DropdownPreferences { enabled: boolean; searchable: boolean; autocomplete: boolean; multiple: boolean; protectExisting: boolean }
export const defaultDropdownPreferences: DropdownPreferences = {
  enabled: true, searchable: true, autocomplete: true, multiple: true, protectExisting: true,
};
export const defaultExecutionSettings: ExecutionSettings = {
  retries: 1, operationTimeout: 1500, verificationTimeout: 250, highlightFailures: false, rescan: true, detailedReports: false,
};
export const executionStatuses = ['FILLED', 'FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED', 'ATTACHMENT_UNAVAILABLE', 'ATTACHMENT_INCOMPATIBLE',
  'PARTIALLY_SELECTED', 'OPTIONS_UNAVAILABLE', 'AMBIGUOUS_OPTION',
  'ALREADY_CORRECT', 'SKIPPED_EXISTING_VALUE', 'SKIPPED_REVIEW_REQUIRED',
  'UNSUPPORTED', 'TARGET_NOT_FOUND', 'AMBIGUOUS_TARGET', 'TARGET_NOT_INTERACTABLE', 'OPTION_NOT_FOUND',
  'VALIDATION_FAILED', 'VERIFICATION_FAILED', 'TARGET_VALUE_CHANGED', 'STALE_PLAN', 'TIMEOUT', 'CANCELLED', 'FAILED',
  'RESTORED', 'UNDO_CONFLICT'] as const;
export type OperationStatus = (typeof executionStatuses)[number];
export const executionIssues = ['BUSY', 'STALE_PLAN', 'STALE_SCAN', 'DOCUMENT_CHANGED', 'FRAME_UNAVAILABLE', 'FIELD_UNAVAILABLE',
  'PROFILE_CHANGED', 'DOCUMENT_CONTEXT_CHANGED', 'NO_ACCESS', 'INSECURE_PAGE', 'TAB_CHANGED', 'INVALID_PAYLOAD', 'NOT_APPROVED', 'UNEXPECTED_REPLY', 'INTERNAL_ERROR',
  'PANEL_TIMEOUT', 'CONTENT_TIMEOUT', 'CONTENT_UNAVAILABLE', 'CHANNEL_CLOSED', 'CONTEXT_INVALIDATED',
  'PROTOCOL_MISMATCH', 'REQUEST_EXPIRED', 'TRANSPORT_ERROR'] as const;
export type ExecutionIssue = (typeof executionIssues)[number];
export const executionStages = ['PANEL_DISPATCHED', 'WORKER_RECEIVED', 'WORKER_VALIDATED', 'CONTENT_DISPATCHED',
  'CONTENT_RECEIVED', 'HANDLER_STARTED', 'FIELD_RESOLVED', 'DOM_WRITE_STARTED', 'DOM_WRITE_COMPLETED', 'VALUE_VERIFIED'] as const;
export type ExecutionStage = (typeof executionStages)[number];
export const transportCodes = ['CONTEXT_INVALIDATED', 'NO_RECEIVER', 'CHANNEL_CLOSED', 'TARGET_GONE', 'API_ERROR'] as const;
export type TransportCode = (typeof transportCodes)[number];
export interface ExecutionDelivery { stage: ExecutionStage; code?: TransportCode }
export interface ExecutionTransfer extends ExecutionDelivery {
  requestId: string;
  action: 'begin' | 'step' | 'undo' | 'stop' | 'finish';
  issue: ExecutionIssue | null;
  resultStatus?: OperationStatus;
}
export function executionRecovery(issue: ExecutionIssue | null): 'rescan' | 'reopen-panel' | null {
  switch (issue) {
    case 'CONTEXT_INVALIDATED': return 'reopen-panel';
    case 'PANEL_TIMEOUT': case 'CONTENT_TIMEOUT': case 'CONTENT_UNAVAILABLE': case 'CHANNEL_CLOSED':
    case 'PROTOCOL_MISMATCH': case 'REQUEST_EXPIRED': case 'TRANSPORT_ERROR': case 'UNEXPECTED_REPLY':
    case 'STALE_SCAN': case 'STALE_PLAN': case 'FIELD_UNAVAILABLE': case 'FRAME_UNAVAILABLE': case 'INTERNAL_ERROR':
      return 'rescan';
    default: return null;
  }
}
export interface OperationResult extends OperationRef {
  sessionId: string;
  status: OperationStatus;
  handler: (typeof handlerIds)[number] | null;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  attempts: number;
  verificationMs: number;
  valueRevision?: string;
  verification: 'verified' | 'rejected' | 'unavailable';
  validation: 'valid' | 'invalid' | 'unavailable';
  error: OperationStatus | null;
  undo: boolean;
  selectedLabels?: string[];
}

export type SessionStatus = 'VALIDATING' | 'RUNNING' | 'CANCELLING' | 'CANCELLED' | 'COMPLETED' |
  'COMPLETED_WITH_ERRORS' | 'FAILED' | 'UNDOING' | 'UNDONE' | 'PARTIALLY_UNDONE';
export interface ExecutionRow extends OperationRef { label: string; semantic: SemanticField; required: boolean }
export interface DeferredField { id: string; label: string; reason: 'review' | 'unsupported' }
export interface ExecutionSession {
  scope: ExecutionScope;
  owner?: string;
  tabId: number;
  windowId: number;
  profileId: string;
  profileUpdatedAt: string;
  status: SessionStatus;
  startedAt: number;
  completedAt: number | null;
  operations: ExecutionRow[];
  deferred: DeferredField[];
  currentField: string | null;
  issue: ExecutionIssue | null;
  results: OperationResult[];
  restorations: OperationResult[];
  transfers: ExecutionTransfer[];
  newFields: number;
  undoDurationMs: number | null;
}

export const statusText: Record<OperationStatus, string> = {
  PARTIALLY_SELECTED: 'Some requested options were selected and verified. Review the remaining choices.',
  OPTIONS_UNAVAILABLE: 'The dropdown options did not become available. Open the field on the website or retry.',
  AMBIGUOUS_OPTION: 'More than one live option matches. Choose one on the website.',
  FILLED: 'Filled and verified', ALREADY_CORRECT: 'Already correct',
  FILE_SELECTED: 'File selected. Check website upload status.',
  UPLOAD_PENDING: 'File selected. The website reports an upload in progress.',
  UPLOAD_CONFIRMED: 'The website reports that the file uploaded.',
  ATTACHMENT_UNAVAILABLE: 'The active document changed or could not be retrieved. Select it again or attach it on the website.',
  ATTACHMENT_INCOMPATIBLE: 'The website does not accept this document. Choose a compatible file or attach it manually.',
  SKIPPED_EXISTING_VALUE: 'Existing value preserved. Review the field before replacing it.',
  SKIPPED_REVIEW_REQUIRED: 'This question needs explicit review on the website.',
  UNSUPPORTED: 'This control requires manual entry.',
  TARGET_NOT_FOUND: 'The field was removed or replaced. Rescan to find it.',
  AMBIGUOUS_TARGET: 'Multiple controls could match. Review the field on the website.',
  TARGET_NOT_INTERACTABLE: 'This field is hidden, disabled, read-only, or inactive.',
  OPTION_NOT_FOUND: 'The approved option is unavailable or ambiguous. Review it on the website.',
  VALIDATION_FAILED: 'The proposed value failed the field’s validation.',
  VERIFICATION_FAILED: 'The website rejected or changed the value. Review the field on the website.',
  TARGET_VALUE_CHANGED: 'This field changed after approval. Its current value was kept.',
  STALE_PLAN: 'This plan is stale. Rescan and review the current application.',
  TIMEOUT: 'The control did not respond in time.',
  CANCELLED: 'Stopped before the operation could be verified.',
  FAILED: 'The control could not be updated.',
  RESTORED: 'Previous state restored.',
  UNDO_CONFLICT: 'The field changed after autofill. Its current value was kept.',
};
export const issueText: Record<ExecutionIssue, string> = {
  BUSY: 'Another autofill batch is active in this document.',
  STALE_PLAN: statusText.STALE_PLAN,
  STALE_SCAN: 'The form changed. Review the refreshed answers before filling.',
  DOCUMENT_CHANGED: 'The application page changed. Review the current application.',
  FRAME_UNAVAILABLE: 'An application frame is unavailable. Refresh the form.',
  FIELD_UNAVAILABLE: 'A selected field changed or disappeared. Refresh the form.',
  PROFILE_CHANGED: 'The active profile changed. Review a new plan before filling.',
  DOCUMENT_CONTEXT_CHANGED: 'The document context changed. Prepare and review new AI answers before filling.',
  NO_ACCESS: 'Chrome page access is unavailable. Open ApplyPilot from the toolbar and rescan.',
  INSECURE_PAGE: 'Autofill requires an HTTPS application page. Open the employer’s secure application link.',
  TAB_CHANGED: 'The application tab changed or closed.',
  PANEL_TIMEOUT: 'Chrome did not return an autofill result. Recheck the form before filling again.',
  CONTENT_TIMEOUT: 'The application tab did not respond in time. Recheck the form before filling again.',
  CONTENT_UNAVAILABLE: 'The page scanner disconnected. Recheck the form to reconnect it.',
  CHANNEL_CLOSED: 'The autofill connection closed. Recheck the form before filling again.',
  CONTEXT_INVALIDATED: 'ApplyPilot reloaded. Reopen the side panel to continue.',
  PROTOCOL_MISMATCH: 'The page and panel are running different versions. Recheck the form to reconnect.',
  REQUEST_EXPIRED: 'The autofill request expired before the page could run it. Recheck the form.',
  TRANSPORT_ERROR: 'Chrome could not deliver the autofill request. Recheck the form before filling again.',
  INVALID_PAYLOAD: 'A proposed answer could not be sent. Refresh and review the field.',
  NOT_APPROVED: 'The operation no longer matches the approved batch. Review the current answers.',
  UNEXPECTED_REPLY: 'The page response did not match the autofill operation. Check the form before retrying.',
  INTERNAL_ERROR: 'Autofill could not continue. Refresh the form and try again.',
};
