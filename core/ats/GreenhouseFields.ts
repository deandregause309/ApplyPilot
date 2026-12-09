import type { AdapterField } from '../../models/ats';
import type { ScannedField } from '../../models/field';
import type { SemanticField } from '../classification/SemanticFieldRegistry';
import { authoredText, cssString, references, rootOf, unique } from '../scanner/DOM';
import type { FieldCandidate } from '../scanner/FieldDetector';
import type { SectionContext } from '../scanner/SectionDetector';

const hints = {
  first_name: 'FIRST_NAME', last_name: 'LAST_NAME', preferred_name: 'PREFERRED_NAME', email: 'EMAIL',
  phone: 'PHONE', location: 'CITY', country: 'COUNTRY', resume: 'RESUME', cover_letter: 'COVER_LETTER',
} as const satisfies Record<string, SemanticField>;

export function documentGroup(element: Element) {
  const group = element.closest('[role="group"][aria-labelledby]');
  if (!group || !element.matches('input[type="file"]') || !element.id) return null;
  return group.getAttribute('aria-labelledby') === 'upload-label-' + element.id ? group : null;
}

export function greenhouseSelect(element: Element) {
  if (!element.matches('input[role="combobox"][aria-autocomplete="list"]') || !element.id) return null;
  const shell = element.closest('.select-shell,.select__container');
  const prefix = 'react-select-' + element.id;
  const liveRegion = rootOf(element).getElementById(prefix + '-live-region');
  return shell && liveRegion && shell.contains(liveRegion) &&
    unique(rootOf(element), '[id=' + cssString(element.id) + ']', element) ? { shell, prefix } : null;
}

export function greenhouseSection(element: Element): SectionContext | null {
  const record = element.closest('.education--form');
  if (!record?.parentElement?.matches('.education--container') ||
    !/^(?:school|degree|discipline|(?:start|end)-(?:month|year))--\d+$/.test(element.id)) return null;
  return { element: record, label: 'Education' };
}

export function enhanceGreenhouseField(field: ScannedField, candidate: FieldCandidate) {
  const { element, backing } = candidate;
  const raw = element.id || backing?.id || field.name || '';
  const id = raw === 'candidate-location' ? 'location' : raw === 'preferred_first_name' ? 'preferred_name' : raw;
  const data: AdapterField = { id: 'greenhouse' };
  if (greenhouseSection(element)) data.record = 'education';
  if (Object.hasOwn(hints, id) && (id !== 'location' || raw === 'candidate-location')) data.hint = id as keyof typeof hints;
  if (element.matches('select[autocomplete="tel-country-code"],[role="combobox"][autocomplete="tel-country-code"]')) {
    data.control = 'calling-code';
  } else if (field.type === 'combobox') {
    if (id === 'location') data.control = 'search-location';
    else if (id === 'country' && pairedCode(element.closest('fieldset')?.querySelector('input[id="phone"][type="tel"]')) === element) data.control = 'calling-code';
    else if (greenhouseSelect(element)) data.control = 'associated-combobox';
  }
  if (id === 'phone' && field.type === 'tel' && pairedCode(element)) data.control = 'telephone';
  if (field.type === 'file') {
    const control = backing ?? element;
    const group = documentGroup(control) ?? element;
    const max = Number(control.getAttribute('data-max-file-size') ?? group.getAttribute('data-max-file-size'));
    data.document = { category: id === 'resume' ? 'resume' : id === 'cover_letter' ? 'cover-letter' : 'attachment',
      attached: field.hasValue, ...(Number.isSafeInteger(max) && max > 0 ? { maxBytes: max } : {}) };
  }
  const section = field.section ?? '';
  if (/^(?:resume|cover_letter)[_-]text$/.test(raw) ||
    /\b(?:voluntary self.identification|voluntary demographics?|equal employment opportunity|privacy (?:notice|policy|consent))\b/i.test(section)) data.manual = true;
  field.adapter = data;
  if (greenhouseSelect(element)) {
    field.hasValue = selectedGreenhouseValue(element) !== null;
    if (field.optionsStatus === 'unresolved') {
      field.optionsStatus = 'deferred';
      field.warnings = field.warnings.filter((warning) => warning !== 'Options are not present in the DOM.');
    }
  }
  if (field.visible && (hasGreenhouseError(element) ||
    (field.hasValue && 'validity' in element && !(element as HTMLInputElement).validity?.valid))) data.invalid = true;
}

export function pairedCode(phone: Element | null | undefined) {
  const choices = phone?.closest('fieldset')?.querySelectorAll(
    'input[id="country"][role="combobox"],select[autocomplete="tel-country-code"],[role="combobox"][autocomplete="tel-country-code"]',
  );
  const control = choices?.length === 1 ? choices[0] : null;
  return control && (greenhouseSelect(control) || control.getAttribute('autocomplete') === 'tel-country-code') ? control : null;
}

export function greenhouseClassification(field: ScannedField): SemanticField | undefined {
  const data = field.adapter;
  if (data?.control === 'calling-code') return 'PHONE_COUNTRY_CODE';
  if (data?.id === 'greenhouse' && /\beducation\b/i.test(field.section ?? '') && /^discipline$/i.test(field.label ?? '')) return 'FIELD_OF_STUDY';
  if (data?.record === 'education') {
    const dates = { 'start-year': 'EDUCATION_START_YEAR', 'start-month': 'EDUCATION_START_MONTH',
      'end-year': 'EDUCATION_END_YEAR', 'end-month': 'EDUCATION_END_MONTH' } as const;
    const key = field.htmlId?.split('--')[0];
    if (key && Object.hasOwn(dates, key)) return dates[key as keyof typeof dates];
  }
  return data?.hint && hints[data.hint];
}

export function selectedGreenhouseValue(element: Element) {
  const control = greenhouseSelect(element);
  if (!control) return null;
  const values = control.shell.querySelectorAll('.select__single-value');
  return values.length === 1 ? authoredText(values[0] ?? null) : null;
}

export function hasGreenhouseError(element: Element) {
  return element.getAttribute('aria-invalid') === 'true' ||
    references(element, 'aria-errormessage').some((node) =>
      Boolean(node.getClientRects?.().length) && !node.closest('[hidden],[aria-hidden="true"]') && Boolean(authoredText(node)));
}
