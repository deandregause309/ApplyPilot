import type { AnalysisSettings, ApprovedMapping, Candidate, Classification, Strategy } from '../../models/classification';
import type { ScannedField } from '../../models/field';
import { attachmentCategory } from '../documents/Attachment';
import type { Platform } from '../../models/platform';
import { adapterFor } from '../ats/AdapterRegistry';
import { aliases, autocompleteFields, contextAliases, contextOf, referenceContext, restrictedQuestion } from './AliasRegistry';
import { semanticFields, semanticIds, type SemanticField } from './SemanticFieldRegistry';
import { includesPhrase, minorTypo, normalizeText } from './TextNormalizer';
import { isMultiline, questionCategory } from './FreeText';

const manualOnly = new Set<SemanticField>(['UNKNOWN', 'UNSUPPORTED', 'CUSTOM_QUESTION']);
const index = new Map<string, SemanticField[]>();
const fuzzyIndex = new Map<number, string[]>();
for (const id of semanticIds) {
  if (manualOnly.has(id)) continue;
  for (const alias of [...aliases[id] ?? [], semanticFields[id].name]) {
    const key = normalizeText(alias);
    const existing = index.get(key) ?? [];
    if (!existing.includes(id)) existing.push(id);
    if (!index.has(key)) {
      const bucket = fuzzyIndex.get(key.length) ?? [];
      bucket.push(key);
      fuzzyIndex.set(key.length, bucket);
    }
    index.set(key, existing);
  }
}

export interface ClassificationContext {
  origin: string | null;
  platform: Platform;
  settings: AnalysisSettings;
  mappings: readonly ApprovedMapping[];
  neighborContext?: string;
  mappingScope?: string;
  company?: string | null;
  applicantContactName?: boolean;
}

const weakLabels = ['unknown', 'attribute', 'placeholder', 'title', 'adjacent', 'heading'];
const ambiguousAliases = new Set(['name', 'company', 'company name', 'title', 'job title', 'position', 'location', 'start date', 'end date', 'employment type', 'address']);
const siblingMeanings: SemanticField[][] = [
  ['FIRST_NAME', 'LEGAL_FIRST_NAME'], ['LAST_NAME', 'LEGAL_LAST_NAME'],
  ['CURRENT_COMPANY', 'EMPLOYMENT_COMPANY'], ['CURRENT_TITLE', 'EMPLOYMENT_TITLE'],
  ['PERSONAL_WEBSITE_URL', 'LINKEDIN_URL', 'GITHUB_URL', 'PORTFOLIO_URL', 'GITLAB_URL', 'PROFESSIONAL_BLOG_URL', 'OTHER_PROFESSIONAL_URL'],
];
const alike = (a: SemanticField, b: SemanticField) => a === b || siblingMeanings.some((set) => set.includes(a) && set.includes(b));
const conflicting = (a: SemanticField, b: SemanticField, aStrategy: Strategy, bStrategy: Strategy) =>
  a !== b && (!alike(a, b) || ![aStrategy, bStrategy].includes('autocomplete'));

function hash(text: string) {
  let value = 2166136261;
  for (const character of text) value = Math.imul(value ^ character.charCodeAt(0), 16777619);
  return (value >>> 0).toString(16).padStart(8, '0');
}

export function fieldIdentity(field: ScannedField, origin: string | null, platform: Platform, scope?: string) {
  const label = normalizeText(field.label || field.question || field.accessibleName);
  const context = normalizeText(field.section);
  const optionLabels = field.options.map((option) => normalizeText(option.label)).sort();
  const locatorHints = field.locators.flatMap((locator) => ['test-attribute', 'label'].includes(locator.strategy) ? [normalizeText(locator.selector)] : []);
  const fingerprint = hash(JSON.stringify([origin, platform, field.type, label, context, normalizeText(field.question),
    normalizeText(field.name), normalizeText(field.htmlId), field.autocomplete, locatorHints, optionLabels, ...(scope ? [scope] : [])]));
  return { origin, platform, label, context, fingerprint, fieldType: field.type };
}

const contextSignal = (text: string) => {
  if (/\blegal work status\b/.test(text) && /\b(?:sponsor|sponsorship)\b/.test(text)) return 'WORK_AUTHORIZATION_DETAILS';
  if (/\b(sponsor|sponsorship)\b/.test(text) && !/\b(sponsor name|scholarship|sponsor company)\b/.test(text)) {
    const now = /\b(now|current|currently|present|at this time|immediately)\b/.test(text);
    const future = /\b(future|later|eventually|in the future)\b/.test(text) || !now && /\bwill you (?:need|require)\b/.test(text);
    if (now && future && /\bor\b/.test(text)) return 'COMBINED_SPONSORSHIP';
    if (now && future) return null;
    if (future) return 'FUTURE_SPONSORSHIP';
    if (now) return 'CURRENT_SPONSORSHIP';
  }
  if (/\b(work authorization|work permit|visa)\b/.test(text) && /\b(details|describe|explain|specify|type)\b/.test(text)) return 'WORK_AUTHORIZATION_DETAILS';
  if (/\b(authorized|authorised|authorization|authorisation|eligible|right|permission)\b/.test(text) &&
    /\b(work|employment)\b/.test(text) &&
    !/\b(sponsorship|any employer|without restriction|permanent resident|work permit type|weekends|night shifts|overtime|holidays|remotely|onsite|full time|part time)\b/.test(text)) return 'WORK_AUTHORIZATION';
  return null;
};

const phrases: [SemanticField, RegExp, RegExp?][] = [
  ['AGE_ELIGIBILITY', /^(?:are you|will you be|will you already be) (?:at least |over |aged |age )?\d{2}(?: years? (?:of age|old)| or older| years? or older)(?:\b|$)/,
    /\b(?:and|not|under|verify|declare|certify)\b/],
  ['WILLING_TO_WORK_OVERTIME', /\b(?:willing|able|available|prepared)\b.*\b(?:work|working) overtime\b/, /\b(?:not|without|weekends|holidays|and)\b/],
  ['YEARS_OF_EXPERIENCE', /^(?:how many )?years of (?:(?:total|professional|work) )?experience(?: do you (?:have|possess))?$|^how many years have you worked professionally$/],
  ['RELEVANT_EXPERIENCE', /\b(?:years?|how long)\b.*\b(?:experience|worked)\b/, /\b(?:required|minimum)\b/],
  ['WILLING_TO_RELOCATE', /\b(willing|prepared|open)\b.*\b(relocate|relocation)\b/, /\b(not|unable)\b/],
  ['WILLING_TO_TRAVEL', /\b(willing|prepared|open)\b.*\b(travel)\b/, /\b(not|unable|percent|percentage)\b/],
  ['EXPECTED_SALARY_MIN', /\b(minimum|lowest)\b.*\b(salary|compensation|pay)\b/],
  ['EXPECTED_SALARY_MAX', /\b(maximum|highest)\b.*\b(salary|compensation|pay)\b/],
  ['EXPECTED_SALARY', /\b(expected|expectations|desired|target)\b.*\b(salary|compensation|pay)\b|\b(salary|compensation)\b.*\b(expectations|expected)\b/, /\b(minimum|maximum|lowest|highest|current|previous|history|currency|period)\b/],
  ['AVAILABLE_START_DATE', /\b(available|availability|earliest|could you)\b.*\b(start|begin|join)\b/],
  ['REFERRAL_SOURCE', /\b(hear|learn|find)\b.*\b(job|role|opening|position|opportunity|about us)\b/],
  ['RESUME', /\b(upload|attach)\b.*\b(resume|cv)\b/, /\b(cover letter|or)\b/],
  ['COVER_LETTER', /\b(upload|attach)\b.*\bcover letter\b/, /\b(resume|cv|or)\b/],
];

function baseResult(field: ScannedField, identity: ReturnType<typeof fieldIdentity>, semantic: SemanticField, score: number,
  strategy: Strategy, candidates: Candidate[], explanation: string, ambiguous: boolean, warnings: string[]): Classification {
  const def = semanticFields[semantic];
  const margin = candidates.length > 1 ? Math.max(0, candidates[0]!.score - candidates[1]!.score) : score;
  const category = semantic === 'CUSTOM_QUESTION' && isMultiline(field) ? questionCategory(field.question ?? field.label) : def.category;
  return { ...identity, fieldId: field.id, scanId: field.scanId, semantic, category, confidence: score,
    strategy, candidates, evidence: candidates[0]?.evidence ?? [], explanation, mapping: def.mapping,
    ambiguous, margin: Math.round(margin * 100) / 100, sensitive: def.sensitive, review: def.review || ambiguous || strategy === 'fuzzy', warnings };
}

export function classifyField(field: ScannedField, context: ClassificationContext): Classification {
  const identity = fieldIdentity(field, context.origin, context.platform, context.mappingScope);
  if (field.type === 'file') {
    const category = attachmentCategory(field);
    const semantic = category === 'RESUME' ? 'RESUME_UPLOAD' : category === 'COVER_LETTER' ? 'COVER_LETTER_UPLOAD' :
      /\b(?:document|certificate|passport|transcript|portfolio|identity)\b/.test(identity.label) ? 'OTHER_DOCUMENT_UPLOAD' : 'UNKNOWN_FILE_UPLOAD';
    return baseResult(field, identity, semantic, category ? 0.96 : 0, category ? 'exact' : 'unresolved', [],
      category ? 'The document label identifies the attachment.' : 'This document requires manual attachment.', false, []);
  }
  const question = normalizeText(field.question);
  const accessibleName = normalizeText(field.accessibleName);
  const hints = [normalizeText(field.name), normalizeText(field.htmlId)];
  const authored = [question, identity.label, accessibleName].filter(Boolean);
  const full = [...authored, ...hints, identity.context, normalizeText(field.autocomplete),
    ...(isMultiline(field) ? [normalizeText(field.accessibleDescription), normalizeText(field.instructions), normalizeText(field.placeholder)] : [])].join(' ');
  const explicitKind = contextOf(field.section);
  const sectionKind = explicitKind === 'general' ? contextOf(context.neighborContext ?? null) : explicitKind;
  const hardBlock = restrictedQuestion(full) ?? (field.adapter?.manual ? 'UNSUPPORTED' : null);
  if (hardBlock || field.type === 'unsupported') {
    return baseResult(field, identity, hardBlock ?? 'UNSUPPORTED', 0.96, 'context', [],
      'This field needs an applicant decision outside the automatic suggestions.', false, ['Protected question or unsupported control.']);
  }
  if (referenceContext.test(full)) {
    return baseResult(field, identity, 'UNKNOWN', 0, 'unresolved', [],
      'This field may describe someone other than the applicant.', true, ['Applicant profile values are excluded in reference contexts.']);
  }

  const candidates = new Map<SemanticField, Candidate>();
  const add = (semantic: SemanticField, score: number, strategy: Strategy, evidence: string) => {
    if (!semanticFields[semantic].types.includes(field.type)) return;
    const prior = candidates.get(semantic);
    if (prior && prior.score >= score) {
      if (!prior.evidence.includes(evidence)) prior.evidence.push(evidence);
    } else candidates.set(semantic, { semantic, score, strategy, evidence: [...new Set([evidence, ...prior?.evidence ?? []])], contradictions: [] });
  };

  const autocomplete = field.autocomplete?.trim().toLowerCase().split(/\s+/).filter((token) => token !== 'webauthn').at(-1);
  let htmlSemantic = autocomplete && Object.hasOwn(autocompleteFields, autocomplete) ? autocompleteFields[autocomplete] : undefined;
  const foreignName = (label: string) => /\bname\b/.test(label) &&
    /\b(?:company|employer|school|university|college|institution|organization|business|emergency contact|manager|supervisor)\b/.test(label);
  const applicantNameContext = !['employment', 'education', 'current'].includes(sectionKind) &&
    ![...authored, ...hints].some(foreignName);
  if (htmlSemantic === 'FULL_NAME' && !applicantNameContext) htmlSemantic = undefined;
  if (sectionKind === 'employment' && htmlSemantic === 'CURRENT_COMPANY') htmlSemantic = 'EMPLOYMENT_COMPANY';
  if (sectionKind === 'employment' && htmlSemantic === 'CURRENT_TITLE') htmlSemantic = 'EMPLOYMENT_TITLE';
  if (htmlSemantic) add(htmlSemantic, 0.95, 'autocomplete', 'Standard HTML autocomplete token.');
  const platformHint = context.platform === field.adapter?.id ? adapterFor(field.adapter.id).classificationHint?.(field) : undefined;
  if (platformHint) add(platformHint, 0.89, 'context', field.adapter?.id === 'greenhouse'
    ? 'Recognized a Greenhouse control identifier and application boundary.'
    : 'Recognized a Lever control identifier and application boundary.');

  const scoped = contextAliases[sectionKind] as Partial<Record<string, SemanticField>>;
  const labels = [...new Set(authored)];
  if (context.applicantContactName && applicantNameContext && identity.label === 'name' &&
    !weakLabels.includes(field.labelSource) && field.type === 'text') {
    add('FULL_NAME', 0.96, 'context', 'An isolated Name label shares the applicant form with a contact field.');
  }
  const company = normalizeText(context.company);
  for (const label of labels) {
    if (platformHint === 'PHONE_COUNTRY_CODE' && /^country(?: region)?$/.test(label)) continue;
    if (Object.hasOwn(scoped, label) && scoped[label]) add(scoped[label], explicitKind !== 'general' ? 0.97 : 0.85, 'context', 'Label and form context agree.');
    const signal = contextSignal(label);
    if (signal) add(signal, 0.94, 'context', 'Question wording identifies the requested eligibility information.');
    if (/^(?:have you|were you|did you)\b/.test(label) && /\b(?:worked|work|employed|employee)\b/.test(label) &&
      /\b(?:previously|ever|before|formerly)\b/.test(label) && !/\b(?:not|contractor|relative|family)\b/.test(label) &&
      (/\b(?:here|with us|for us|this company|this employer|our company)\b/.test(label) || company && includesPhrase(label, company))) {
      add('PREVIOUS_EMPLOYMENT_WITH_COMPANY', 0.9, 'context', 'The question asks about prior work for the applying company.');
    }
    const strong = !weakLabels.includes(field.labelSource) || label === question || label === accessibleName;
    if (!ambiguousAliases.has(label)) {
      for (const semantic of index.get(label) ?? []) add(semantic, strong ? 0.96 : 0.77, strong ? 'exact' : 'keyword',
        strong ? 'Exact normalized label or alias.' : 'Exact match from a lower-priority label hint.');
    }
    for (const [semantic, match, exclude] of phrases) {
      if (semantic === 'RELEVANT_EXPERIENCE' && candidates.has('YEARS_OF_EXPERIENCE')) continue;
      if (field.adapter?.id === 'lever' && field.adapter.custom && ['YEARS_OF_EXPERIENCE', 'WILLING_TO_RELOCATE', 'AVAILABLE_START_DATE'].includes(semantic)) continue;
      if (match.test(label) && !exclude?.test(label)) add(semantic, strong ? 0.83 : 0.68, 'keyword', 'Recognized a field-specific phrase.');
    }
  }
  for (const hint of hints) {
    if (platformHint === 'PHONE_COUNTRY_CODE' && hint === 'country') continue;
    if (ambiguousAliases.has(hint)) continue;
    for (const semantic of index.get(hint) ?? []) add(semantic, 0.72, 'keyword', 'HTML name or ID matched an alias.');
    if (Object.hasOwn(scoped, hint) && scoped[hint]) add(scoped[hint], 0.77, 'context', 'HTML name or ID and section agree.');
  }
  if (context.settings.reuseMappings && identity.origin && identity.label) {
    const approved = context.mappings.find((item) => item.origin === identity.origin && item.platform === identity.platform &&
      item.fingerprint === identity.fingerprint && item.label === identity.label && item.context === identity.context && item.fieldType === field.type);
    if (approved && !semanticFields[approved.semantic].sensitive && !manualOnly.has(approved.semantic)) {
      add(approved.semantic, 0.99, 'approved', 'Previously confirmed on this site for the same field and context.');
    }
  }
  if (context.settings.fuzzy && !candidates.size && identity.label.length <= 48 && !ambiguousAliases.has(identity.label)) {
    for (const length of [identity.label.length - 1, identity.label.length, identity.label.length + 1]) {
      for (const alias of fuzzyIndex.get(length) ?? []) {
        if (!minorTypo(identity.label, alias)) continue;
        for (const semantic of index.get(alias) ?? []) {
          if (!semanticFields[semantic].review) add(semantic, 0.66, 'fuzzy', 'Label has a minor spelling difference from a known alias.');
        }
      }
    }
  }

  // A generic autocomplete token can corroborate a more specific visible label
  // such as Legal first name, LinkedIn URL, or Employer within work history.
  if (htmlSemantic) {
    const html = candidates.get(htmlSemantic);
    if (html?.strategy === 'autocomplete' && [...candidates.values()].some((item) =>
      item.semantic !== htmlSemantic && alike(item.semantic, htmlSemantic!) && item.score >= 0.94)) candidates.delete(htmlSemantic);
  }
  const ranked = [...candidates.values()].sort((left, right) => right.score - left.score || left.semantic.localeCompare(right.semantic));
  const best = ranked[0];
  if (!best) {
    const semantic = field.question || isMultiline(field) || identity.label.split(' ').length > 5 ? 'CUSTOM_QUESTION' : 'UNKNOWN';
    return baseResult(field, identity, semantic, 0, 'unresolved', [], 'No reliable classification evidence was found.', false, []);
  }
  const rival = ranked.find((item) => conflicting(best.semantic, item.semantic, best.strategy, item.strategy));
  const strongConflict = Boolean(rival && rival.score >= 0.9 && best.strategy !== 'approved');
  const close = Boolean(rival && best.score - rival.score < 0.085 && best.strategy !== 'approved');
  if (rival && (strongConflict || close)) {
    best.contradictions.push('Competing evidence supports ' + semanticFields[rival.semantic].name + '.');
    rival.contradictions.push('Competing evidence supports ' + semanticFields[best.semantic].name + '.');
  }
  const limited = close || strongConflict;
  const confidence = limited ? Math.min(best.score, 0.72) : best.score;
  return baseResult(field, identity, best.semantic, confidence, best.strategy, ranked,
    limited ? 'Field signals disagree. Review the alternatives before using a proposed answer.' : best.evidence[0] ?? '',
    limited, limited ? best.contradictions : []);
}

export function selectSemantic(original: Classification, semantic: SemanticField): Classification {
  const definition = semanticFields[semantic];
  return { ...original, semantic, category: definition.category, mapping: definition.mapping, confidence: original.confidence,
    strategy: 'manual', sensitive: original.sensitive || definition.sensitive, review: true, ambiguous: false,
    explanation: 'Manually selected for this scan.', evidence: ['Selected by the applicant.'] };
}

export function countryMention(text: string) {
  const countries = new Set(countryPhrases.filter(([alias]) => includesPhrase(text, alias)).map(([, code]) => code));
  return countries.size === 1 ? [...countries][0] ?? null : null;
}
const countryPhrases: [string, string][] = [
  ['united states', 'us'], ['usa', 'us'], ['u s', 'us'], ['united kingdom', 'gb'], ['uk', 'gb'], ['u k', 'gb'],
  ['canada', 'ca'], ['australia', 'au'], ['india', 'in'], ['germany', 'de'], ['france', 'fr'],
  ['japan', 'jp'], ['ireland', 'ie'], ['netherlands', 'nl'], ['singapore', 'sg'], ['new zealand', 'nz'],
  ['spain', 'es'], ['brazil', 'br'], ['mexico', 'mx'], ['china', 'cn'], ['united arab emirates', 'ae'],
  ['south africa', 'za'], ['european union', 'eu'],
];
