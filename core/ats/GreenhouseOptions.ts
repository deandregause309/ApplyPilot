import type { FieldOption } from '../../models/field';
import { matchOptions } from '../classification/OptionMatcher';
import { matchLocation } from '../classification/LocationMatcher';
export { matchLocation } from '../classification/LocationMatcher';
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

export const matchGreenhouseOptions: NonNullable<ATSAdapter['matchOptions']> = (field, answer) => {
  const control = field.adapter?.control;
  if (typeof answer !== 'string' || control !== 'calling-code' && control !== 'search-location') return null;
  const match = control === 'calling-code' ? matchCallingCode : matchLocation;
  const id = match(field.options, answer);
  return id ? { ids: [id], confidence: 1, reason: null } : {
    ids: [], confidence: null, reason: 'No unique option matches. Choose the correct option on the form.',
  };
};
