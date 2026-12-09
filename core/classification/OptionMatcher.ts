import type { AnswerValue } from '../../models/classification';
import type { FieldOption } from '../../models/field';
import { placeholderLabel } from '../scanner/Dropdown';
import type { SemanticField } from './SemanticFieldRegistry';
import { normalizeText } from './TextNormalizer';

const countryAliases: Record<string, readonly string[]> = {
  US: ['united states of america', 'usa', 'u s a', 'u s'], GB: ['uk', 'u k', 'great britain', 'united kingdom of great britain and northern ireland'],
  CA: ['can'], AU: ['aus'], NZ: ['nzl'], DE: ['deu', 'federal republic of germany'],
  FR: ['fra'], IN: ['ind'], BR: ['bra'], MX: ['mex'], JP: ['jpn'], KR: ['kor', 'republic of korea', 'south korea'],
  SG: ['sgp'], NL: ['nld', 'the netherlands'], IE: ['irl'], ES: ['esp'], IT: ['ita'], CH: ['che'],
};
let countryCodes: Map<string, string> | undefined;
export function countryCode(value: string | null) {
  if (!countryCodes) {
    countryCodes = new Map();
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    for (let first = 65; first <= 90; first++) for (let second = 65; second <= 90; second++) {
      const code = String.fromCharCode(first, second);
      const name = names.of(code);
      if (!name || name === 'Unknown Region') continue;
      for (const alias of [code, name, ...countryAliases[code] ?? []]) countryCodes.set(normalizeText(alias), code);
    }
  }
  return countryCodes.get(normalizeText(value));
}

const regionCodes = (entries: string) => new Map(entries.split('|').flatMap((entry) => {
  const [name, code] = entry.split(':') as [string, string];
  return [[name, code], [code, code]];
}));
const regions = new Map([
  ['US', regionCodes('alabama:al|alaska:ak|arizona:az|arkansas:ar|california:ca|colorado:co|connecticut:ct|delaware:de|florida:fl|georgia:ga|hawaii:hi|idaho:id|illinois:il|indiana:in|iowa:ia|kansas:ks|kentucky:ky|louisiana:la|maine:me|maryland:md|massachusetts:ma|michigan:mi|minnesota:mn|mississippi:ms|missouri:mo|montana:mt|nebraska:ne|nevada:nv|new hampshire:nh|new jersey:nj|new mexico:nm|new york:ny|north carolina:nc|north dakota:nd|ohio:oh|oklahoma:ok|oregon:or|pennsylvania:pa|rhode island:ri|south carolina:sc|south dakota:sd|tennessee:tn|texas:tx|utah:ut|vermont:vt|virginia:va|washington:wa|west virginia:wv|wisconsin:wi|wyoming:wy|district of columbia:dc|washington dc:dc')],
  ['CA', regionCodes('alberta:ab|british columbia:bc|manitoba:mb|new brunswick:nb|newfoundland and labrador:nl|northwest territories:nt|nova scotia:ns|nunavut:nu|ontario:on|prince edward island:pe|quebec:qc|saskatchewan:sk|yukon:yt')],
  ['AU', regionCodes('australian capital territory:act|new south wales:nsw|northern territory:nt|queensland:qld|south australia:sa|tasmania:tas|victoria:vic|western australia:wa')],
]);
function region(value: string | null, country: string) {
  const code = countryCode(country);
  const normalized = normalizeText(value);
  if (!code) return;
  return regions.get(code)?.get(normalized.replace(new RegExp('^' + code.toLowerCase() + ' '), ''));
}

function regionCountry(value: string | null) {
  const prefix = /^([a-z]{2})-[a-z0-9]{1,3}$/i.exec(value?.trim() ?? '')?.[1];
  return prefix ? countryCode(prefix) : undefined;
}

const degreeLevels = [
  ['high school', 'high school diploma', 'secondary school', 'secondary education'],
  ['associate', 'associate degree', 'associates degree', 'associate s degree'],
  ['bachelor', 'bachelors', 'bachelors degree', 'bachelor s degree', 'bachelor degree'],
  ['master', 'masters', 'masters degree', 'master s degree', 'master degree'],
  ['doctorate', 'doctoral degree', 'doctoral'],
];
const degrees = [
  { level: 2, names: ['bachelor of science', 'b sc', 'b s', 'bs', 'bsc'] },
  { level: 2, names: ['bachelor of arts', 'b a', 'ba'] },
  { level: 3, names: ['master of science', 'm sc', 'm s', 'ms', 'msc'] },
  { level: 3, names: ['master of arts', 'm a', 'ma'] },
  { level: 3, names: ['master of business administration', 'mba', 'm b a'] },
  { level: 4, names: ['doctor of philosophy', 'ph d', 'phd'] },
];
export function degreeRank(value: string) {
  const label = normalizeText(value);
  return degrees.find(({ names }) => names.includes(label))?.level ?? degreeLevels.findIndex((names) => names.includes(label));
}
const variants = [['onsite', 'on site'], ['full time', 'fulltime'], ['part time', 'parttime']];
const months = [['january', 'jan'], ['february', 'feb'], ['march', 'mar'], ['april', 'apr'], ['may'], ['june', 'jun'],
  ['july', 'jul'], ['august', 'aug'], ['september', 'sep', 'sept'], ['october', 'oct'], ['november', 'nov'], ['december', 'dec']]
  .map((names, index) => [...names, String(index + 1), String(index + 1).padStart(2, '0')]);

function equivalent(left: string | null, right: string | null, semantic: SemanticField, country: string) {
  const a = normalizeText(left), b = normalizeText(right);
  if (!a || !b) return false;
  if (semantic === 'COUNTRY') return Boolean(countryCode(left) && countryCode(left) === countryCode(right));
  if (semantic === 'STATE') return Boolean(region(left, country) && region(left, country) === region(right, country));
  if (semantic === 'EDUCATION_DEGREE') return degrees.some(({ names }) => names.includes(a) && names.includes(b)) ||
    degreeLevels.some((group) => group.includes(a) && group.includes(b));
  if (semantic.endsWith('_MONTH')) return months.some((group) => group.includes(a) && group.includes(b));
  if (['EMPLOYMENT_TYPE', 'DESIRED_EMPLOYMENT_TYPE', 'PREFERRED_WORK_ARRANGEMENT'].includes(semantic)) {
    return variants.some((group) => group.includes(a) && group.includes(b));
  }
  return false;
}

function rangeIncludes(label: string, value: number) {
  const text = label.toLowerCase().trim().replace(/\s*(?:years?|yrs?)(?: of (?:professional )?experience)?\.?$/u, '').trim();
  const range = /^(\d+(?:\.\d+)?)\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?)$/.exec(text);
  if (range) return value >= Number(range[1]) && value <= Number(range[2]);
  const more = /^(\d+(?:\.\d+)?)\s*\+$/.exec(text) ?? /^(?:at least|>=|≥)\s*(\d+(?:\.\d+)?)$/.exec(text);
  if (more) return value >= Number(more[1]);
  const edge = /^(under|less than|<|more than|over|>|up to|<=|≤)\s*(\d+(?:\.\d+)?)$/.exec(text);
  if (!edge) return false;
  const limit = Number(edge[2]);
  if (['under', 'less than', '<'].includes(edge[1]!)) return value < limit;
  if (['more than', 'over', '>'].includes(edge[1]!)) return value > limit;
  return value <= limit;
}

const normalizeChoice = (value: string | null) => (value ?? '').normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/gu, ' ').trim();
export type OptionMatchType = 'value' | 'label' | 'normalized' | 'alias' | 'context' | 'similar' | 'ambiguous' | 'none';
export interface OptionMatch {
  ids: string[];
  confidence: number | null;
  reason: string | null;
  type?: OptionMatchType;
  eligible?: boolean;
  suggestions?: string[];
  unmatched?: number;
}
const ranks = { value: 1, label: 0.99, normalized: 0.97, alias: 0.92, context: 0.9 } as const;
const affirmative = new Set(['yes', 'true', 'y']), negative = new Set(['no', 'false', 'n']);

function score(option: FieldOption, input: string | number | boolean, semantic: SemanticField, country: string): keyof typeof ranks | undefined {
  const label = normalizeChoice(option.label), value = normalizeChoice(option.value);
  if (option.disabled || option.placeholder || placeholderLabel(option.label) || label === 'not specified' || (!label && !value)) return;
  if (typeof input === 'boolean') {
    const opposite = input ? negative : affirmative, expected = input ? affirmative : negative;
    return opposite.has(label.split(' ')[0] ?? '') ? undefined :
      expected.has(label) || expected.has(value) ? 'label' : expected.has(label.split(' ')[0] ?? '') ? 'alias' : undefined;
  }
  const string = String(input).trim();
  const normalized = normalizeChoice(string);
  if (semantic === 'STATE') {
    const context = countryCode(country);
    const codes = [string, option.value, option.label].map(regionCountry).filter(Boolean);
    if (codes.some((code) => code !== context)) return;
    if (/^[a-z]{2,3}$/i.test(normalized) && !region(input.toString(), country)) return;
    if (region(string, country) && region(option.label, country) && region(string, country) !== region(option.label, country)) return;
  }
  if (semantic === 'COUNTRY' && countryCode(string) && countryCode(option.label) && countryCode(string) !== countryCode(option.label)) return;
  if (['YEARS_OF_EXPERIENCE', 'RELEVANT_EXPERIENCE'].includes(semantic) && typeof input === 'number') {
    const years = /^(\d+(?:\.\d+)?)(?:\s*(?:years?|yrs?))?$/.exec(label);
    return years && Number(years[1]) === input || rangeIncludes(label, input) ? 'context' : undefined;
  }
  if (option.value === string) return 'value';
  if (option.label === string) return 'label';
  if (label === normalized || value === normalized) return 'normalized';
  if (equivalent(string, option.label, semantic, country) || equivalent(string, option.value, semantic, country)) return 'alias';
  if (semantic === 'EDUCATION_DEGREE' && degreeLevels[degreeRank(string)]?.includes(normalizeText(option.label))) return 'context';
}

export function matchOptions(options: FieldOption[], answer: AnswerValue, semantic: SemanticField, country: string, multiple: boolean,
  allowPartial = false): OptionMatch {
  const values = Array.isArray(answer) ? [...new Set(answer)] : [answer];
  if (!options.length || !values.length || !multiple && values.length !== 1) return { ids: [], confidence: null, type: 'none', eligible: false,
    reason: options.length ? 'This field needs one explicit choice.' : 'Options are not available in the current scan.' };
  const ids = new Set<string>();
  const suggestions = new Set<string>();
  let worst: keyof typeof ranks = 'value', missing = 0;
  for (const value of values) {
    const ranked = options.flatMap((option) => {
      const type = score(option, value, semantic, country);
      return type ? [{ id: option.id, type, score: ranks[type] }] : [];
    }).sort((left, right) => right.score - left.score);
    const best = ranked[0];
    if (best && ranked[1]?.score === best.score) return { ids: [], confidence: null, reason: 'More than one option matches. Choose the intended option on the website.',
      type: 'ambiguous', eligible: false, suggestions: ranked.filter(({ score }) => score === best.score).slice(0, 5).map(({ id }) => id) };
    if (!best) {
      missing++;
      const needle = normalizeChoice(String(value));
      if (needle.length >= 4) for (const option of options) {
        const label = normalizeChoice(option.label);
        if (!option.disabled && !option.placeholder && label.length >= 4 && (label.includes(needle) || needle.includes(label))) suggestions.add(option.id);
      }
      continue;
    }
    ids.add(best.id);
    if (best.score < ranks[worst]) worst = best.type;
  }
  if (missing && (!allowPartial || !ids.size)) return { ids: [], confidence: null, reason: 'No enabled option reliably matches the proposed answer.',
    type: suggestions.size ? 'similar' : 'none', eligible: false, suggestions: [...suggestions].slice(0, 5) };
  return { ids: [...ids], confidence: ranks[worst], reason: null, type: worst, eligible: true, unmatched: missing };
}
