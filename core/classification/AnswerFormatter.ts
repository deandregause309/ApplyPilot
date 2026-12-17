import type { AnswerValue } from '../../models/classification';
import type { ScannedField } from '../../models/field';
import type { ApplicantProfile } from '../../models/profile';
import { semanticFields, type SemanticField } from './SemanticFieldRegistry';
import { normalizeText } from './TextNormalizer';
import { isMultiline, normalizeMultiline, validateFreeText } from './FreeText';

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const optionTypes = new Set(['select', 'radio', 'listbox', 'combobox', 'multiselect']);
export const usesOptions = (field: ScannedField) => optionTypes.has(field.type) || (field.type === 'checkbox' && field.options.length > 0);

export interface FormatResult { value: string | null; warning?: string; review?: string }

function dateFormat(value: string, field: ScannedField): FormatResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return { value: null, warning: 'A complete date is required.' };
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return { value: null, warning: 'Enter a valid calendar date.' };
  const [year, month, day] = value.split('-');
  if (field.type === 'date') return { value };
  if (field.type === 'month') return { value: year + '-' + month };
  const hint = [field.placeholder, field.label, field.accessibleDescription].join(' ').toLowerCase();
  if (/\bmm\s*\/\s*dd\s*\/\s*yyyy\b/.test(hint)) return { value: month + '/' + day + '/' + year };
  if (/\bdd\s*\/\s*mm\s*\/\s*yyyy\b/.test(hint)) return { value: day + '/' + month + '/' + year };
  if (/\byyyy\s*-\s*mm\s*-\s*dd\b/.test(hint)) return { value };
  if (/\byyyy\s*-\s*mm\b(?!\s*-)/.test(hint)) return { value: year + '-' + month };
  return { value, review: 'The page did not specify a text date format. Confirm the format before using the ISO preview.' };
}

function phoneFormat(value: string, field: ScannedField, profile: ApplicantProfile | null, semantic: SemanticField): FormatResult {
  const entered = value.trim();
  if (semantic === 'PHONE_COUNTRY_CODE') {
    if (!/^\+?[1-9]\d{0,2}$/.test(entered)) return { value: null, warning: 'Enter a valid calling code.' };
    return { value: entered };
  }
  if (!/^\+?[\d ().-]+$/.test(entered) || entered.replace(/\D/g, '').length < 4) {
    return { value: null, warning: 'Enter a valid phone number with any extension stored separately.' };
  }
  const requirements = normalizeText([field.label, field.question, field.autocomplete, field.placeholder].join(' '));
  const code = profile?.personal.countryCallingCode.replace(/\D/g, '') ?? '';
  if (/\b(international|e 164|e164|with country code)\b/.test(requirements)) {
    if (entered.startsWith('+')) return { value: '+' + entered.replace(/\D/g, '') };
    if (entered.startsWith('00')) return { value: '+' + entered.replace(/\D/g, '').slice(2) };
    if (!code || entered.startsWith('0')) return { value: entered, review: 'Confirm the international number, including how the local prefix should be handled.' };
    return { value: '+' + code + entered.replace(/\D/g, '') };
  }
  if (/\b(national|without country code|local phone)\b/.test(requirements) && entered.startsWith('+')) {
    const digits = entered.replace(/\D/g, '');
    return code && digits.startsWith(code) ? { value: digits.slice(code.length), review: 'Confirm whether a national trunk prefix is needed.' } :
      { value: entered, review: 'Confirm the local number without its country calling code.' };
  }
  return { value: entered };
}

function salaryWarning(field: ScannedField, profile: ApplicantProfile | null) {
  const context = normalizeText([field.label, field.question, field.placeholder, field.accessibleDescription].join(' '));
  const currency = /\b(usd|cad|eur|gbp|aud|inr|jpy|chf|brl|mxn|sgd|nzd|zar|aed|cny)\b/.exec(context)?.[1];
  const period = /\b(annual|annually|yearly|per year)\b/.test(context) ? 'yearly' : /\b(hourly|per hour)\b/.test(context) ? 'hourly' :
    /\b(monthly|per month)\b/.test(context) ? 'monthly' : /\b(weekly|per week)\b/.test(context) ? 'weekly' : null;
  if (currency && currency !== normalizeText(profile?.jobPreferences.salaryCurrency)) return 'The requested currency differs from the saved currency or is missing.';
  if (period && period !== normalizeText(profile?.jobPreferences.salaryPeriod)) return 'The requested pay period differs from the saved period or is missing.';
  if (/[€£$]/.test([field.label, field.question, field.placeholder].join(' ')) && !currency) return 'Confirm the currency represented by the page’s symbol.';
  return undefined;
}

// A common native email constraint. The repeated group starts with a literal
// dot and each label is bounded, so it does not need arbitrary regex support.
const emailDomainLabel = '[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?';
const emailLocalPart = "[a-zA-Z0-9.#$%&'*+\\/=?^_`{|}~][a-zA-Z0-9.!#$%&'*+\\/=?^_`{|}~-]*";
const emailAddressPattern = `${emailLocalPart}@${emailDomainLabel}(?:\\.${emailDomainLabel})*`;

function validatePattern(text: string, pattern: string, nativeEmail: boolean) {
  // Only run bounded, linear patterns supplied by a web page. Complex patterns
  // require review instead of executing arbitrary expressions on the UI thread.
  const linear = /^(?:\^)?(?:\\d|\\w|\[[a-zA-Z0-9 \-+().]+\]|[A-Za-z0-9])(?:[+*?]|\{\d{1,3}(?:,\d{0,3})?\})?(?:\$)?$/;
  if (!linear.test(pattern) && !(nativeEmail && pattern === emailAddressPattern)) return 'Review the page’s custom text pattern.';
  try {
    return new RegExp('^(?:' + pattern + ')$', 'u').test(text) ? null : 'The answer does not match the page’s text pattern.';
  } catch {
    return 'Review the page’s invalid text pattern.';
  }
}

export function formatAnswer(raw: AnswerValue, field: ScannedField, semantic: SemanticField, profile: ApplicantProfile | null, manual = false): FormatResult {
  if (isMultiline(field) && typeof raw === 'string') {
    const value = normalizeMultiline(raw);
    const warning = validateFreeText(value, field.constraints);
    return warning ? { value: null, warning } : { value };
  }
  let value = Array.isArray(raw) ? raw.join(', ') : typeof raw === 'boolean' ? raw ? 'Yes' : 'No' : String(raw).trim();
  let review: string | undefined;
  const format = semanticFields[semantic].format;
  if (!value) return { value: null, warning: 'The proposed answer is empty.' };
  if (usesOptions(field)) {
    if (!manual && semantic.startsWith('EXPECTED_SALARY')) review = salaryWarning(field, profile);
    return { value, review };
  }
  if (format === 'date' || ['date', 'month'].includes(field.type)) {
    if (manual && /^(\d{4}-\d{2}|\d{2}\/\d{2}\/\d{4})$/.test(value) && !['date', 'month'].includes(field.type)) {
      review = 'Confirm the manually entered date format.';
    } else if (manual && field.type === 'month' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
      // A native month control needs a year and month, with no invented day.
    } else {
      const formatted = dateFormat(value, field);
      if (!formatted.value) return formatted;
      value = formatted.value;
      review = formatted.review;
    }
  }
  if (format === 'phone' || field.type === 'tel') {
    const formatted = phoneFormat(value, field, manual ? null : profile, semantic);
    if (!formatted.value) return formatted;
    value = formatted.value;
    review = formatted.review;
  }
  if (semantic.endsWith('_MONTH') && !manual && field.type !== 'number') value = months[Number(raw) - 1] ?? value;
  if (format === 'email' || field.type === 'email') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { value: null, warning: 'Enter a valid email address.' };
  }
  if (format === 'url' || field.type === 'url') {
    try {
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported URL');
      if (field.adapter?.id !== 'lever') value = url.href;
    } catch { return { value: null, warning: 'Enter an HTTP or HTTPS URL without credentials.' }; }
  }
  if (!manual && semantic.startsWith('EXPECTED_SALARY')) review = salaryWarning(field, profile) ?? review;
  const c = field.constraints;
  if (field.type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number)) return { value: null, warning: 'This control needs a single number.' };
    if ((c.min && number < Number(c.min)) || (c.max && number > Number(c.max))) return { value: null, warning: 'The number is outside the field’s range.' };
    const step = c.step === 'any' ? null : Number(c.step ?? 1);
    const offset = number - Number(c.min ?? 0);
    if (step && Math.abs(offset / step - Math.round(offset / step)) > 1e-8) return { value: null, warning: 'The number does not fit the field’s step.' };
  }
  if ((field.type === 'date' || field.type === 'month') && ((c.min && value < c.min) || (c.max && value > c.max))) {
    return { value: null, warning: 'The date is outside the field’s allowed range.' };
  }
  if (c.maxlength && value.length > Number(c.maxlength)) return { value: null, warning: 'The proposed answer is longer than the field allows.' };
  if (c.minlength && value.length < Number(c.minlength)) return { value: null, warning: 'The proposed answer is shorter than the field requires.' };
  if (c.pattern) {
    const pattern = validatePattern(value, c.pattern, field.type === 'email' && field.tagName === 'input');
    if (pattern?.startsWith('The answer')) return { value: null, warning: pattern };
    review = pattern ?? review;
  }
  return { value, review };
}
