import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { adapterFor, resolveAdapter } from '../../core/ats/AdapterRegistry';
import { adapterDiagnostics } from '../../core/ats/Diagnostics';
import { leverRoute, leverUrl } from '../../core/ats/LeverDetection';
import { assessReadiness } from '../../core/ats/Readiness';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { classifyField, fieldIdentity } from '../../core/classification/FieldClassifier';
import { mapProfileField } from '../../core/classification/ProfileFieldMapper';
import { createFormScanner } from '../../core/scanner/FormScanner';
import { decodeAdapterPreferences } from '../../lib/storage/adapters';
import { defaultAdapterPreferences } from '../../models/ats';
import { defaultAnalysisSettings } from '../../models/classification';
import { emptyEmployment, emptyProfile, emptySavedAnswer } from '../../models/profile';

const posting = '01234567-89ab-cdef-0123-456789abcdef';
const origin = 'https://jobs.lever.co';
const detail = '/fixture/' + posting;
const path = detail + '/apply';
const fixture = readFileSync(new URL('../fixtures/scanner/lever-application.html', import.meta.url), 'utf8');

function page(url = origin + path, html = fixture) {
  const { document } = parseHTML(html);
  Object.defineProperty(document, 'URL', { value: url });
  return document;
}

const profile = () => ({ ...emptyProfile(), id: 'synthetic', name: 'Fixture', createdAt: '2026-12-07', updatedAt: '2026-12-07' });
const settings = defaultAnalysisSettings;

describe('Lever adapter', () => {
  it('recognizes exact regional routes and falls back on unsupported paths', () => {
    const scanner = createFormScanner();
    expect(adapterFor('lever').handlers?.map(({ id }) => id)).toEqual(['lever-location']);
    expect(adapterFor('greenhouse').handlers?.some(({ id }) => id === 'lever-location')).toBe(false);
    expect(adapterFor('generic').handlers).toBeUndefined();
    expect(leverRoute(new URL(origin + path))).toEqual({ board: 'fixture', posting, apply: true });
    expect(leverUrl('https://jobs.lever.co.evil.test' + path)).toBeNull();
    expect(leverUrl('https://careers.lever.co' + path)).toBeNull();
    expect(leverUrl('https://user@jobs.lever.co' + path)).toBeNull();
    expect(scanner.scan(page('https://jobs.eu.lever.co' + path)).result.adapter?.layout).toBe('regional-application');
    expect(scanner.scan(page(origin + '/fixture', '<h1>Jobs</h1>')).result.adapter?.layout).toBe('listing');
    expect(scanner.scan(page(origin + detail, '<h1>Fixture opening</h1>')).result.adapter?.layout).toBe('job-detail');
    expect(scanner.scan(page(origin + path, '<label>First name<input></label>')).result).toMatchObject({
      adapter: { id: 'generic', layout: 'unrecognized' }, counts: { total: 1 },
    });
    expect(scanner.scan(page(origin + path, '<label>First name<input></label>'),
      { ...defaultAdapterPreferences, fallback: false }).result.counts.total).toBe(0);
    expect(scanner.scan(page('https://example.test', '<p>Apply using Lever</p><form action="https://jobs.lever.co.evil.test' +
      path + '"><input name="name"><input type="email"></form>')).result.platform.id).toBe('generic');
  });

  it('scopes customized and embedded forms and preserves settings stored before Lever', () => {
    const action = ' action="' + origin + path + '?token=PRIVATE"';
    const custom = page('https://example.test/apply', fixture.replace('<form id="application-form">', '<form id="application-form"' + action + '>'));
    const scanner = createFormScanner();
    const scan = scanner.scan(custom).result;
    expect(scan.adapter).toMatchObject({ id: 'lever', layout: 'custom-application' });
    expect(scan.fields.some(({ htmlId }) => htmlId === 'outside')).toBe(false);
    expect(scan.application.url).toBe('https://example.test/apply');
    expect(scan.mappingScope).not.toContain('PRIVATE');
    const doc = page('https://example.test', '<iframe src="' + origin + path + '"></iframe>');
    const parent = { root: doc, frameId: 'main', shadowPath: [], boundary: null };
    const frame = doc.querySelector('iframe')!;
    const frames = [{ frame, parent, id: 'test-frame', accessible: false }];
    const result = resolveAdapter({ document: doc, roots: [parent], frames });
    expect(result.status).toMatchObject({ layout: 'embedded-application', warnings: [expect.stringContaining('Chrome cannot read')] });
    expect(result.forms?.size).toBe(0);
    expect(decodeAdapterPreferences({ enabled: true, greenhouse: false, fallback: false, diagnostics: true }))
      .toEqual({ enabled: true, greenhouse: false, fallback: false, diagnostics: true, lever: true });
    expect(scanner.scan(page(), { ...defaultAdapterPreferences, lever: false }).result.adapter?.id).toBe('generic');
    expect(scanner.scan(page(), { ...defaultAdapterPreferences, greenhouse: false }).result.adapter?.id).toBe('lever');
  });

  it('uses posting metadata, keeps the board separate from company, and sanitizes reports', () => {
    const scanner = createFormScanner();
    const scan = scanner.scan(page(origin + path + '?token=PRIVATE')).result;
    expect(scan.job).toMatchObject({
      postingId: { value: posting, source: 'url' }, board: { value: 'fixture' },
      title: { value: 'Fixture Lever Engineer', source: 'structured-data' },
      company: { value: 'Fixture Lever Careers', confidence: 'high' },
      location: { value: 'London, United Kingdom' }, department: { value: 'Engineering' }, team: { value: 'Platform' },
      employmentType: { value: 'FULL_TIME' }, workplaceType: { value: 'Remote' },
      canonicalUrl: { value: origin + detail, source: 'canonical' }, applicationUrl: { value: origin + path },
    });
    const unidentified = scanner.scan(page(origin + detail, '<h1>Independent title</h1>')).result;
    expect(unidentified.application).toMatchObject({ title: 'Independent title', company: null });
    expect(scan.fields.find(({ htmlId }) => htmlId === 'resume')).toMatchObject({
      required: true, constraints: { accept: '.pdf,.docx' },
      adapter: { document: { category: 'resume', maxBytes: 100000000 } },
    });
    expect(assessReadiness(scan, null, new Set()).issues.some(({ reason }) => reason.includes('Required attachment'))).toBe(true);
    const diagnostics = adapterDiagnostics(scan, null, 1, 9);
    expect(diagnostics).toMatchObject({ adapter: 'lever', classifiedFields: 9 });
    expect(JSON.stringify(diagnostics)).not.toMatch(/PRIVATE|Fixture Lever|https:|London|01234567/);
  });

  it('reuses an approved mapping only within its identified posting and question', () => {
    const scanner = createFormScanner();
    const scan = scanner.scan(page()).result;
    const field = scan.fields.find(({ htmlId }) => htmlId === 'org')!;
    const identity = fieldIdentity(field, origin, 'lever', scan.mappingScope);
    const mapping = { ...identity, origin, id: crypto.randomUUID(), semantic: 'CURRENT_TITLE' as const,
      createdAt: '2026-12-07', updatedAt: '2026-12-07', lastUsedAt: null, confirmations: 1 };
    const plan = (current: typeof scan) => buildAutofillPlan({
      scan: current, profile: null, tabId: 1, documentId: 'doc', settings, mappings: [mapping],
    });
    expect(plan(scan).entries.find(({ fieldId }) => fieldId === field.id)?.classification.strategy).toBe('approved');
    const newEmployer = scanner.scan(page(origin + path.replace('/fixture/', '/other-employer/'))).result;
    expect(plan(newEmployer).entries.some(({ classification }) => classification.strategy === 'approved')).toBe(false);
    expect(plan({ ...scan, mappingScope: undefined }).entries.find(({ fieldId }) => fieldId === field.id)?.classification.origin).toBeNull();
  });

  it('resolves legal full names and a single current employment record conservatively', () => {
    const scan = createFormScanner().scan(page()).result;
    const fullName = scan.fields.find(({ htmlId }) => htmlId === 'full-name')!;
    const company = scan.fields.find(({ htmlId }) => htmlId === 'org')!;
    const applicant = profile();
    Object.assign(applicant.personal, { legalFirstName: 'João', middleName: 'Álvaro', legalLastName: '王', preferredName: 'Jo' });
    expect(mapProfileField(applicant, 'FULL_NAME', fullName, null).value).toBe('João Álvaro 王');
    applicant.personal.fullName = '王 João Álvaro';
    expect(mapProfileField(applicant, 'FULL_NAME', fullName, null).value).toBe('王 João Álvaro');
    applicant.workExperience = [{ ...emptyEmployment('old'), company: 'Past company', endDate: '2026-12-01' }];
    expect(mapProfileField(applicant, 'CURRENT_COMPANY', company, null).value).toBeNull();
    applicant.workExperience.push({ ...emptyEmployment('current'), company: 'Current Co', currentlyEmployed: true });
    expect(mapProfileField(applicant, 'CURRENT_COMPANY', company, null).value).toBe('Current Co');
    applicant.workExperience.push({ ...emptyEmployment('current2'), company: 'Another Co', currentlyEmployed: true });
    expect(mapProfileField(applicant, 'CURRENT_COMPANY', company, null).value).toBeNull();
    applicant.professional.currentCompany = 'Explicit Co';
    expect(mapProfileField(applicant, 'CURRENT_COMPANY', company, null).value).toBe('Explicit Co');
    expect(classifyField({ ...company, label: 'Previous employer', accessibleName: 'Previous employer' },
      { origin, platform: 'lever', settings, mappings: [] }).semantic).toBe('EMPLOYMENT_COMPANY');
  });

  it('plans only explicit, compatible answers for links, location, custom questions and long text', () => {
    const scan = createFormScanner().scan(page()).result;
    const applicant = profile();
    Object.assign(applicant.personal, { phone: '+44 7123 456789', city: 'Oakland', stateOrProvince: 'California', country: 'United States' });
    Object.assign(applicant.professional, { linkedInUrl: 'https://www.linkedin.com/in/fixture?key=a&b=2', yearsOfExperience: 12,
      blogUrl: 'https://example.test/blog', otherProfessionalUrl: 'https://example.test/other', summary: 'A summary is unrelated.' });
    applicant.eligibility = { ...applicant.eligibility, authorizedToWork: 'yes', employmentCountry: 'United States' };
    applicant.savedAnswers = [
      { ...emptySavedAnswer(), question: 'Additional information', answer: 'First line\nSí, δεύτερη γραμμή' },
      { ...emptySavedAnswer(), question: 'Cover letter', answer: 'Dear search committee,\nThank you.' },
      { ...emptySavedAnswer(), question: 'Which project type do you prefer?', answer: 'Infrastructure' },
      { ...emptySavedAnswer(), question: 'Which languages have you used professionally?', answer: 'Rust\nTypeScript' },
    ];
    const inputs = { scan, profile: applicant, tabId: 1, documentId: 'doc', settings, mappings: [] };
    const plan = buildAutofillPlan(inputs);
    const row = (id: string) => plan.entries.find(({ fieldId }) => fieldId === scan.fields.find(({ htmlId }) => htmlId === id)?.id);
    expect(row('linkedin')).toMatchObject({ semantic: 'LINKEDIN_URL', formatted: applicant.professional.linkedInUrl });
    expect(row('github')).toMatchObject({ semantic: 'GITHUB_URL', raw: null });
    expect(row('gitlab')).toMatchObject({ semantic: 'GITLAB_URL', raw: null });
    expect(row('other-link')).toMatchObject({ semantic: 'OTHER_PROFESSIONAL_URL', formatted: applicant.professional.otherProfessionalUrl });
    expect(row('blog')).toMatchObject({ semantic: 'PROFESSIONAL_BLOG_URL', formatted: applicant.professional.blogUrl });
    expect(row('phone')?.formatted?.replace(/ /g, '')).toBe('+447123456789');
    expect(row('location')).toMatchObject({ semantic: 'CURRENT_LOCATION', formatted: 'Oakland, California, United States', status: 'NEEDS_REVIEW' });
    expect(row('migration')).toMatchObject({ semantic: 'RELEVANT_EXPERIENCE', raw: null });
    expect(row('project')).toMatchObject({ status: 'NEEDS_REVIEW', formatted: 'Infrastructure' });
    expect(buildAutofillPlan({ ...inputs, overrides: { [row('project')!.fieldId]: { review: 'approved' } } })
      .entries.find(({ fieldId }) => fieldId === row('project')!.fieldId)?.status).toBe('READY');
    expect(plan.entries.find(({ original }) => original.label.includes('which languages'))?.optionIds).toHaveLength(2);
    expect(row('comments')).toMatchObject({ semantic: 'ADDITIONAL_INFORMATION', formatted: 'First line\nSí, δεύτερη γραμμή' });
    expect(row('cover-text')).toMatchObject({ semantic: 'COVER_LETTER_TEXT', source: 'unresolved' });
    expect(row('cover-file')).toMatchObject({ semantic: 'COVER_LETTER_UPLOAD', status: 'UNSUPPORTED_FIELD' });
    expect(row('privacy')).toMatchObject({ status: 'NEEDS_REVIEW', operation: 'SKIP' });
    expect(row('gender')).toMatchObject({ status: 'NEEDS_REVIEW', operation: 'SKIP' });
    expect(plan.entries.find(({ semantic }) => semantic === 'WORK_AUTHORIZATION')).toMatchObject({ raw: null });
    const oversized = buildAutofillPlan({ ...inputs, overrides: { [row('cover-text')!.fieldId]: { answer: 'A'.repeat(61), review: 'approved' } } });
    expect(oversized.entries.find(({ fieldId }) => fieldId === row('cover-text')?.fieldId)?.status).toBe('INVALID_ANSWER');
  });
});
