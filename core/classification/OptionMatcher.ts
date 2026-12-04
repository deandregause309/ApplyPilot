import type { AnswerValue } from '../../models/classification';
import type { FieldOption } from '../../models/field';
import type { SemanticField } from './SemanticFieldRegistry';
import { normalizeText } from './TextNormalizer';

const equivalents = [
  ['united states', 'united states of america', 'usa', 'u s a', 'us', 'u s'],
  ['united kingdom', 'uk', 'u k', 'gb', 'great britain'],
  ['bachelor of science', 'b sc', 'b s', 'bs', 'bsc'],
  ['bachelor of arts', 'b a', 'ba'], ['master of science', 'm sc', 'm s', 'ms', 'msc'],
  ['master of arts', 'm a', 'ma'], ['doctor of philosophy', 'ph d', 'phd'],
  ['master of business administration', 'mba', 'm b a'], ['onsite', 'on site'],
  ['full time', 'fulltime'], ['part time', 'parttime'],
  ['january', 'jan', '01', '1'], ['february', 'feb', '02', '2'], ['march', 'mar', '03', '3'],
  ['april', 'apr', '04', '4'], ['may', '05', '5'], ['june', 'jun', '06', '6'],
  ['july', 'jul', '07', '7'], ['august', 'aug', '08', '8'], ['september', 'sep', 'sept', '09', '9'],
  ['october', 'oct', '10'], ['november', 'nov', '11'], ['december', 'dec', '12'],
];
const stateCodes = Object.fromEntries(
  ('alabama:al|alaska:ak|arizona:az|arkansas:ar|california:ca|colorado:co|connecticut:ct|delaware:de|florida:fl|georgia:ga|hawaii:hi|idaho:id|illinois:il|indiana:in|iowa:ia|kansas:ks|kentucky:ky|louisiana:la|maine:me|maryland:md|massachusetts:ma|michigan:mi|minnesota:mn|mississippi:ms|missouri:mo|montana:mt|nebraska:ne|nevada:nv|new hampshire:nh|new jersey:nj|new mexico:nm|new york:ny|north carolina:nc|north dakota:nd|ohio:oh|oklahoma:ok|oregon:or|pennsylvania:pa|rhode island:ri|south carolina:sc|south dakota:sd|tennessee:tn|texas:tx|utah:ut|vermont:vt|virginia:va|washington:wa|west virginia:wv|wisconsin:wi|wyoming:wy|district of columbia:dc')
    .split('|').map((item) => item.split(':')),
);

const affirmative = new Set(['yes', 'true', 'y']);
const negative = new Set(['no', 'false', 'n']);

function aliasMatch(left: string, right: string, semantic: SemanticField, country: string) {
  if (semantic === 'STATE' && equivalents[0]?.includes(normalizeText(country))) {
    if (stateCodes[left] === right || stateCodes[right] === left) return true;
  }
  if (semantic === 'COUNTRY') return equivalents.slice(0, 2).some((group) => group.includes(left) && group.includes(right));
  if (semantic === 'EDUCATION_DEGREE') return equivalents.slice(2, 8).some((group) => group.includes(left) && group.includes(right));
  if (semantic.endsWith('_MONTH')) return equivalents.slice(11).some((group) => group.includes(left) && group.includes(right));
  if (semantic === 'EMPLOYMENT_TYPE' || semantic === 'DESIRED_EMPLOYMENT_TYPE' || semantic === 'PREFERRED_WORK_ARRANGEMENT') {
    return equivalents.slice(8, 11).some((group) => group.includes(left) && group.includes(right));
  }
  return false;
}

function score(option: FieldOption, input: string | number | boolean, semantic: SemanticField, country: string) {
  const label = normalizeText(option.label);
  const value = normalizeText(option.value);
  if (option.disabled || /^(?:select|choose|please select|please choose)(?: an?)?(?: one| option| value)?$|^not specified$/.test(label) ||
    (!label && !value)) return 0;
  if (typeof input === 'boolean') {
    const opposite = input ? negative : affirmative;
    if (opposite.has(label.split(' ')[0] ?? '')) return 0;
    const expected = input ? affirmative : negative;
    return expected.has(label) || expected.has(value) ? 1 : expected.has(label.split(' ')[0] ?? '') ? 0.92 : 0;
  }
  const string = String(input).trim();
  if (option.label === string || option.value === string) return 1;
  const normalized = normalizeText(string);
  if (label === normalized || value === normalized) return 0.97;
  if (aliasMatch(normalized, label, semantic, country) || aliasMatch(normalized, value, semantic, country)) return 0.92;
  return 0;
}

export function matchOptions(options: FieldOption[], answer: AnswerValue, semantic: SemanticField, country: string, multiple: boolean) {
  if (!options.length) return { ids: [], confidence: null, reason: 'Options are not available in the current scan.' };
  const values = Array.isArray(answer) ? answer : [answer];
  if (!values.length || (!multiple && values.length !== 1)) {
    return { ids: [], confidence: null, reason: 'This field needs one explicit choice.' };
  }
  const ids: string[] = [];
  let confidence = 1;
  for (const value of values) {
    const ranked = options.map((option) => ({ id: option.id, score: score(option, value, semantic, country) }))
      .filter((option) => option.score > 0).sort((left, right) => right.score - left.score);
    const best = ranked[0];
    if (!best || ranked[1]?.score === best.score || ids.includes(best.id)) {
      return { ids: [], confidence: null, reason: best ? 'More than one interpretation fits the available choices.' : 'No enabled option matches the proposed answer.' };
    }
    ids.push(best.id);
    confidence = Math.min(confidence, best.score);
  }
  return { ids, confidence, reason: null };
}
