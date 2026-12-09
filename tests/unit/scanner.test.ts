import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { isScanCommand, isScanCommandEnvelope, isScanCommandReply, isScanReply, isScanRequest } from '../../lib/messaging/scanner';
import { createScanSession } from '../../core/scanner/ScanSession';
import { buildJobContext } from '../../core/ats/JobContext';
import { detectPlatform } from '../../core/detection/PlatformDetector';
import { sanitizedScanJson } from '../../core/scanner/ScanResultNormalizer';
import { createFormScanner } from '../../core/scanner/FormScanner';

function fixture(name: string, url = 'https://career.example.invalid/apply') {
  const html = readFileSync(new URL('../fixtures/scanner/' + name + '.html', import.meta.url), 'utf8');
  const { document } = parseHTML(html);
  Object.defineProperty(document, 'URL', { value: url, configurable: true });
  return document;
}

describe('DOM form scanner', () => {
  it('recovers a location label and textarea instructions from bounded field containers', () => {
    const document = fixture('ashby-fields', 'https://jobs.ashbyhq.com/fixture/synthetic/application');
    const link = document.getElementById('applicant-linkedin') as HTMLInputElement;
    link.value = 'https://boards.greenhouse.io/synthetic/jobs/1234';
    const { result } = createFormScanner().scan(document);
    expect(result.platform.id).toBe('ashby');
    expect(result.application.status).toBe('detected');
    expect(result.fields.find(({ type }) => type === 'combobox')).toMatchObject({
      label: 'Location', placeholder: 'Start typing...', type: 'combobox',
    });
    expect(result.fields.find(({ htmlId }) => htmlId === 'registered-agent')).toMatchObject({
      question: 'What is a registered agent and why is it important?',
      accessibleDescription: null, instructions: 'Maximum of two sentences. Use plain text.', constraints: { maxsentences: '2' },
    });
    expect(result.fields.find(({ htmlId }) => htmlId === 'applicant-linkedin')).toMatchObject({ hasValue: true, invalid: true });
    expect(JSON.stringify(result)).not.toContain(link.value);
  });

  it('falls back safely when a neighboring label points to a different control', () => {
    const { document } = parseHTML(`<form>
      <div class="field"><label for="company">Company</label><div><input role="combobox" aria-label="Start typing..." placeholder="Start typing..."></div></div>
      <input id="company" placeholder="Enter text..."><input title="Applicant site" placeholder="Type here...">
      <textarea aria-describedby="instructions"></textarea><p id="instructions">Use plain text with one paragraph.</p>
    </form>`);
    Object.defineProperty(document, 'URL', { value: 'https://career.example.invalid/apply' });
    const { result } = createFormScanner().scan(document);
    expect(result.fields.find(({ type }) => type === 'combobox')).toMatchObject({ label: 'Start typing...', labelSource: 'placeholder' });
    expect(result.fields.find(({ htmlId }) => htmlId === 'company')).toMatchObject({ label: 'Company', placeholder: 'Enter text...' });
    expect(result.fields.find(({ label }) => label === 'Applicant site')).toMatchObject({ labelSource: 'title', placeholder: 'Type here...' });
    expect(result.fields.find(({ type }) => type === 'textarea')).toMatchObject({
      accessibleDescription: 'Use plain text with one paragraph.', constraints: {},
    });
  });

  it('produces structural metadata for the explicitly labelled first-name example', () => {
    const { document } = parseHTML(`
      <!doctype html>
      <label for="first_name">First Name *</label>
      <input id="first_name" name="first_name" type="text" autocomplete="given-name" required>
    `);
    Object.defineProperty(document, 'URL', { value: 'https://career.example.invalid/apply' });

    const { result } = createFormScanner().scan(document);
    expect(result.fields).toHaveLength(1);
    const field = result.fields[0];
    expect(field).toMatchObject({
      id: expect.any(String), type: 'text', tagName: 'input', inputType: 'text', label: 'First Name',
      name: 'first_name', htmlId: 'first_name', autocomplete: 'given-name', required: true, visible: true,
      disabled: false, readOnly: false, hasValue: false, section: null, labelSource: 'explicit-label', confidence: 1,
      locators: [
        { strategy: 'id', selector: '#first_name', shadowPath: [] },
        { strategy: 'name', selector: 'input[name="first_name"]', shadowPath: [] },
      ],
    });
  });

  it('detects native inputs, textarea and selects, and preserves required and read-only metadata', () => {
    const { result } = createFormScanner().scan(fixture('standard'));
    expect(result.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'First name', type: 'text', required: true, hasValue: true }),
      expect.objectContaining({ label: 'Contact email', type: 'email', required: true }),
      expect.objectContaining({ label: 'Phone', type: 'tel', readOnly: true }),
      expect.objectContaining({ label: 'Portfolio URL', type: 'url', disabled: true }),
      expect.objectContaining({ label: 'Experience years', type: 'number', constraints: { min: '0', max: '50', step: '1' } }),
      expect.objectContaining({ label: 'Cover letter', type: 'textarea' }),
      expect.objectContaining({ label: 'Department', type: 'select', options: expect.arrayContaining([expect.objectContaining({ label: 'Engineering' })]) }),
      expect.objectContaining({ label: 'Languages', type: 'multiselect' }),
    ]));
    expect(result.counts.total).toBe(result.counts.required + result.counts.optional);
  });

  it('uses accessible-name precedence, distinguishes descriptions, and retains question wording', () => {
    const { result } = createFormScanner().scan(fixture('standard'));
    expect(result.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'First name', labelSource: 'explicit-label' }),
      expect.objectContaining({ label: 'Last name', labelSource: 'wrapped-label' }),
      expect.objectContaining({ label: 'Phone', accessibleName: 'Phone', labelSource: 'aria-label' }),
      expect.objectContaining({ label: 'Contact email', labelSource: 'aria-labelledby', accessibleDescription: 'Use a monitored inbox.' }),
    ]));
    expect(createFormScanner().scan(fixture('ashby')).result.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'What is your full name?', question: 'What is your full name?', labelSource: 'question' }),
    ]));
  });

  it('groups native radio and checkbox choices by form ownership', () => {
    const { result } = createFormScanner().scan(fixture('standard'));
    for (const [type, caption, choices] of [
      ['radio', 'Work authorization', ['Yes', 'No']],
      ['checkbox', 'Preferred locations', ['North', 'South']],
    ] as const) {
      const fields = result.fields.filter((field) => field.type === type);
      expect(fields).toHaveLength(1);
      expect(fields[0]?.label).toBe(caption);
      expect(fields[0]?.options.map(({ label }) => label)).toEqual(choices);
    }
    expect(result.fields.find(({ type }) => type === 'checkbox')?.options[1]?.disabled).toBe(true);
  });

  it('handles accessible comboboxes, unresolved choices, ARIA groups, and custom backing fields', () => {
    const { result } = createFormScanner().scan(fixture('custom'));
    expect(result.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Preferred team', type: 'multiselect', optionsStatus: 'available' }),
      expect.objectContaining({ label: 'Preferred office', type: 'combobox', optionsStatus: 'deferred' }),
      expect.objectContaining({ label: 'Start preference', type: 'radio' }),
      expect.objectContaining({ label: 'Preferred shifts', type: 'checkbox' }),
      expect.objectContaining({ label: 'Interview date', type: 'date' }),
    ]));
    expect(result.fields.filter(({ type }) => type === 'file')).toHaveLength(1);
    expect(result.fields.some(({ label, tagName }) => label === 'backing team' || tagName === 'ul')).toBe(false);
  });

  it('keeps repeated sections distinct and associates the dates within each section', () => {
    const { result } = createFormScanner().scan(fixture('workday'));
    const repetitions = result.sections.filter(({ label }) => label === 'Work Experience');
    expect(repetitions).toHaveLength(2);
    expect(new Set(repetitions.map(({ id }) => id)).size).toBe(2);
    const ranges = repetitions.map(({ id }) => result.fields.filter((field) => field.type === 'month' && field.sectionId === id));
    for (const range of ranges) {
      expect(range).toHaveLength(2);
      expect(range[0]?.groupId).toBe(range[1]?.groupId);
    }
    expect(ranges[0]?.[0]?.groupId).not.toBe(ranges[1]?.[0]?.groupId);
  });

  it('retains stable field IDs and emits unique escaped locators', () => {
    const document = fixture('standard');
    const scanner = createFormScanner();
    const first = scanner.scan(document).result.fields;
    const second = scanner.scan(document).result.fields;
    expect(second.map(({ id }) => id)).toEqual(first.map(({ id }) => id));
    const unusual = first.find(({ label }) => label === 'Other link');
    expect(unusual?.locators[0]?.strategy).toBe('id');
    expect(document.querySelector(unusual?.locators[0]?.selector ?? '')?.id).toBe('odd"id');
  });

  it('distinguishes collapsed, hidden and inactive control states without layout emulation', () => {
    const { result } = createFormScanner().scan(fixture('standard'));
    expect(result.fields.find(({ label }) => label === 'Collapsed question')).toMatchObject({ visible: false, visibility: 'collapsed' });
    expect(result.fields.find(({ label }) => label === 'Inactive question')?.visibility).toBe('inactive');
    expect(result.fields.find(({ label }) => label === 'Contact email')?.visibility).toBe('visible');
  });

  it.each(['greenhouse', 'lever', 'ashby', 'workday'] as const)('recognizes a simulated %s embed without relying on the hostname', (name) => {
    const { result } = createFormScanner().scan(fixture(name));
    expect(result.platform).toMatchObject({ id: name, confidence: 'medium' });
    expect(result.application.status).toBe('detected');
  });

  it.each([
    ['https://apply.workable.com/company', 'workable'],
    ['https://jobs.smartrecruiters.com/company', 'smartrecruiters'],
    ['https://careers-example.icims.com/jobs', 'icims'],
    ['https://company.taleo.net/careersection', 'taleo'],
    ['https://www.linkedin.com/jobs/view/1', 'linkedin'],
    ['https://www.linkedin.com/feed/', 'generic'],
    ['https://greenhouse.io.example.invalid/apply', 'generic'],
  ] as const)('checks host boundaries and URL patterns for %s', (url, expected) => {
    expect(detectPlatform(fixture('unrelated', url), []).id).toBe(expected);
  });

  it('rejects unrelated forms and never exports field values or authored metadata', () => {
    const scanner = createFormScanner();
    const unrelated = scanner.scan(fixture('unrelated')).result;
    expect(unrelated.application.status).toBe('none');
    expect(unrelated.fields).toEqual([]);
    const { result } = scanner.scan(fixture('standard', 'https://career.example.invalid/apply?token=PRIVATE_QUERY'));
    expect(result.application).toMatchObject({ title: 'Fixture Engineer', company: 'Fixture Company', url: 'https://career.example.invalid/apply' });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|security_token|csrf_token/);
    expect(result.fields.some(({ label }) => label === 'Widget verification')).toBe(false);
    const copied = sanitizedScanJson(result);
    expect(copied).not.toMatch(/PRIVATE_|Contact email|Fixture Company|example\.invalid|checked|selectedOptionIds/i);
    expect(JSON.parse(copied)).toHaveProperty('counts', result.counts);
  });
});

describe('scanner message guards', () => {
  it('keeps Phase 8 job prose compatible with the Phase 7.2 worker and validates the new response on both hops', () => {
    const document = fixture('greenhouse-scan-contract', 'https://job-boards.greenhouse.io/fixture/jobs/604');
    const session = createScanSession(document, () => {});
    const requestId = crypto.randomUUID();
    const response = session.handle({ type: 'applypilot/scanner-command', action: 'scan', requestId });
    const roundTrip = JSON.parse(JSON.stringify(response));
    expect(isScanCommandReply(roundTrip)).toBe(true);
    expect(roundTrip).toMatchObject({ issue: null, requestId, latest: {
      application: { status: 'detected' }, counts: { total: 4, required: 4 },
      job: { title: { value: 'Fixture Engineer' }, company: { value: 'Fixture Employer' } },
      jobContext: { description: { value: 'Build and maintain internal tools.' }, companyDescription: { value: 'Builds developer tools.' } },
      fields: expect.arrayContaining([expect.objectContaining({ type: 'textarea',
        question: 'Describe a project you owned. Include the problem, the decisions you made, and the results.', constraints: {} })]),
    } });
    const { latest, pageId, auto } = roundTrip;
    // Phase 7.2 validates this closed key set inside job and ignores additional top-level metadata.
    const previousJobKeys = ['title', 'company', 'postingId', 'board', 'location', 'department', 'team',
      'employmentType', 'workplaceType', 'applicationUrl', 'canonicalUrl'];
    const acceptedByPreviousWorker = (job: Record<string, { value: string }>) =>
      Object.entries(job).every(([key, item]) => previousJobKeys.includes(key) && typeof item.value === 'string' && item.value.length <= 600);
    expect(acceptedByPreviousWorker(latest.job)).toBe(true);
    const originalPhase8Job = { ...latest.job, ...latest.jobContext };
    expect(acceptedByPreviousWorker(originalPhase8Job)).toBe(false);
    const originalPhase8Scan = { ...latest, job: originalPhase8Job, jobContext: undefined };
    expect(isScanCommandReply({ ...roundTrip, latest: originalPhase8Scan })).toBe(true);
    expect(buildJobContext(originalPhase8Scan).description).toBe(buildJobContext(latest).description);
    expect(isScanReply({ type: 'applypilot/scanner-reply', requestId, tabId: 5, issue: null, state: { pageId, auto, latest } })).toBe(true);
    expect(isScanCommandReply({ ...roundTrip, latest: { ...latest, jobContext: { title: latest.job.title } } })).toBe(false);
    expect(isScanCommandReply({ ...roundTrip, latest: { ...latest, jobContext: { description: { ...latest.jobContext.description, value: 'a'.repeat(12_001) } } } })).toBe(false);
    expect(isScanCommandEnvelope({ ...roundTrip, executionProtocol: 0, latest: { schemaVersion: -1 } })).toBe(true);
    session.dispose();
  });

  it('keeps the rest of the form when one control and structured job text cannot be read', () => {
    const document = fixture('greenhouse-scan-contract', 'https://job-boards.greenhouse.io/fixture/jobs/604');
    const element = document.getElementById('project')!;
    const attribute = element.getAttribute.bind(element);
    Object.defineProperty(element, 'getAttribute', { value(name: string) {
      if (name === 'maxlength') throw new TypeError('Synthetic broken control');
      return attribute(name);
    } });
    const create = document.createElement.bind(document);
    Object.defineProperty(document, 'createElement', { value(name: string) {
      if (name === 'template') throw new TypeError('Synthetic HTML parsing failure');
      return create(name);
    } });
    const snapshot = createFormScanner().scan(document);
    expect(snapshot.result).toMatchObject({
      counts: { total: 3, required: 3 },
      application: { status: 'detected', title: 'Fixture Engineer' },
      jobContext: { description: { value: 'Visible posting description.', source: 'page-markup' } },
      warnings: expect.arrayContaining([expect.stringContaining('Some job details could not be read'), expect.stringContaining('1 form field could not be read')]),
    });
    expect(snapshot.liveFields.size).toBe(3);
    expect(snapshot.result.fields.map(({ htmlId }) => htmlId)).toEqual(['first_name', 'last_name', 'email']);
  });

  it('requires correlation IDs and validates highlight, automatic mode, and tab parameters', () => {
    const requestId = crypto.randomUUID();
    const request = { type: 'applypilot/scanner-request', tabId: 5, windowId: 2, requestId };
    expect(isScanRequest({ ...request, action: 'automatic', enabled: true })).toBe(true);
    expect(isScanRequest({ ...request, action: 'automatic', enabled: 'true' })).toBe(false);
    expect(isScanRequest({ ...request, action: 'scan', tabId: -1 })).toBe(false);
    expect(isScanCommand({ type: 'applypilot/scanner-command', requestId, action: 'highlight', fieldId: crypto.randomUUID(),
      scanId: crypto.randomUUID(), scroll: true })).toBe(true);
    expect(isScanCommand({ type: 'applypilot/scanner-command', requestId, action: 'highlight', fieldId: 'other', scroll: false })).toBe(false);
  });
});
