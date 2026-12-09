import { effectiveStatus } from './status';
import type { ApplicationRecord, HistoryRange, TrackingStatus } from '../../models/application';

export interface DateRange { start?: number; end?: number }
export function dateRange(range: HistoryRange, from = '', to = '', now = new Date()): DateRange {
  if (range === 'All time') return {};
  if (range === 'Custom') {
    const start = from ? Date.parse(from + 'T00:00:00') : NaN;
    const end = to ? new Date(to + 'T00:00:00') : undefined;
    if (end) end.setDate(end.getDate() + 1);
    return { start: Number.isFinite(start) ? start : undefined, end: end && Number.isFinite(+end) ? +end : undefined };
  }
  const days = { Today: 1, 'Last 7 days': 7, 'Last 30 days': 30, 'Last 90 days': 90 }[range];
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
  return { start: +start, end: +new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1) };
}
export function inRange(at: number | undefined, range: DateRange) {
  return at !== undefined && at >= (range.start ?? -Infinity) && at < (range.end ?? Infinity);
}

export const sortOptions = ['Last activity', 'Last submitted', 'Last discovered', 'Company', 'Job title', 'Next follow-up'] as const;
export interface HistoryFilter {
  query: string;
  status: string;
  profile: string;
  ats: string;
  company: string;
  resume: string;
  followUp: string;
  sort: typeof sortOptions[number];
}
export const defaultHistoryFilter: HistoryFilter = { query: '', status: '', profile: '', ats: '', company: '', resume: '',
  followUp: '', sort: 'Last activity' };

export function filterApplications(records: ApplicationRecord[], filter: HistoryFilter, range: DateRange, now = Date.now()) {
  const query = filter.query.trim().toLocaleLowerCase();
  const results = records.filter((item) => inRange(item.submittedAt ?? item.discoveredAt, range) &&
    (!filter.status || item.status === filter.status) && (!filter.profile || item.profileId === filter.profile) &&
    (!filter.ats || item.identity.platform === filter.ats) && (!filter.company || item.company === filter.company) &&
    (!filter.resume || (item.attachedResume ?? item.selectedResume)?.id === filter.resume) &&
    (!filter.followUp || (filter.followUp === 'None' ? !item.followUp :
      item.followUp && (filter.followUp === 'Overdue' ? item.followUp.at <= now : item.followUp.at > now))) &&
    (!query || [item.company, item.title, item.location, item.notes, item.identity.jobId, ...item.tags]
      .some((value) => value?.toLocaleLowerCase().includes(query))));
  const compare = (a: ApplicationRecord, b: ApplicationRecord) => {
    switch (filter.sort) {
      case 'Last submitted': return (b.submittedAt ?? 0) - (a.submittedAt ?? 0);
      case 'Last discovered': return b.discoveredAt - a.discoveredAt;
      case 'Company': return (a.company ?? '').localeCompare(b.company ?? '');
      case 'Job title': return (a.title ?? '').localeCompare(b.title ?? '');
      case 'Next follow-up': return (a.followUp?.at ?? Infinity) - (b.followUp?.at ?? Infinity);
      default: return b.updatedAt - a.updatedAt;
    }
  };
  return results.sort((a, b) => compare(a, b) || a.id.localeCompare(b.id));
}

export function applicationAnalytics(records: ApplicationRecord[], range: DateRange) {
  const cohort = records.filter((record) => inRange(record.submittedAt ?? record.discoveredAt, range));
  const submitted = cohort.filter(({ submittedAt }) => inRange(submittedAt, range));
  const countStatus = (...statuses: TrackingStatus[]) => cohort.filter((record) => statuses.includes(effectiveStatus(record))).length;
  const reached = (statuses: TrackingStatus[]) => submitted.filter((record) => {
    const current = effectiveStatus(record);
    const recognized = record.submittedAt !== undefined &&
      record.statusHistory.some(({ to, at }) => at >= record.submittedAt! && statuses.includes(to));
    return statuses.includes(current) || recognized;
  }).length;
  const interviews = reached(['INTERVIEWING']);
  const offers = reached(['OFFER_RECEIVED', 'ACCEPTED']);
  const rejections = reached(['REJECTED']);
  const percentage = (count: number) => submitted.length ? count / submitted.length : 0;
  const group = (items: ApplicationRecord[], key: (record: ApplicationRecord) => string) => {
    const counts = new Map<string, number>();
    for (const item of items) { const label = key(item); counts.set(label, (counts.get(label) ?? 0) + 1); }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const localKey = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  const activity = (period: 'day' | 'week' | 'month') => group(submitted, ({ submittedAt }) => {
    const date = new Date(submittedAt!);
    if (period === 'week') date.setDate(date.getDate() - (date.getDay() + 6) % 7);
    const key = localKey(date);
    return period === 'month' ? key.slice(0, 7) : key;
  }).sort(([a], [b]) => a.localeCompare(b));
  const executions = cohort.flatMap(({ executions }) => executions).filter(({ at }) => inRange(at, range));
  return { total: cohort.length, saved: countStatus('SAVED'), inProgress: countStatus('IN_PROGRESS', 'READY_TO_SUBMIT', 'SUBMISSION_UNCONFIRMED'),
    submitted: submitted.length, awaiting: countStatus('APPLIED'), interviews, offers, rejected: countStatus('REJECTED'),
    withdrawn: countStatus('WITHDRAWN'), accepted: countStatus('ACCEPTED'),
    interviewRate: percentage(interviews), offerRate: percentage(offers), rejectionRate: percentage(rejections),
    savedReuses: executions.reduce((total, execution) => total + execution.saved.length, 0),
    autofillSuccess: executions.filter(({ outcome }) => outcome === 'AUTOFILL_COMPLETED').length,
    autofillTotal: executions.length,
    daily: activity('day'), weekly: activity('week'), monthly: activity('month'),
    byAts: group(cohort, (item) => item.identity.platform), byCompany: group(cohort, (item) => item.company ?? 'Unknown'),
    byProfile: group(cohort, (item) => item.profileId),
    byResume: group(cohort, (item) => (item.attachedResume ?? item.selectedResume)?.filename ?? 'No resume recorded'),
    byStatus: group(cohort, effectiveStatus),
  };
}
