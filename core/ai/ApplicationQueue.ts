import type { PreparedOperation } from '../execution/Preflight';
import type { GenerationPreferences } from '../../models/ai';
import type { ExecutionSession } from '../../models/execution';
import type { ApplicationResumes } from '../../lib/storage/application-resumes';

export interface ApplicationRegistration {
  requestId: string;
  tabId: number;
  windowId: number;
  pageId: string;
  documentId?: string;
  applicationId: string;
  applicationUrl: string;
  companyName?: string | null;
  jobTitle?: string | null;
  applicantProfileId: string;
  applicantProfileRevision: string;
  resumeSelection?: string;
  resumeRevision?: string;
  resumeExtractionPending?: boolean;
  manualJobRevision?: string | null;
  excludedQuestionIds?: string[];
  preferences?: GenerationPreferences;
  operations: PreparedOperation[];
  confirmAttachment?: boolean;
  captureDiagnostics?: boolean;
}

export const queuePrefix = 'application.job.';
export const applicationJobKey = (tabId: number) => queuePrefix + tabId + '.';

export type QueueStatus = 'REGISTERED' | 'PREPARING' | 'QUEUED' | 'GENERATING' | 'VALIDATING' | 'FILLING' |
  'VERIFYING' | 'COMPLETED' | 'PARTIALLY_COMPLETED' | 'NEEDS_INFORMATION' | 'PAUSED' | 'FAILED' | 'CANCELLED';

export interface ApplicationJob extends ApplicationRegistration {
  jobId: string;
  createdAt: number;
  updatedAt: number;
  status: QueueStatus;
  preparationAttempts: number;
  executionAttempts: number;
  profileExecutionId: string;
  execution?: ExecutionSession;
  profileFillFailed?: boolean;
  preparedScan?: boolean;
  availableAt?: number;
  issue?: string;
  attachmentApproved?: boolean;
  replacementTabId?: number;
}

export interface ApplicationQueueRow {
  jobId: string;
  tabId: number;
  replacementTabId?: number;
  windowId: number;
  pageId: string;
  applicationUrl: string;
  applicantProfileId: string;
  companyName?: string | null;
  jobTitle?: string | null;
  status: QueueStatus;
  completed: number;
  total: number;
  queuePosition?: number;
  issue?: string;
}

// An upload keeps its revision while extraction completes.
export function registeredResumeSelection(resumes: ApplicationResumes) {
  const { associations, attachment, fallback } = resumes;
  return JSON.stringify([associations?.tailored?.revision, associations?.library?.revision,
    associations?.master?.revision, attachment?.revision, fallback?.revision]);
}

export function sameRegisteredResume(selection: string, resumes: ApplicationResumes, allowAuthorizedAttachment = false) {
  const current = registeredResumeSelection(resumes);
  if (selection === current) return true;
  if (!allowAuthorizedAttachment) return false;
  const prior: unknown = JSON.parse(selection);
  const next: unknown = JSON.parse(current);
  return Array.isArray(prior) && Array.isArray(next) && prior.length === next.length &&
    prior.every((value, index) => index === 3 || value === next[index]);
}

export function pendingApplication(status: QueueStatus) {
  return ['REGISTERED', 'PREPARING', 'QUEUED', 'GENERATING', 'VALIDATING', 'FILLING', 'VERIFYING', 'PAUSED'].includes(status);
}

export function compareQuestionTurns(a: { lastTurnAt?: number; createdAt: string }, b: typeof a) {
  return (a.lastTurnAt ?? 0) - (b.lastTurnAt ?? 0) || a.createdAt.localeCompare(b.createdAt);
}
