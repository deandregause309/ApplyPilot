import type { FieldOption } from '../../models/field';
import { matchOptions } from '../classification/OptionMatcher';
import { normalizeText } from '../classification/TextNormalizer';
import type { ATSAdapter } from './ATSAdapter';

export function callingCode(value: string) {
  return /(?:^|[^\w])\+([1-9]\d{0,2})(?!\d)/.exec(value)?.[1] ?? (/^[1-9]\d{0,2}$/.test(value) ? value : null);
}

export function matchCallingCode(options: FieldOption[], answer: string) {
  const code = callingCode(answer);
  if (!code) return undefined;
  const exact = matchOptions(options, answer, 'PHONE_COUNTRY_CODE', '', false).ids[0];
  // For a code alone, a displayed country name that happens to normalize to an
  // exact match may still share the code with other countries.
  if (!/^\+?\d+$/.test(answer.trim())) return exact;
  const matching = options.filter(({ label, value, disabled }) =>
    !disabled && (callingCode(label ?? '') ?? callingCode(value ?? '')) === code);
  return matching.length === 1 ? matching[0]?.id : undefined;
}

const singleOption = (label: string): FieldOption[] => [{ id: 'match', label, value: null, disabled: false, locator: null, selected: null }];

export function matchLocation(options: FieldOption[], answer: string) {
  const desired = answer.split(',').map((part) => part.trim()).filter(Boolean);
  if (desired.length < 2) return undefined;
  const matches = options.filter(({ label, disabled }) => {
    if (disabled || !label) return false;
    const parts = label.split(',').map((part) => part.trim());
    if (parts.length !== desired.length || normalizeText(parts[0]) !== normalizeText(desired[0])) return false;
    return desired.slice(1).every((value, index) => {
      const part = parts[index + 1] ?? '';
      const country = desired.length === 3 ? desired[2] ?? '' : '';
      const semantic = index === 0 && desired.length === 3 ? 'STATE' : 'COUNTRY';
      return matchOptions(singleOption(part), value, semantic, country, false).ids.length === 1;
    });
  });
  return matches.length === 1 ? matches[0]?.id : undefined;
}

export const matchGreenhouseOptions: NonNullable<ATSAdapter['matchOptions']> = (field, answer) => {
  const control = field.adapter?.control;
  if (typeof answer !== 'string' || control !== 'calling-code' && control !== 'search-location') return null;
  const match = control === 'calling-code' ? matchCallingCode : matchLocation;
  const id = match(field.options, answer);
  return id ? { ids: [id], confidence: 1, reason: null } : {
    ids: [], confidence: null, reason: 'No unique option matches. Choose the correct option on the form.',
  };
};
