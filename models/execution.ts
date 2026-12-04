import type { SemanticField } from '../core/classification/SemanticFieldRegistry';

export const fillKinds = ['SET_TEXT', 'SET_TEXTAREA', 'SET_CONTENTEDITABLE', 'SET_NUMBER', 'SET_DATE',
  'SELECT_OPTION', 'SELECT_RADIO', 'SET_CHECKBOX', 'SELECT_MULTIPLE', 'SELECT_CUSTOM_OPTION'] as const;
export type FillKind = (typeof fillKinds)[number];
export const handlerIds = [...fillKinds, 'greenhouse-combobox', 'greenhouse-phone'] as const;

export interface OperationRef { id: string; fieldId: string; frameId: string }
export type FillValue = { type: 'text'; text: string; expectedCallingCode?: string } | { type: 'checked'; checked: boolean } |
  { type: 'options'; ids: string[] } | { type: 'search'; answer: string; semantic: SemanticField };
export interface FillOperation extends OperationRef {
  kind: FillKind;
  value: FillValue;
  reviewed: boolean;
  overwrite: boolean;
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
}
export const defaultExecutionSettings: ExecutionSettings = {
  retries: 1, operationTimeout: 1500, verificationTimeout: 250, highlightFailures: false, rescan: true, detailedReports: false,
};
export const executionStatuses = ['FILLED', 'ALREADY_CORRECT', 'SKIPPED_EXISTING_VALUE', 'SKIPPED_REVIEW_REQUIRED',
  'UNSUPPORTED', 'TARGET_NOT_FOUND', 'AMBIGUOUS_TARGET', 'TARGET_NOT_INTERACTABLE', 'OPTION_NOT_FOUND',
  'VALIDATION_FAILED', 'VERIFICATION_FAILED', 'STALE_PLAN', 'TIMEOUT', 'CANCELLED', 'FAILED',
  'RESTORED', 'UNDO_CONFLICT'] as const;
export type OperationStatus = (typeof executionStatuses)[number];
export type ExecutionIssue = 'BUSY' | 'STALE_PLAN' | 'PROFILE_CHANGED' | 'NO_ACCESS' | 'TAB_CHANGED' | 'DISCONNECTED' | 'INVALID_REQUEST';
export const executionIssues: readonly ExecutionIssue[] = ['BUSY', 'STALE_PLAN', 'PROFILE_CHANGED', 'NO_ACCESS',
  'TAB_CHANGED', 'DISCONNECTED', 'INVALID_REQUEST'];
export interface OperationResult extends OperationRef {
  sessionId: string;
  status: OperationStatus;
  handler: (typeof handlerIds)[number] | null;
  startedAt: number;
  completedAt: number;
  durationMs: number;
  attempts: number;
  verificationMs: number;
  verification: 'verified' | 'rejected' | 'unavailable';
  validation: 'valid' | 'invalid' | 'unavailable';
  error: OperationStatus | null;
  undo: boolean;
}

export type SessionStatus = 'VALIDATING' | 'RUNNING' | 'CANCELLING' | 'CANCELLED' | 'COMPLETED' |
  'COMPLETED_WITH_ERRORS' | 'FAILED' | 'UNDOING' | 'UNDONE' | 'PARTIALLY_UNDONE';
export interface ExecutionRow extends OperationRef { label: string; semantic: SemanticField; required: boolean }
export interface DeferredField { id: string; label: string; reason: 'review' | 'unsupported' }
export interface ExecutionSession {
  scope: ExecutionScope;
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
  newFields: number;
  undoDurationMs: number | null;
}

export const statusText: Record<OperationStatus, string> = {
  FILLED: 'Filled and verified', ALREADY_CORRECT: 'Already correct',
  SKIPPED_EXISTING_VALUE: 'Existing value preserved. Review the field before replacing it.',
  SKIPPED_REVIEW_REQUIRED: 'This question needs explicit review on the website.',
  UNSUPPORTED: 'This control requires manual entry.',
  TARGET_NOT_FOUND: 'The field was removed or replaced. Rescan to find it.',
  AMBIGUOUS_TARGET: 'Multiple controls could match. Review the field on the website.',
  TARGET_NOT_INTERACTABLE: 'This field is hidden, disabled, read-only, or inactive.',
  OPTION_NOT_FOUND: 'The approved option is unavailable or ambiguous. Review it on the website.',
  VALIDATION_FAILED: 'The proposed value failed the field’s validation.',
  VERIFICATION_FAILED: 'The website rejected or changed the value. Review the field on the website.',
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
  PROFILE_CHANGED: 'The active profile changed. Review a new plan before filling.',
  NO_ACCESS: 'Chrome page access is unavailable. Open ApplyPilot from the toolbar and rescan.',
  TAB_CHANGED: 'The application tab changed or closed.',
  DISCONNECTED: 'The page stopped responding. Review any changes before filling again.',
  INVALID_REQUEST: 'The operation could not be validated. Rescan the application.',
};
