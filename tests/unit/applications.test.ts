import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { applicationAnalytics, dateRange, defaultHistoryFilter, filterApplications } from '../../core/applications/analytics';
import { identifyJob, manualJob, normalizeApplicationUrl, trackedJob } from '../../core/applications/identity';
import { addEvent, classifyDuplicate, createApplication, createDiscoveredApplication, transition } from '../../core/applications/status';
import { defaultTrackingPreferences } from '../../models/application';
import { confirmationEvidence } from '../../core/applications/submission';
import { exportCsv, exportJson, parseApplicationImport } from '../../core/applications/transfer';
import { createFormScanner } from '../../core/scanner/FormScanner';

const posting = '01234567-89ab-cdef-0123-456789abcdef';
const greenhouse = 'https://job-boards.greenhouse.io/sample/jobs/12345';
const profile = 'fixture-profile';
const date = new Date(2025, 3, 14, 13).getTime();
const job = () => manualJob('Example', 'Engineer', greenhouse);
const record = () => createApplication(job(), profile, date);

describe('Application identity and history', () => {
  it('starts with passive tracking off and honors the snapshot preference on first save', () => {
    expect(defaultTrackingPreferences).toMatchObject({ discovery: false, confirmation: false });
    const posting = { ...job(), snapshot: { description: 'Example description' } };
    expect(createDiscoveredApplication(posting, profile, false, date).snapshot).toBeUndefined();
    expect(createDiscoveredApplication(posting, profile, true, date).snapshot).toEqual(posting.snapshot);
  });
  it('normalizes ATS aliases while isolating postings, regions, boards and profiles', () => {
    expect(identifyJob(greenhouse)).toMatchObject({ platform: 'greenhouse', organization: 'sample', jobId: '12345' });
    expect(identifyJob('https://boards.greenhouse.io/embed/job_app?token=12345&for=sample&gh_src=ref')?.key).toBe(identifyJob(greenhouse)?.key);
    expect(identifyJob(greenhouse.replace('sample', 'another'))?.key).not.toBe(identifyJob(greenhouse)?.key);
    expect(identifyJob('https://jobs.lever.co/company/' + posting + '/apply')).toMatchObject({ jobId: posting, organization: 'company' });
    expect(identifyJob('https://jobs.eu.lever.co/company/' + posting)?.key).not.toBe(identifyJob('https://jobs.lever.co/company/' + posting)?.key);
    expect(identifyJob('https://jobs.ashbyhq.com/Example%20Labs/' + posting + '/application')).toMatchObject({ platform: 'ashby', jobId: posting });
    const item = record();
    expect(classifyDuplicate(item, job(), 'other-profile')).toBe('different');
    expect(classifyDuplicate(item, job(), profile)).toBe('unfinished');
    transition(item, 'APPLIED', 'user', date + 1, true);
    expect(classifyDuplicate(item, job(), profile)).toBe('confirmed');
    expect(classifyDuplicate(item, manualJob('Example', 'Engineer', greenhouse.replace('12345', '654321')), profile)).toBe('different');
    expect(classifyDuplicate(item, manualJob('Example', 'Engineer', 'https://example.test/apply'), profile)).toBe('possible');
  });

  it('preserves generic routing and job parameters and removes known tracking or credentials', () => {
    expect(normalizeApplicationUrl('https://example.test/apply?utm_source=a&job=4&access_token=secret&code=position#/role/3'))
      .toBe('https://example.test/apply?code=position&job=4#/role/3');
    expect(normalizeApplicationUrl('javascript:alert(1)')).toBeUndefined();
    expect(normalizeApplicationUrl('https://a:b@example.test/apply')).toBeUndefined();
    expect(() => manualJob('', 'Engineer')).toThrow(/company/);
  });

  it('stores available snapshots only for detected applications', () => {
    const { document } = parseHTML(`<h1 data-job-title>Engineer</h1><p data-company-name>Example</p>
      <div data-job-description>Snapshot text</div><h2>Apply for this job</h2>
      <form><label>First name <input required></label><label>Email <input type="email" required></label>
      <button>Submit application</button></form>`);
    const generic = 'https://example.test/jobs/apply?id=4';
    Object.defineProperty(document, 'URL', { value: generic });
    const scan = createFormScanner().scan(document).result;
    expect(trackedJob(scan, generic, true)).toMatchObject({ title: 'Engineer', company: 'Example',
      applicationUrl: generic, snapshot: { description: 'Snapshot text' } });
    expect(trackedJob(scan, generic, false)?.snapshot).toBeUndefined();
    expect(trackedJob({ ...scan, application: { ...scan.application, status: 'none' } }, generic, true)).toBeUndefined();
  });

  it('keeps statuses monotonic for automated events and supports manual corrections and archive restoration', () => {
    const item = record();
    transition(item, 'IN_PROGRESS', 'autofill', date + 1, true);
    transition(item, 'READY_TO_SUBMIT', 'autofill', date + 2, true);
    expect(item.submittedAt).toBeUndefined();
    transition(item, 'SUBMISSION_UNCONFIRMED', 'website', date + 3, true);
    transition(item, 'APPLIED', 'website', date + 4, true);
    transition(item, 'IN_PROGRESS', 'autofill', date + 5, true);
    expect(item).toMatchObject({ status: 'APPLIED', confirmation: 'automatic', submittedAt: date + 4 });
    transition(item, 'ARCHIVED', 'user', date + 6, true);
    expect(item.archivedFrom).toBe('APPLIED');
    transition(item, item.archivedFrom!, 'user', date + 7, true);
    transition(item, 'DISCOVERED', 'user', date + 8, false);
    expect(item.submittedAt).toBeUndefined();
    expect(item.statusHistory.map(({ to }) => to)).toEqual(['IN_PROGRESS', 'READY_TO_SUBMIT', 'SUBMISSION_UNCONFIRMED', 'APPLIED', 'ARCHIVED', 'APPLIED', 'DISCOVERED']);
  });

  it('deduplicates timeline events and honors the event retention setting', () => {
    const item = record();
    const event = { id: 'test-scan', type: 'SCAN_COMPLETED', source: 'scanner', at: date } as const;
    addEvent(item, event, true);
    addEvent(item, event, true);
    addEvent(item, { ...event, id: 'disabled' }, false);
    expect(item.events).toEqual([event]);
  });
});

describe('Submission evidence', () => {
  const confirms = (html: string) => confirmationEvidence(parseHTML(html).document);
  it('recognizes explicit visible confirmation and ignores ambiguous messages', () => {
    expect(confirms('<h2>Your application has been submitted.</h2>')).toBe(true);
    expect(confirms('<p role="status">Thank you for applying!</p>')).toBe(true);
    expect(confirms('<h2>Thank you</h2>')).toBe(false);
    expect(confirms('<div hidden><h2>Thank you for applying!</h2></div>')).toBe(false);
    expect(confirms('<div data-job-description><h2>Thank you for applying!</h2></div>')).toBe(false);
  });
  it('rejects active forms, CAPTCHA and visible failure messages', () => {
    const success = '<h2>Application submitted</h2>';
    expect(confirms(success + '<form><input type="email" required></form>')).toBe(false);
    expect(confirms(success + '<p role="alert">Upload failed. Try again.</p>')).toBe(false);
    expect(confirms(success + '<iframe src="/captcha" title="security challenge"></iframe>')).toBe(false);
  });
});

describe('History analytics and transfer', () => {
  it('combines search, date, status and follow-up filters with stable sorting', () => {
    const first = record(), second = createApplication(job(), profile, date + 1), third = record();
    first.notes = 'Recruiter from Example';
    second.tags = ['Recruiter'];
    first.followUp = { id: 'reminder', at: date - 1, timeZone: 'UTC', message: '' };
    expect(filterApplications([first, second, third], { ...defaultHistoryFilter, profile, query: 'recruiter',
      status: 'DISCOVERED', followUp: 'Overdue', sort: 'Next follow-up' }, dateRange('Today', '', '', new Date(date)), date)).toEqual([first]);
    expect(filterApplications([first, second, third], { ...defaultHistoryFilter, query: 'recruiter', sort: 'Last discovered' }, {}))
      .toEqual([second, first]);
  });
  it('counts unique confirmed submissions and uses a consistent conversion cohort', () => {
    const interviewed = record(), applied = record(), discovered = record(), outside = record();
    for (const item of [interviewed, applied]) transition(item, 'APPLIED', 'user', date, true);
    transition(interviewed, 'INTERVIEWING', 'user', date + 1, true);
    transition(interviewed, 'OFFER_RECEIVED', 'user', date + 2, true);
    transition(interviewed, 'ACCEPTED', 'user', date + 3, true);
    transition(outside, 'APPLIED', 'user', date + 1000, true);
    discovered.executions.push({ id: 'a', at: date, outcome: 'AUTOFILL_COMPLETED', attempted: 1, verified: 1, manual: 0, saved: ['answer'] });
    const data = applicationAnalytics([interviewed, applied, discovered, outside], { start: date, end: date + 1000 });
    expect(data).toMatchObject({ total: 3, submitted: 2, awaiting: 1, interviews: 1, offers: 1, accepted: 1,
      savedReuses: 1, autofillTotal: 1, interviewRate: 0.5, offerRate: 0.5, rejectionRate: 0 });
    expect(data.daily[0]?.[1]).toBe(2);
    expect(applicationAnalytics([discovered], {}).interviewRate).toBe(0);
  });
  it('round trips versioned records and validates notes, nested records, URLs, versions and formula protection', () => {
    const item = record();
    item.company = ' =1+2';
    item.notes = '+sensitive';
    item.snapshot = { description: 'Private job description' };
    item.interviews.push({ id: 'interview', type: 'Technical', at: date, round: '2', timeZone: 'UTC',
      status: 'Scheduled', interviewer: 'Example', notes: 'private interview note' });
    item.followUp = { id: 'reminder', at: date, timeZone: 'UTC', message: 'private message' };
    item.selectedResume = { id: 'resume', at: date, filename: 'resume.pdf', revision: '1' };
    item.answers = [{ requestId: 'generation', generated: 2, approved: ['question'], unresolved: 1 }];
    const options = { notes: true, snapshots: true };
    expect(parseApplicationImport(exportJson([item], options))).toEqual([item]);
    const redacted = exportJson([item], { notes: false, snapshots: false });
    expect(redacted).not.toMatch(/private|sensitive/i);
    expect(exportCsv([item], options)).toContain('"\' =1+2"');
    expect(exportCsv([item], options)).toContain('"\'+sensitive"');
    expect(() => parseApplicationImport(redacted.replace('"version": 1', '"version": 0'))).toThrow(/version/);
    expect(() => parseApplicationImport(redacted.replace(greenhouse, 'javascript:alert(1)'))).toThrow(/invalid/);
    expect(() => parseApplicationImport(redacted.replace('"generated": 2', '"generated": -2'))).toThrow(/invalid/);
  });
});
