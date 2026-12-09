export const applicationStatuses = ['DISCOVERED', 'SAVED', 'IN_PROGRESS', 'READY_TO_SUBMIT',
  'SUBMISSION_UNCONFIRMED', 'APPLIED', 'INTERVIEWING', 'OFFER_RECEIVED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'ARCHIVED'] as const;
export type TrackingStatus = typeof applicationStatuses[number];
export const trackingPlatforms = ['greenhouse', 'lever', 'ashby', 'generic'] as const;
export type TrackingPlatform = typeof trackingPlatforms[number];
export const snapshotFields = ['description', 'responsibilities', 'requiredQualifications', 'preferredQualifications', 'companyDescription'] as const;
export type JobSnapshot = Partial<Record<typeof snapshotFields[number], string>>;
export interface JobIdentity {
  key: string;
  platform: TrackingPlatform;
  organization?: string;
  jobId?: string;
  canonicalUrl?: string;
}
export interface TrackedJob {
  identity: JobIdentity;
  company?: string;
  title?: string;
  location?: string;
  employmentType?: string;
  workplaceType?: string;
  jobUrl?: string;
  applicationUrl?: string;
  snapshot?: JobSnapshot;
}
export interface DocumentUsage {
  id: string;
  filename: string;
  revision: string;
  at: number;
  attachment?: 'FILE_SELECTED' | 'UPLOAD_PENDING' | 'UPLOAD_CONFIRMED';
}
export const interviewStatuses = ['Scheduled', 'Completed', 'Rescheduled', 'Cancelled'] as const;
export interface Interview {
  id: string;
  type: string;
  round: string;
  at: number;
  timeZone: string;
  status: typeof interviewStatuses[number];
  link?: string;
  interviewer: string;
  notes: string;
}
export interface FollowUp { id: string; at: number; timeZone: string; message: string; notifiedAt?: number }
export const eventTypes = ['APPLICATION_DISCOVERED', 'APPLICATION_VISITED', 'SCAN_COMPLETED', 'PROFILE_SELECTED', 'RESUME_SELECTED',
  'PREPARATION_STARTED', 'AI_GENERATION_STARTED', 'AI_ANSWERS_IMPORTED', 'AI_ANSWERS_APPROVED', 'SAVED_ANSWERS_RESOLVED',
  'AUTOFILL_STARTED', 'AUTOFILL_COMPLETED', 'AUTOFILL_PARTIAL', 'AUTOFILL_FAILED', 'AUTOFILL_UNDONE',
  'SUBMISSION_UNCONFIRMED', 'SUBMISSION_CONFIRMED', 'STATUS_CHANGED', 'INTERVIEW_UPDATED', 'NOTE_UPDATED',
  'FOLLOW_UP_UPDATED', 'IDENTITY_EXCLUDED'] as const;
export type EventType = typeof eventTypes[number];
export type EventSource = 'scanner' | 'autofill' | 'ai' | 'website' | 'user' | 'import';
export interface ApplicationEvent {
  id: string;
  type: EventType;
  source: EventSource;
  at: number;
  summary?: string;
}
export interface StatusChange { at: number; from?: TrackingStatus; to: TrackingStatus; source: EventSource }
export interface ExecutionSummary {
  id: string;
  at: number;
  outcome: 'AUTOFILL_COMPLETED' | 'AUTOFILL_PARTIAL' | 'AUTOFILL_FAILED';
  verified: number;
  attempted: number;
  saved: string[];
  manual: number;
  undone?: boolean;
}
export interface AnswerSummary { requestId: string; generated: number; approved: string[]; unresolved: number }
export interface ApplicationRecord extends TrackedJob {
  id: string;
  profileId: string;
  status: TrackingStatus;
  archivedFrom?: TrackingStatus;
  discoveredAt: number;
  visitedAt?: number;
  recentVisits?: string[];
  preparedAt?: number;
  submittedAt?: number;
  confirmation?: 'automatic' | 'manual';
  updatedAt: number;
  statusHistory: StatusChange[];
  events: ApplicationEvent[];
  executions: ExecutionSummary[];
  answers: AnswerSummary[];
  selectedResume?: DocumentUsage;
  attachedResume?: DocumentUsage;
  coverLetter?: DocumentUsage;
  interviews: Interview[];
  followUp?: FollowUp;
  notes: string;
  tags: string[];
  excludedIdentity?: string;
}
export const historyRanges = ['Today', 'Last 7 days', 'Last 30 days', 'Last 90 days', 'All time', 'Custom'] as const;
export type HistoryRange = typeof historyRanges[number];
export const defaultTrackingPreferences = {
  discovery: false, duplicates: true, confirmation: false, reminders: true, snapshots: true, events: true,
  range: 'All time' as Exclude<HistoryRange, 'Custom'>, retentionDays: 0,
};
export type TrackingPreferences = typeof defaultTrackingPreferences;
export const statusLabels: Record<TrackingStatus, string> = {
  DISCOVERED: 'Discovered', SAVED: 'Saved', IN_PROGRESS: 'In progress', READY_TO_SUBMIT: 'Ready to submit',
  SUBMISSION_UNCONFIRMED: 'Submission unconfirmed', APPLIED: 'Applied', INTERVIEWING: 'Interviewing',
  OFFER_RECEIVED: 'Offer received', ACCEPTED: 'Accepted', REJECTED: 'Rejected', WITHDRAWN: 'Withdrawn', ARCHIVED: 'Archived',
};
