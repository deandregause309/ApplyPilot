import type { ApplicationEvent, ApplicationRecord, EventSource, TrackedJob, TrackingStatus } from '../../models/application';

const outcomes = new Set<TrackingStatus>(['APPLIED', 'INTERVIEWING', 'OFFER_RECEIVED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'ARCHIVED']);
const submittedStatuses = new Set<TrackingStatus>(['APPLIED', 'INTERVIEWING', 'OFFER_RECEIVED', 'ACCEPTED', 'REJECTED']);
export const isSubmitted = (record: ApplicationRecord) => record.submittedAt !== undefined;
export const effectiveStatus = (record: ApplicationRecord) => record.status === 'ARCHIVED' ? record.archivedFrom ?? 'DISCOVERED' : record.status;

export function createApplication(job: TrackedJob, profileId: string, at = Date.now()): ApplicationRecord {
  return { ...job, id: crypto.randomUUID(), profileId, status: 'DISCOVERED', discoveredAt: at, updatedAt: at,
    events: [], statusHistory: [], executions: [], answers: [], interviews: [], notes: '', tags: [] };
}

export function createDiscoveredApplication(job: TrackedJob, profileId: string, snapshots: boolean, at: number) {
  const { snapshot, ...metadata } = job;
  return createApplication(snapshots && snapshot ? { ...metadata, snapshot } : metadata, profileId, at);
}

export function addEvent(record: ApplicationRecord, event: ApplicationEvent, retain: boolean) {
  if (retain && !record.events.some(({ id }) => id === event.id)) record.events = [...record.events, event].slice(-500);
}

export function transition(record: ApplicationRecord, to: TrackingStatus, source: EventSource, at: number,
  retain: boolean, submittedAt?: number) {
  const from = record.status;
  if (source !== 'user' && (outcomes.has(from) || record.submittedAt !== undefined)) return;
  if (source !== 'user' && from === 'SUBMISSION_UNCONFIRMED' && to !== 'APPLIED') return;
  if (source !== 'user' && from === 'READY_TO_SUBMIT' && to === 'IN_PROGRESS' && source !== 'autofill') return;
  if (from === to && submittedAt === undefined) return;
  if (to === 'IN_PROGRESS' || to === 'READY_TO_SUBMIT') record.preparedAt ??= at;
  if (to === 'ARCHIVED' && from !== 'ARCHIVED') record.archivedFrom = from;
  if (to !== 'ARCHIVED') record.archivedFrom = undefined;
  if (submittedStatuses.has(to) && (to !== 'REJECTED' || submittedAt !== undefined || record.submittedAt !== undefined)) {
    record.submittedAt = submittedAt ?? record.submittedAt ?? at;
    record.confirmation ??= source === 'website' ? 'automatic' : 'manual';
  } else if (source === 'user' && !['ARCHIVED', 'WITHDRAWN'].includes(to)) {
    delete record.submittedAt;
    delete record.confirmation;
  }
  record.status = to;
  record.updatedAt = at;
  if (from !== to) {
    record.statusHistory.push({ at, from, to, source });
    addEvent(record, { id: crypto.randomUUID(), at, type: to === 'APPLIED' ? 'SUBMISSION_CONFIRMED' :
      to === 'SUBMISSION_UNCONFIRMED' ? 'SUBMISSION_UNCONFIRMED' : 'STATUS_CHANGED', source, summary: to }, retain);
  }
}

export function classifyDuplicate(record: ApplicationRecord, job: TrackedJob, profileId: string) {
  if (record.profileId !== profileId || record.excludedIdentity === job.identity.key) return 'different';
  if (record.identity.key === job.identity.key) return isSubmitted(record) ? 'confirmed' : 'unfinished';
  if (record.identity.platform === job.identity.platform && record.identity.organization &&
    record.identity.organization === job.identity.organization && record.identity.jobId && job.identity.jobId &&
    record.identity.jobId !== job.identity.jobId) return 'different';
  const comparable = (value?: string) => value?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (record.company && job.company && record.title && job.title && comparable(record.company) === comparable(job.company) &&
    comparable(record.title) === comparable(job.title)) return 'possible';
  return 'different';
}
