import type { FieldOption } from '../../models/field';
import { matchOptions } from './OptionMatcher';
import { normalizeText } from './TextNormalizer';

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
