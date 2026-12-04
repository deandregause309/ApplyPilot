import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { isScanCommand, isScanRequest } from '../../lib/messaging/scanner';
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
      expect.objectContaining({ label: 'Preferred office', type: 'combobox', optionsStatus: 'unresolved' }),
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
