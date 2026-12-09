import { applicationStatuses, eventTypes, interviewStatuses, snapshotFields, trackingPlatforms, type ApplicationRecord } from '../../models/application';
import { identifyJob, normalizeApplicationUrl } from './identity';

export interface ExportOptions { notes: boolean; snapshots: boolean }
export const maxImportBytes = 25_000_000;
const version = 1;
const date = (at?: number) => at === undefined ? '' : new Date(at).toISOString();
function cell(value: string) {
  // Quote every cell and neutralize formula prefixes, including leading whitespace.
  return '"' + (/^\s*[=+\-@]|^[\t\r\n]/u.test(value) ? "'" + value : value).replaceAll('"', '""') + '"';
}
export function exportCsv(records: ApplicationRecord[], options: ExportOptions) {
  const headers = ['Company', 'Job title', 'Location', 'ATS', 'Posting URL', 'Application URL', 'Status', 'Profile ID',
    'Submitted', 'Resume filename', 'Interviews', 'Follow-up', 'Tags', ...(options.notes ? ['Notes'] : []),
    ...(options.snapshots ? ['Job description'] : [])];
  return '\uFEFF' + [headers, ...records.map((item) => [
    item.company ?? '', item.title ?? '', item.location ?? '', item.identity.platform, item.jobUrl ?? '', item.applicationUrl ?? '',
    item.status, item.profileId, date(item.submittedAt), (item.attachedResume ?? item.selectedResume)?.filename ?? '',
    item.interviews.map((interview) => [interview.type, interview.round, date(interview.at), interview.status].filter(Boolean).join(' / ')).join('; '),
    date(item.followUp?.at), item.tags.join(', '), ...(options.notes ? [item.notes] : []),
    ...(options.snapshots ? [item.snapshot?.description ?? ''] : []),
  ])].map((row) => row.map(cell).join(',')).join('\r\n');
}
export function exportJson(records: ApplicationRecord[], options: ExportOptions) {
  return JSON.stringify({ version, applications: records.map((item) => ({ ...item, recentVisits: undefined, notes: options.notes ? item.notes : '',
    snapshot: options.snapshots ? item.snapshot : undefined,
    followUp: item.followUp && { ...item.followUp, message: options.notes ? item.followUp.message : '' },
    interviews: item.interviews.map((interview) => ({ ...interview, notes: options.notes ? interview.notes : '',
      link: options.notes ? interview.link : undefined, interviewer: options.notes ? interview.interviewer : '' })),
  })) }, null, 2);
}

type Validate = (value: unknown) => boolean;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const shape = (required: Record<string, Validate>, optional: Record<string, Validate> = {}): Validate => (value) =>
  object(value) && Object.entries(required).every(([key, test]) => Object.hasOwn(value, key) && test(value[key])) &&
  Object.keys(value).every((key) => Object.hasOwn(required, key) || Object.hasOwn(optional, key) && optional[key]!(value[key]));
const array = (test: Validate, limit: number): Validate => (value) => Array.isArray(value) && value.length <= limit && value.every(test);
const string = (max: number): Validate => (value) => typeof value === 'string' && value.length <= max;
const id: Validate = (value) => typeof value === 'string' && /^[\w.:-]{1,180}$/.test(value);
const time: Validate = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const count: Validate = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 10000;
const oneOf = (choices: readonly string[]): Validate => (value) => typeof value === 'string' && choices.includes(value);
const url: Validate = (value) => typeof value === 'string' && normalizeApplicationUrl(value) === value;
const status = oneOf(applicationStatuses), source = oneOf(['scanner', 'autofill', 'ai', 'website', 'user', 'import']);
const jobText = string(600);
const usage = shape({ id, filename: string(500), revision: string(180), at: time },
  { attachment: oneOf(['FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED']) });
const interview = shape({ id, type: string(120), round: string(120), at: time, timeZone: string(100),
  status: oneOf(interviewStatuses), interviewer: string(240), notes: string(6000) }, { link: url });
const record = shape({
  id, profileId: id, identity: shape({ key: string(2300), platform: oneOf(trackingPlatforms) },
    { organization: string(100), jobId: id, canonicalUrl: url }),
  status, discoveredAt: time, updatedAt: time, notes: string(12000), tags: array(string(60), 32),
  statusHistory: array(shape({ at: time, to: status, source }, { from: status }), 5000),
  events: array(shape({ id, at: time, source, type: oneOf(eventTypes) }, { summary: string(300) }), 500),
  executions: array(shape({ id, at: time, outcome: oneOf(['AUTOFILL_COMPLETED', 'AUTOFILL_PARTIAL', 'AUTOFILL_FAILED']),
    verified: count, attempted: count, saved: array(id, 400), manual: count }, { undone: (value) => typeof value === 'boolean' }), 1000),
  answers: array(shape({ requestId: id, generated: count, approved: array(id, 400), unresolved: count }), 500),
  interviews: array(interview, 50),
}, {
  archivedFrom: status, visitedAt: time, preparedAt: time, submittedAt: time, confirmation: oneOf(['automatic', 'manual']),
  company: jobText, title: jobText, location: jobText, workplaceType: jobText, employmentType: jobText,
  jobUrl: url, applicationUrl: url, snapshot: shape({}, Object.fromEntries(snapshotFields.map((key) => [key, string(12000)]))),
  selectedResume: usage, attachedResume: usage, coverLetter: usage, excludedIdentity: string(2300),
  followUp: shape({ id, at: time, timeZone: string(100), message: string(250) }, { notifiedAt: time }),
});
export function parseApplicationImport(input: string): ApplicationRecord[] {
  if (input.length > maxImportBytes) throw new Error('This import exceeds the application history size limit.');
  let data: unknown;
  try { data = JSON.parse(input); } catch { throw new Error('Select a valid JSON application export.'); }
  if (!object(data) || data.version !== version) throw new Error('This application history version is unsupported.');
  if (!array(record, 10_000)(data.applications)) throw new Error('The export contains invalid application records.');
  const records = data.applications as ApplicationRecord[];
  for (const item of records) {
    const identity = identifyJob(item.identity.canonicalUrl);
    const expected = item.excludedIdentity ?? item.identity.key;
    if ((identity && (identity.key !== expected || identity.platform !== item.identity.platform)) ||
      (item.identity.canonicalUrl && !identity) || (item.excludedIdentity && item.identity.key !== `excluded:${item.id}`) ||
      (!identity && (item.identity.platform !== 'generic' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(expected))) ||
      (item.submittedAt === undefined) !== (item.confirmation === undefined) ||
      new Set(item.events.map(({ id }) => id)).size !== item.events.length ||
      new Set(item.executions.map(({ id }) => id)).size !== item.executions.length ||
      new Set(item.answers.map(({ requestId }) => requestId)).size !== item.answers.length ||
      new Set(item.interviews.map(({ id }) => id)).size !== item.interviews.length) throw new Error('The export contains inconsistent application records.');
  }
  return records;
}
