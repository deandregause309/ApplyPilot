import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { adapterFor, resolveAdapter } from '../../core/ats/AdapterRegistry';
import { adapterDiagnostics } from '../../core/ats/Diagnostics';
import { greenhouseIdentifiers, greenhouseUrl } from '../../core/ats/GreenhouseDetection';
import { matchCallingCode, matchLocation } from '../../core/ats/GreenhouseOptions';
import { assessReadiness } from '../../core/ats/Readiness';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { classifyField } from '../../core/classification/FieldClassifier';
import { approvedOperation, orderOperations } from '../../core/execution/Preflight';
import { createFormScanner } from '../../core/scanner/FormScanner';
import { decodeAdapterPreferences } from '../../lib/storage/adapters';
import { defaultAdapterPreferences } from '../../models/ats';
import { defaultAnalysisSettings } from '../../models/classification';
import type { ExecutionSession } from '../../models/execution';
import type { FieldOption } from '../../models/field';
import { emptyEducation, emptyProfile, type ApplicantProfile } from '../../models/profile';

const origin = 'https://job-boards.greenhouse.io';
const jobUrl = origin + '/fixture/jobs/601';
const modern = readFileSync(new URL('../fixtures/scanner/greenhouse-modern.html', import.meta.url), 'utf8');
function page(html: string, url = jobUrl) {
  const { document } = parseHTML(html);
  Object.defineProperty(document, 'URL', { value: url });
  return document;
}
const fieldOptions = (...labels: string[]): FieldOption[] => labels.map((label, index) => ({
  id: String(index), label, value: null, disabled: false, locator: null, selected: null,
}));
const settings = { ...defaultAnalysisSettings, automatic: false };

describe('ATS adapter resolution', () => {
  it('keeps generic scanning available when specialized detection fails', () => {
    const detector = vi.spyOn(adapterFor('greenhouse'), 'detect').mockImplementation(() => { throw new Error('Unavailable'); });
    try {
      const scanner = createFormScanner();
      const html = '<h1>Job application</h1><form><label>Email <input type="email"></label><label>Name <input></label><button>Submit application</button></form>';
      const generic = scanner.scan(page(html)).result;
      expect(generic.fields).toHaveLength(2);
      expect(generic.adapter).toMatchObject({ id: 'generic', warnings: [expect.stringContaining('universal scanner')] });
      expect(scanner.scan(page(html), { ...defaultAdapterPreferences, fallback: false }).result.fields).toHaveLength(0);
    } finally { detector.mockRestore(); }
  });
  it('distinguishes recognized URL patterns and rejects lookalike hosts and text', () => {
    expect(greenhouseIdentifiers(new URL('https://job-boards.eu.greenhouse.io/company/jobs/0014?gh_jid=3'))).toEqual({ board: 'company', job: '0014' });
    expect(greenhouseIdentifiers(new URL('https://boards.greenhouse.io/embed/job_app?for=company&token=123'))).toEqual({ board: 'company', job: '123' });
    expect(greenhouseUrl('https://job-boards.greenhouse.io.evil.test/fixture/jobs/601')).toBeNull();
    expect(greenhouseUrl('https://unknown.greenhouse.io/fixture/jobs/601')).toBeNull();
    const scan = createFormScanner().scan(page('<h1>Greenhouse applications</h1><div id="grnhse_app">Text</div>', 'https://example.test/careers')).result;
    expect(scan.platform.id).toBe('generic');
    expect(adapterFor(undefined).id).toBe('generic');
  });

  it('identifies listings, details, inaccessible embeds, and disabled fallback separately', () => {
    const scanner = createFormScanner();
    expect(scanner.scan(page('<label>Filter<input></label>', origin + '/fixture')).result).toMatchObject({
      adapter: { id: 'greenhouse', layout: 'listing' }, fields: [], application: { status: 'none' },
    });
    expect(scanner.scan(page('<h1>Engineer</h1>')).result.adapter?.layout).toBe('job-detail');
    const unknown = page('<label>First name<input></label>', origin + '/unsupported/path');
    expect(scanner.scan(unknown).result.fields).toHaveLength(1);
    expect(scanner.scan(unknown, { ...defaultAdapterPreferences, fallback: false }).result.fields).toHaveLength(0);
    const document = page('<iframe src="https://boards.greenhouse.io/embed/job_app?for=fixture&token=123"></iframe>', 'https://example.test');
    const owner = { root: document, frameId: 'main', shadowPath: [], boundary: null };
    const embed = resolveAdapter({ document, roots: [owner], frames: [{ frame: document.querySelector('iframe')!, parent: owner, id: 'iframe', accessible: false }] });
    expect(embed.status).toMatchObject({ layout: 'embedded-application', warnings: [expect.stringContaining('Chrome cannot read')] });
    expect(embed.forms?.size).toBe(0);
    expect(embed.mappingScope).toBeUndefined();
    expect(decodeAdapterPreferences({ greenhouse: false })).toEqual(defaultAdapterPreferences);
    expect(scanner.scan(page(modern), { ...defaultAdapterPreferences, greenhouse: false }).result.adapter?.id).toBe('generic');
  });

  it('scopes the modern and custom layouts by form and keeps mapping scopes free of tracking parameters', () => {
    const scanner = createFormScanner();
    const result = scanner.scan(page(modern, jobUrl + '?gh_src=PRIVATE')).result;
    expect(result.adapter).toMatchObject({ id: 'greenhouse', layout: 'modern-application' });
    expect(result.adapter).not.toHaveProperty('metadata');
    expect(result.application).toMatchObject({ title: 'Fixture ATS Engineer', company: 'Fixture Careers', location: 'Oakland, California, United States' });
    expect(result.mappingScope).toBe(JSON.stringify([jobUrl, 'fixture', '601']));
    expect(scanner.scan(page(modern, origin + '/fixture/jobs/602')).result.mappingScope).not.toBe(result.mappingScope);
    expect(result.fields.some(({ htmlId }) => htmlId === 'outside')).toBe(false);
    expect(result.fields.find(({ htmlId }) => htmlId === 'resume')).toMatchObject({ type: 'file', required: true,
      constraints: { accept: '.pdf,.docx' }, adapter: { document: { category: 'resume', maxBytes: 5000000 } } });
    expect(result.fields.find(({ htmlId }) => htmlId === 'question_2')?.label).toBe('Why are you interested?');
    expect(result.fields.find(({ htmlId }) => htmlId === 'end-year--0')).toMatchObject({ section: 'Education', adapter: { record: 'education' } });
    expect(scanner.scan(page(modern, 'https://example.test/apply')).result.adapter?.layout).toBe('custom-application');
    expect(scanner.scan(page(modern.replace('id="application-form"', 'id="application_form"'))).result.adapter?.layout)
      .toBe('legacy-application');
  });

  it('preserves classifier conflicts and refuses unsafe location and calling-code matches', () => {
    const scan = createFormScanner().scan(page(modern)).result;
    const first = scan.fields.find(({ htmlId }) => htmlId === 'first_name')!;
    const context = { origin, platform: 'greenhouse' as const, settings, mappings: [] };
    expect(classifyField(first, context).candidates[0]?.evidence).toContain('Recognized a Greenhouse control identifier and application boundary.');
    expect(classifyField({ ...first, label: 'Last name', accessibleName: 'Last name' }, context).ambiguous).toBe(true);
    const locations = fieldOptions('Oakland, Iowa, United States', 'Oakland, CA, USA');
    expect(matchLocation(locations, 'Oakland, California, United States')).toBe('1');
    expect(matchLocation(locations, 'Oakland')).toBeUndefined();
    expect(matchCallingCode(fieldOptions('Canada +1', 'United States +1', 'United Kingdom +44'), '+1')).toBeUndefined();
    expect(matchCallingCode(fieldOptions('Canada +1', 'United Kingdom +44'), '+44')).toBe('1');
    expect(matchCallingCode(fieldOptions('Canada +1'), 'United States +1')).toBeUndefined();
    expect(adapterFor('greenhouse').handlers?.map(({ id }) => id)).toEqual(['greenhouse-combobox', 'greenhouse-phone']);
  });

  it('orders the paired calling code first and keeps protected and unsupported fields outside the plan', () => {
    const scan = createFormScanner().scan(page(modern)).result;
    const profile: ApplicantProfile = { ...emptyProfile(), id: 'profile', name: 'Synthetic', createdAt: '2026-12-04', updatedAt: '2026-12-04' };
    Object.assign(profile.personal, { countryCallingCode: '+44', phone: '+44 7123 456789', city: 'Oakland', stateOrProvince: 'California', country: 'US' });
    const country = scan.fields.find(({ htmlId }) => htmlId === 'country')!;
    const phone = scan.fields.find(({ htmlId }) => htmlId === 'phone')!;
    const overrides = { [country.id]: { review: 'approved' as const, overwrite: true }, [phone.id]: { review: 'approved' as const } };
    const plan = buildAutofillPlan({ scan, tabId: 1, documentId: 'scope', profile, settings, mappings: [], overrides });
    const items = [phone, country].map((field) => approvedOperation(plan.entries.find(({ fieldId }) => fieldId === field.id)!,
      field, overrides[field.id], profile.personal.countryCallingCode)!);
    expect(orderOperations(items).map(({ row }) => row.semantic)).toEqual(['PHONE_COUNTRY_CODE', 'PHONE']);
    expect(items[0]?.operation.value).toEqual({ type: 'text', text: '7123456789', expectedCallingCode: '44' });
    expect(plan.entries.find(({ fieldId }) => fieldId === scan.fields.find(({ htmlId }) => htmlId === 'resume')?.id)?.status).toBe('UNSUPPORTED_FIELD');
    expect(plan.entries.some(({ semantic, status }) => semantic === 'CONSENT' && status === 'NEEDS_REVIEW')).toBe(true);
    expect(plan.entries.some(({ semantic }) => semantic === 'EDUCATION_SCHOOL')).toBe(true);
  });

  it('reports required attachments and excludes site and applicant details from diagnostics', () => {
    const scan = createFormScanner().scan(page(modern)).result;
    const session = { scope: { scanId: 'previous' }, results: [], deferred: [], restorations: [] } as unknown as ExecutionSession;
    const readiness = assessReadiness(scan, session, new Set());
    expect(readiness.allDetectedComplete).toBe(false);
    expect(readiness.issues.some(({ reason }) => reason === 'Required attachment missing or unverified')).toBe(true);
    expect(JSON.stringify(adapterDiagnostics(scan, session, 1))).not.toMatch(/PRIVATE|Fixture Careers|greenhouse\.io|Oakland/);
  });

  it('counts verified required values and flags skipped empty, unsupported, and invalid website fields', () => {
    const scan = createFormScanner().scan(page(modern)).result;
    const base = scan.fields.find(({ type }) => type === 'text')!;
    scan.fields = [
      { ...base, id: 'skipped', required: true, hasValue: false },
      { ...base, id: 'unsupported', type: 'unsupported', required: true, hasValue: true },
      { ...base, id: 'invalid', required: true, hasValue: true, invalid: true },
      { ...base, id: 'actual', required: true, hasValue: true },
    ];
    const session = { scope: { scanId: 'previous' }, results: [{ fieldId: 'skipped', status: 'SKIPPED_EXISTING_VALUE' }],
      deferred: [], restorations: [] } as unknown as ExecutionSession;
    const readiness = assessReadiness(scan, session, new Set());
    expect(readiness).toMatchObject({ required: 4, completed: 1, allDetectedComplete: false });
    expect(readiness.issues.map(({ reason }) => reason)).toEqual(['Required field is empty', 'Required unsupported control', 'Invalid value']);
  });

  it('requires independent repeated record bindings and leaves eligibility dropdowns manual-only', () => {
    const eligibility = '<label for="question_eligibility">Are you authorized to work in the United States?</label>' +
      '<div class="select-shell"><span id="react-select-question_eligibility-live-region"></span>' +
      '<input id="question_eligibility" role="combobox" aria-autocomplete="list"></div>';
    const scan = createFormScanner().scan(page(modern.replace('<div id="conditional"></div>', eligibility))).result;
    const profile: ApplicantProfile = { ...emptyProfile(), id: 'profile', name: 'Synthetic', createdAt: '2026-12-04', updatedAt: '2026-12-04' };
    profile.education = [{ ...emptyEducation('one'), school: 'Fixture University' }, { ...emptyEducation('two'), school: 'Sample University' }];
    Object.assign(profile.eligibility, { employmentCountry: 'United States', authorizedToWork: 'yes' });
    const inputs = { scan, tabId: 1, documentId: 'scope', profile, settings, mappings: [] };
    const initial = buildAutofillPlan(inputs);
    const schools = initial.entries.filter(({ semantic }) => semantic === 'EDUCATION_SCHOOL');
    expect(initial.entries.some(({ semantic }) => semantic === 'EDUCATION_END_YEAR')).toBe(true);
    const auth = initial.entries.find(({ semantic }) => semantic === 'WORK_AUTHORIZATION')!;
    expect(schools.map(({ status }) => status)).toEqual(['MISSING_PROFILE_DATA', 'MISSING_PROFILE_DATA']);
    expect(new Set(schools.map(({ recordKey }) => recordKey)).size).toBe(2);
    expect(auth).toMatchObject({ status: 'NEEDS_REVIEW', formatted: null });
    const final = buildAutofillPlan({ ...inputs, bindings: {
      [schools[0]!.recordKey!]: { kind: 'education', recordId: 'one' },
      [schools[1]!.recordKey!]: { kind: 'education', recordId: 'two' },
    }, overrides: { [auth.fieldId]: { review: 'approved' } } });
    expect(final.entries.filter(({ semantic }) => semantic === 'EDUCATION_SCHOOL').map(({ formatted }) => formatted))
      .toEqual(['Fixture University', 'Sample University']);
    const approved = final.entries.find(({ fieldId }) => fieldId === auth.fieldId)!;
    expect(approvedOperation(approved, scan.fields.find(({ id }) => id === auth.fieldId)!)).toBeNull();
  });
});
