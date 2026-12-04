import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { buildAutofillPlan, planDiagnostics, planKey, planScope } from '../../core/classification/AutofillPlanBuilder';
import { formatAnswer } from '../../core/classification/AnswerFormatter';
import { classifyField, type ClassificationContext } from '../../core/classification/FieldClassifier';
import { matchOptions } from '../../core/classification/OptionMatcher';
import { matchSavedAnswer } from '../../core/classification/SavedAnswerMatcher';
import { isSemanticField } from '../../core/classification/SemanticFieldRegistry';
import { minorTypo, normalizeText } from '../../core/classification/TextNormalizer';
import { createFormScanner } from '../../core/scanner/FormScanner';
import { createMappingRepository } from '../../lib/classification/MappingRepository';
import { defaultAnalysisSettings, type AutofillPlan } from '../../models/classification';
import { fieldTypes, type FieldType, type ScannedField } from '../../models/field';
import { emptyEducation, emptyEmployment, emptyProfile, emptySavedAnswer, type ApplicantProfile } from '../../models/profile';
import { scanSchemaVersion, type ScanResult } from '../../models/scanner';

const context: ClassificationContext = { origin: 'https://careers.example.invalid', platform: 'generic', mappings: [], settings: defaultAnalysisSettings };
const today = new Date().toISOString();
function field(label: string, type: FieldType = 'text', section: string | null = null, extra: Partial<ScannedField> = {}): ScannedField {
  return {
    id: crypto.randomUUID(), scanId: 'fixture', frameId: 'main', type, tagName: 'input', inputType: type,
    role: null, label, labelSource: 'explicit-label', question: label.endsWith('?') ? label : null, name: null, htmlId: null,
    placeholder: null, autocomplete: null, accessibleName: label, accessibleDescription: null, required: false, disabled: false, readOnly: false,
    visible: true, visibility: 'visible', interactable: true, hasValue: false, optionsStatus: 'not-applicable', options: [],
    selectedOptionIds: [], groupId: null, section, sectionId: section, formId: 'application', constraints: {}, locators: [],
    order: 0, source: 'native', confidence: 1, warnings: [], ...extra,
  };
}
const options = (...labels: string[]) => labels.map((label, index) => ({ id: 'option-' + index, label, value: null, locator: null, disabled: false, selected: false }));
function scan(fields: ScannedField[], extra: Partial<ScanResult> = {}): ScanResult {
  return { schemaVersion: scanSchemaVersion, id: 'fixture', scannedAt: today, durationMs: 0, fields,
    application: { status: 'detected', confidence: 'high', title: 'Engineer', company: 'Example', url: context.origin + '/apply' },
    platform: { id: 'generic', confidence: 'low', evidence: [] }, sections: [], warnings: [],
    frames: [{ id: 'main', parentId: null, access: 'accessible', locator: null }],
    counts: { total: fields.length, required: 0, optional: fields.length, files: 0, unsupported: 0 }, ...extra };
}
function applicant(): ApplicantProfile {
  const data = emptyProfile();
  return { ...data, id: 'person', createdAt: today, updatedAt: today, name: 'Synthetic profile',
    personal: { ...data.personal, legalFirstName: 'Example', legalLastName: 'Person', preferredName: 'Sample', email: 'person@example.invalid',
      countryCallingCode: '+44', phone: '7123 456789', country: 'United States', stateOrProvince: 'California' },
    professional: { ...data.professional, yearsOfExperience: 0, linkedInUrl: 'https://example.invalid/linkedin' },
    jobPreferences: { ...data.jobPreferences, salaryMaximum: 100, salaryMinimum: 80, salaryCurrency: 'USD', salaryPeriod: 'Yearly',
      availableStartDate: '2027-02-03' },
    eligibility: { ...data.eligibility, employmentCountry: 'United States', authorizedToWork: 'yes', requiresSponsorshipNow: 'no' },
    workExperience: [{ ...emptyEmployment(), company: 'First Employer', startDate: '2021-02-03' },
      { ...emptyEmployment(), company: 'Second Employer', startDate: '2023-04-22' }],
    education: [{ ...emptyEducation(), school: 'Example University', degreeType: 'Bachelor of Science' }],
  };
}
const build = (fields: ScannedField[], extra: Partial<Parameters<typeof buildAutofillPlan>[0]> = {}) =>
  buildAutofillPlan({ scan: scan(fields), tabId: 2, documentId: 'document', profile: applicant(), settings: defaultAnalysisSettings, mappings: [], ...extra });
function entry(plan: AutofillPlan) {
  if (!plan.entries[0]) throw new Error('The fixture must contain a plan entry.');
  return plan.entries[0];
}

describe('field classification strategies', () => {
  it('normalizes attributes and decorative punctuation while retaining meaningful distinctions', () => {
    expect(['first_name', 'firstName', 'First Name *', 'FIRST-NAME'].map(normalizeText)).toEqual(Array(4).fill('first name'));
    expect(normalizeText('E-mail Address')).toBe('email address');
    expect(normalizeText('Yrs. of Experience')).toBe('years of experience');
    expect(normalizeText("Aren’t you authorized?")).toBe('are not you authorized');
    expect(normalizeText('Currently not sponsored')).not.toBe(normalizeText('Currently sponsored'));
    expect(minorTypo('first nmae', 'first name')).toBe(true);
    expect(minorTypo('now sponsored', 'not sponsored')).toBe(false);
  });

  it('combines prefixed autocomplete, exact aliases, and compatible specific labels', () => {
    expect(classifyField(field('Given name', 'text', null, { autocomplete: 'section-app billing given-name' }), context))
      .toMatchObject({ semantic: 'FIRST_NAME', ambiguous: false });
    expect(classifyField(field('Label', 'text', null, { autocomplete: 'section-app shipping given-name' }), context))
      .toMatchObject({ semantic: 'FIRST_NAME', strategy: 'autocomplete' });
    expect(classifyField(field('LinkedIn profile', 'url', null, { autocomplete: 'url' }), context))
      .toMatchObject({ semantic: 'LINKEDIN_URL', ambiguous: false });
  });

  it('ranks conflicting strong candidates and ignores a generic field type alone', () => {
    const conflict = classifyField(field('Email address', 'text', null, { autocomplete: 'given-name' }), context);
    expect(conflict.ambiguous).toBe(true);
    expect(conflict.confidence).toBeLessThan(0.75);
    expect(conflict.candidates.map(({ semantic }) => semantic)).toEqual(['EMAIL', 'FIRST_NAME']);
    expect(conflict.candidates[0]?.contradictions).toHaveLength(1);
    expect(classifyField(field('Link', 'url'), context).semantic).toBe('UNKNOWN');
    expect(classifyField(field('Email', 'email', 'Reference contact'), context).semantic).toBe('UNKNOWN');
  });

  it('uses strong section context and separates keyword and fuzzy signals', () => {
    expect(classifyField(field('Company name', 'text', 'Current employment'), context).semantic).toBe('CURRENT_COMPANY');
    expect(classifyField(field('Company name', 'text', 'Work Experience 2'), context).semantic).toBe('EMPLOYMENT_COMPANY');
    expect(classifyField(field('Start date', 'date', 'Education'), context).semantic).toBe('EDUCATION_START_DATE');
    expect(classifyField(field('What is your minimum compensation?', 'number'), context)).toMatchObject({ semantic: 'EXPECTED_SALARY_MIN', strategy: 'keyword' });
    expect(classifyField(field('Years of experience with Python', 'number'), context).semantic).toBe('UNKNOWN');
    expect(classifyField(field('First nmae'), context)).toMatchObject({ semantic: 'FIRST_NAME', strategy: 'fuzzy', review: true });
    expect(classifyField(field('First nmae'), { ...context, settings: { ...context.settings, fuzzy: false } }).semantic).toBe('UNKNOWN');
  });
});

describe('answer resolution and plan safety', () => {
  it('maps profile fields, derives full names and preserves zero and missing values', () => {
    const plan = build([field('Legal first name'), field('Preferred name'), field('Full name'), field('Years of experience','number'), field('Notice period')]);
    expect(plan.entries.map(({ formatted, status }) => [formatted, status])).toEqual([
      ['Example', 'READY'], ['Sample', 'READY'], ['Example Person', 'READY'], ['0', 'READY'], [null, 'MISSING_PROFILE_DATA'],
    ]);
    expect(plan.entries[2]?.source).toBe('derived');
    expect(entry(build([field('First name')], { profile: null })).status).toBe('MISSING_PROFILE_DATA');
  });

  it('binds repeated work and education sections independently and derives date components', () => {
    const work = field('Company name', 'text', 'Work experience 1');
    const year = field('Start year', 'number', 'Work experience 1');
    const other = field('Company name', 'text', 'Work experience 2');
    const degree = field('Degree type', 'text', 'Education 1');
    const profile = applicant();
    const unresolved = build([work, year, other, degree], { profile });
    const [firstKey, secondKey, educationKey] = [unresolved.entries[0]?.recordKey, unresolved.entries[2]?.recordKey, unresolved.entries[3]?.recordKey];
    if (!firstKey || !secondKey || !educationKey) throw new Error('Expected independent section keys.');
    expect(unresolved.counts.missing).toBe(4);
    const plan = build([work, year, other, degree], { profile, bindings: {
      [firstKey]: { kind: 'employment', recordId: profile.workExperience[0]!.id },
      [secondKey]: { kind: 'employment', recordId: profile.workExperience[1]!.id },
      [educationKey]: { kind: 'education', recordId: profile.education[0]!.id },
    } });
    expect(plan.entries.map(({ formatted }) => formatted)).toEqual(['First Employer','2021','Second Employer','Bachelor of Science']);
  });

  it('uses supplied phone and date formats and validates salary, URL, range and maxlength', () => {
    const profile = applicant();
    expect(formatAnswer(profile.personal.phone, field('International phone number','tel'), 'PHONE', profile)).toEqual({ value: '+447123456789' });
    for (const [type, placeholder, expected] of [
      ['date', null, '2027-02-03'], ['month', null, '2027-02'], ['text','DD/MM/YYYY','03/02/2027'], ['text','MM/DD/YYYY','02/03/2027'],
    ] as const) expect(formatAnswer('2027-02-03', field('Start date', type, null, { placeholder }), 'AVAILABLE_START_DATE', profile).value).toBe(expected);
    expect(formatAnswer('2027-02-29', field('Start date','date'), 'AVAILABLE_START_DATE', profile).value).toBeNull();
    expect(formatAnswer('80–100', field('Expected annual salary'), 'EXPECTED_SALARY', profile)).toMatchObject({ value: '80–100' });
    expect(entry(build([field('Expected salary','number')])).status).toBe('INVALID_ANSWER');
    expect(formatAnswer(80, field('Minimum salary, EUR','number'), 'EXPECTED_SALARY_MIN', profile).review).toMatch(/currency/);
    expect(formatAnswer('javascript:alert(1)', field('Portfolio URL','url'), 'PORTFOLIO_URL', profile).value).toBeNull();
    expect(formatAnswer('https://example.invalid', field('Portfolio URL','url'), 'PORTFOLIO_URL', profile).value).toBe('https://example.invalid/');
    expect(formatAnswer(13, field('Years of experience','number', null, { constraints: { min: '0', step: '5' } }), 'YEARS_OF_EXPERIENCE', profile).warning).toMatch(/step/);
    expect(formatAnswer('Example', field('First name','text', null, { constraints: { maxlength: '3' } }), 'FIRST_NAME', profile).warning).toMatch(/longer/);
    expect(formatAnswer('Example', field('First name','text', null, { constraints: { pattern: '(a+)+$' } }), 'FIRST_NAME', profile).review).toMatch(/custom text pattern/);
  });

  it('matches choices conservatively and never falls back to a disabled or arbitrary option', () => {
    expect(matchOptions(options('Choose an option', 'USA'), 'United States', 'COUNTRY', '', false).ids).toEqual(['option-1']);
    expect(matchOptions(options('NY','CA'), 'California', 'STATE', 'United States', false).ids).toEqual(['option-1']);
    expect(matchOptions(options('NY','CA'), 'California', 'STATE', 'Canada', false).ids).toEqual([]);
    expect(matchOptions(options('Bachelor’s degree','B.S.'), 'Bachelor of Science', 'EDUCATION_DEGREE', '', false).ids).toEqual(['option-1']);
    expect(matchOptions(options('Bachelor’s degree'), 'Bachelor of Science', 'EDUCATION_DEGREE', '', false).ids).toEqual([]);
    expect(matchOptions(options('Yes','No'), false, 'WORK_AUTHORIZATION', '', false).ids).toEqual(['option-1']);
    expect(matchOptions(options('USA','U.S.'), 'United States', 'COUNTRY', '', false).ids).toEqual([]);
    expect(matchOptions([{ ...options('Yes')[0]!, disabled: true }], true, 'WORK_AUTHORIZATION', '', false).ids).toEqual([]);
    expect(matchOptions(options('Python', 'Rust'), ['Python', 'Rust'], 'PROGRAMMING_LANGUAGES', '', true).ids).toEqual(['option-0', 'option-1']);
    expect(entry(build([field('Country','combobox')])).status).toBe('NO_MATCHING_OPTION');
  });

  it('handles eligibility and protected questions with an explicit review gate', () => {
    const eligible = field('Are you legally authorized to work in the United States?', 'radio', 'Employment eligibility', { options: options('Yes','No') });
    expect(entry(build([eligible], { settings: { ...defaultAnalysisSettings, threshold: 0.5 } }))).toMatchObject({
      status: 'NEEDS_REVIEW', formatted: 'Yes', optionIds: ['option-0'], selected: false,
    });
    expect(entry(build([eligible], { overrides: { [eligible.id]: { review: 'approved' } } }))).toMatchObject({ status: 'READY', selected: true, reviewStatus: 'approved' });
    const negated = field('Are you not legally authorized to work in the United States?', 'radio', 'Eligibility', { options: options('Yes','No') });
    expect(entry(build([negated]))).toMatchObject({ formatted: 'No', optionIds: ['option-1'], status: 'NEEDS_REVIEW' });
    const mismatch = field('Are you authorized to work in Canada?', 'radio', 'Eligibility', { options: options('Yes','No') });
    expect(entry(build([mismatch]))).toMatchObject({ raw: null, status: 'MISSING_PROFILE_DATA' });
    const combined = field('Do you require sponsorship now or in the future?', 'radio', 'Eligibility', { options: options('Yes','No') });
    const profile = applicant();
    expect(entry(build([combined], { profile }))).toMatchObject({ raw: null, status: 'MISSING_PROFILE_DATA' });
    profile.eligibility.requiresSponsorshipInFuture = 'yes';
    expect(entry(build([combined], { profile }))).toMatchObject({ raw: true, status: 'NEEDS_REVIEW' });
    const consent = field('I agree to the terms', 'checkbox');
    expect(entry(build([consent], { overrides: { [consent.id]: { semantic: 'WILLING_TO_TRAVEL', review: 'approved' } } }))).toMatchObject({
      raw: null, status: 'NEEDS_REVIEW',
    });
    const id = field('Social Security Number');
    expect(entry(build([id], { overrides: { [id.id]: { answer: 'synthetic', review: 'approved' } } }))).toMatchObject({ raw: null, status: 'UNSUPPORTED_FIELD' });
  });

  it('only reuses safe saved answers with matching context and meaning', () => {
    const profile = applicant();
    profile.savedAnswers = [
      { ...emptySavedAnswer(), question: 'What is your preferred interview time?', answer: 'Afternoons', category: 'Interview',
        keywords: ['alias: What is the preferred interview time?'] },
      { ...emptySavedAnswer(), question: 'Why do you want to work for our company?', answer: 'Synthetic motivation', category: 'company: Different employer' },
    ];
    const exact = field('What is your preferred interview time?', 'textarea', 'Interview');
    expect(entry(build([exact], { profile }))).toMatchObject({ source: 'saved-answer', formatted: 'Afternoons', status: 'READY' });
    expect(matchSavedAnswer(field('What is the preferred interview time?', 'textarea', 'Interview'), profile, scan([]), true)?.confidence).toBe(0.96);
    expect(matchSavedAnswer(field('What is not your preferred interview time?', 'textarea', 'Interview'), profile, scan([]), true)).toBeNull();
    expect(matchSavedAnswer(field('What is your preferred interview time?', 'textarea', 'Eligibility'), profile, scan([]), true)).toBeNull();
    expect(matchSavedAnswer(field('Why do you want to work for our company?', 'textarea', 'Interview'), profile, scan([]), true)).toBeNull();
  });

  it('resolves override input anew, preserves populated fields, and scopes plans to the active document and profile revision', () => {
    const first = field('First name');
    const existing = field('Email', 'email', null, { hasValue: true });
    const profile = applicant();
    const plan = build([first, existing], { profile, overrides: { [first.id]: { answer: 'Synthetic override', review: 'approved' } } });
    expect(entry(plan)).toMatchObject({ status: 'READY', source: 'override', operation: 'SET_TEXT', selected: true });
    expect(plan.entries[1]).toMatchObject({ status: 'ALREADY_FILLED', raw: null, selected: false });
    expect(JSON.stringify(planDiagnostics(plan))).not.toMatch(/Synthetic override|example.invalid|First name/);
    expect(planKey(plan.scope)).not.toBe(planKey(planScope(scan([]), 3, 'other-document', profile)));
    expect(planKey(plan.scope)).not.toBe(planKey(planScope(scan([], { id: 'different-scan' }), 2, 'document', profile)));
    expect(planKey(plan.scope)).not.toBe(planKey(planScope(scan([]), 2, 'document', { ...profile, updatedAt: 'later' })));
    expect(build([field('First name', 'text', null, { scanId: 'old' })]).counts.total).toBe(0);
  });

  it('creates a plan from scanner metadata without changing any DOM input values', () => {
    const { document } = parseHTML('<html><body><form><label>First name <input value=""></label><label>Email address <input type="email" value="existing@example.invalid"></label></form></body></html>');
    Object.defineProperty(document, 'URL', { value: context.origin + '/apply' });
    const values = () => [...document.querySelectorAll('input')].map((input) => input.value);
    const before = values();
    const result = createFormScanner().scan(document).result;
    const plan = build([], { scan: result });
    expect(plan.entries.map(({ status }) => status)).toEqual(['READY', 'ALREADY_FILLED']);
    expect(values()).toEqual(before);
  });
});

describe('approved mapping repository', () => {
  it('migrates, persists, scopes, edits, and deletes mappings without storing the applicant answer', async () => {
    let stored: unknown = { version: 0, settings: { threshold: 0.85 }, mappings: [] };
    let pending: Promise<unknown> = Promise.resolve();
    const storage = {
      read: async () => structuredClone(stored),
      write: async (value: unknown) => { stored = structuredClone(value); },
      exclusive<T>(operation: () => Promise<T>) {
        const next = pending.then(operation);
        pending = next.catch(() => undefined);
        return next;
      },
      subscribe: () => () => {},
    };
    const repository = createMappingRepository(storage);
    const target = field('Public display name');
    expect((await repository.read()).settings.automatic).toBe(false);
    await Promise.all([repository.saveSettings({ fuzzy: false }), repository.saveSettings({ automatic: true })]);
    expect((await repository.read()).settings).toMatchObject({ fuzzy: false, automatic: true, threshold: 0.85 });
    await repository.confirm(classifyField(target, context), 'PREFERRED_NAME');
    const reopened = createMappingRepository(storage);
    const [mapping] = (await reopened.read()).mappings;
    if (!mapping) throw new Error('Expected the saved mapping.');
    expect(classifyField(target, { ...context, mappings: [mapping] })).toMatchObject({ semantic: 'PREFERRED_NAME', strategy: 'approved' });
    expect(classifyField(target, { ...context, origin: 'https://different.invalid', mappings: [mapping] }).strategy).not.toBe('approved');
    expect(classifyField({ ...target, section: 'New section' }, { ...context, mappings: [mapping] }).strategy).not.toBe('approved');
    expect(JSON.stringify(stored)).not.toMatch(/Sample|Example Person/);
    await reopened.markUsed([mapping.id]);
    expect((await reopened.read()).mappings[0]?.lastUsedAt).not.toBeNull();
    await reopened.edit(mapping.id, 'FULL_NAME');
    expect((await reopened.read()).mappings[0]).toMatchObject({ semantic: 'FULL_NAME', confirmations: 2 });
    await reopened.remove(mapping.id);
    expect((await reopened.read()).mappings).toEqual([]);
    await reopened.resetSettings();
    expect((await reopened.read()).settings).toEqual(defaultAnalysisSettings);
    stored = { version: 99, settings: {}, mappings: [] };
    await expect(reopened.read()).rejects.toThrow();
    expect(stored).toEqual({ version: 99, settings: {}, mappings: [] });
  });
});

describe('classification evaluation and latency', () => {
  const source = readFileSync(new URL('../fixtures/classification-fields.tsv', import.meta.url), 'utf8').trim().split(/\r?\n/).slice(1);
  const samples = source.map((line) => {
    const [label, type, section, expected] = line.split('|');
    if (!label || !fieldTypes.some((supported) => supported === type) || !section || !isSemanticField(expected)) {
      throw new Error('Invalid dataset row: ' + line);
    }
    return { label, type: type as FieldType, section, expected };
  });
  it('evaluates unseen label/context pairs and favors high-confidence precision', () => {
    expect(samples.length).toBeGreaterThanOrEqual(200);
    expect(new Set(samples.map(({ label, type, section }) => [label, type, section].join('|'))).size).toBe(samples.length);
    const results = samples.map(({ label, type, section, expected }) => ({ expected, actual: classifyField(field(label, type, section), context) }));
    const correct = results.filter(({ actual, expected }) => actual.semantic === expected).length;
    const high = results.filter(({ actual }) => actual.confidence >= 0.9);
    const correctHigh = high.filter(({ actual, expected }) => actual.semantic === expected).length;
    const unresolved = results.filter(({ actual }) => actual.confidence < 0.5).length;
    const incorrectMapped = results.filter(({ actual, expected }) => actual.mapping && !actual.ambiguous && actual.semantic !== expected).length;
    console.info('Classification evaluation', {
      total: samples.length,
      accuracy: correct / samples.length,
      highConfidencePrecision: correctHigh / high.length,
      highConfidenceSamples: high.length,
      unresolvedRate: unresolved / samples.length,
      incorrectMappingRate: incorrectMapped / samples.length,
    });
    expect(correct / samples.length).toBeGreaterThanOrEqual(0.85);
    expect(correctHigh / high.length).toBeGreaterThanOrEqual(0.98);
  });

  it('reports measured classification and resolution timings for 20–500 fields', () => {
    const profile = applicant();
    const times = [20, 100, 300, 500].map((count) => {
      const fields = Array.from({ length: count }, (_, index) => {
        const sample = samples[index % samples.length]!;
        return field(sample.label, sample.type, sample.section);
      });
      const form = scan(fields);
      const run = () => build(fields, { profile, scan: form });
      run();
      const runs = Array.from({ length: 9 }, run);
      expect(runs[0]?.entries).toHaveLength(count);
      const median = (key: 'classificationMs' | 'resolutionMs') => Number(runs.map((run) => run[key]).sort((a, b) => a - b)[4]?.toFixed(2));
      return { count, classificationMs: median('classificationMs'), resolutionMs: median('resolutionMs') };
    });
    console.info('Plan median milliseconds (9 samples per size)', times);
  });
});
