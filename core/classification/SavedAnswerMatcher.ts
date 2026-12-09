import type { ApplicantProfile, SavedAnswer } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import type { ScannedField } from '../../models/field';
import { includesPhrase, minorTypo, normalizeText, semanticQualifiers } from './TextNormalizer';
import { isMultiline, questionCategory, validateFreeText } from './FreeText';
import { restrictedQuestion } from './AliasRegistry';
import type { SavedAnswerPreferences, SavedAnswerSuggestion } from '../../models/saved-answer';
import { answerConstraints, answerQuestion, answerQuestionContext, categorizeAnswer, contextualScope, fingerprint, normalizeQuestion,
  profileAnswerContext, protectedQuestion, savedApplicationContext, savedContextWarning, savedScopeWarning, technology } from './SavedAnswerContext';
import { questionText } from './ApplicationQuestions';

export interface SavedMatch { answer: SavedAnswer; confidence: number; evidence: string; review: boolean }

export function savedAnswerCandidates(field: ScannedField, profile: ApplicantProfile | null, scan: ScanResult, fuzzy: boolean, exact = false,
  requireCompany = false): SavedMatch[] {
  const original = field.question ?? field.label;
  const question = normalizeText(original);
  const multiline = isMultiline(field);
  if (!question || !profile || /\b(sponsor|sponsorship|visa|authorized|authorised|citizenship|consent|certify|agree|disability|veteran)\b/.test(question)) return [];
  const section = normalizeText(field.section);
  if (exact && scan.fields.some((other) => other.id !== field.id && other.visible &&
    normalizeText(other.question ?? other.label) === question && normalizeText(other.section) === section)) return [];
  const company = normalizeText(scan.application.company);
  const title = normalizeText(scan.application.title);
  const motivational = /\b(why|motivated|interested|want to (?:join|work)|excites you)\b/.test(question) &&
    /\b(our|us|we|this (?:company|role|job|position)|company|role)\b/.test(question);
  const candidates: SavedMatch[] = [];
  for (const answer of profile.savedAnswers) {
    if (answer.library && answer.library.source !== 'LEGACY' || answer.library?.archived || answer.library?.enabled === false ||
      protectedQuestion(answer.question) || protectedQuestion(answer.answer)) continue;
    const savedQuestion = normalizeText(answer.question);
    if (multiline && restrictedQuestion(savedQuestion)) continue;
    const tags = answer.category.split(';').map((tag) => tag.trim());
    const companyTag = tags.find((tag) => /^company:/i.test(tag));
    const jobTag = tags.find((tag) => /^job:/i.test(tag));
    if (answer.companyScope && normalizeText(answer.companyScope) !== company) continue;
    if (answer.jobScope && normalizeText(answer.jobScope) !== title) continue;
    if (requireCompany && !companyTag && !answer.companyScope) continue;
    if (companyTag && (!company || normalizeText(companyTag.slice(8)) !== company)) continue;
    if (jobTag && (!title || normalizeText(jobTag.slice(4)) !== title)) continue;
    const scope = contextualScope(answer.question, answer.answer);
    if (((motivational || scope) && !companyTag && !answer.companyScope) ||
      (scope === 'ROLE_SPECIFIC' && !jobTag && !answer.jobScope) ||
      (/\b(?:today|last year|currently|as of|availability)\b/.test(question) && !jobTag && !answer.jobScope)) continue;
    if (semanticQualifiers(savedQuestion) !== semanticQualifiers(question)) continue;
    const category = normalizeText(tags.find((tag) => !tag.includes(':')) ?? '');
    const categoryMatch = Boolean(category && section && (includesPhrase(section, category) || includesPhrase(category, section)));
    const alias = answer.keywords.some((tag) => /^alias:/i.test(tag) && normalizeText(tag.slice(6)) === question);
    if (normalizeQuestion(answer.question) === normalizeQuestion(original) || alias && !compareSavedQuestions(answer.question, original ?? '').differences.length) {
      if (category && section && !categoryMatch && (!multiline || category !== normalizeText(questionCategory(original)))) continue;
      const exactText = answer.question === original;
      candidates.push({ answer, confidence: alias ? 0.96 : multiline && !exactText ? 0.99 : 1,
        evidence: alias ? 'An explicit saved question alias matches.' : exactText ? 'Saved question text matches exactly.' :
          'Saved question wording matches after normalization.', review: motivational || multiline });
      continue;
    }
    const keywords = answer.keywords.filter((keyword) => !/^alias:/i.test(keyword)).map(normalizeText).filter((keyword) => keyword.length > 3);
    const keywordMatch = categoryMatch && keywords.length >= 2 && keywords.every((keyword) => includesPhrase(question, keyword));
    if (!multiline && !exact && ((fuzzy && minorTypo(savedQuestion, question)) || keywordMatch)) {
      candidates.push({ answer, confidence: keywordMatch ? 0.72 : 0.8, evidence: keywordMatch ?
        'Saved-answer category and keywords agree. Confirm the question meaning.' : 'Saved question is almost identical. Confirm its meaning.', review: true });
    }
  }
  return candidates.sort((left, right) => right.confidence - left.confidence);
}

export function matchSavedAnswer(...args: Parameters<typeof savedAnswerCandidates>): SavedMatch | null {
  const candidates = savedAnswerCandidates(...args);
  const best = candidates[0];
  return best && candidates[1]?.confidence !== best.confidence ? best : null;
}

const stop = new Set('a an the your you us about with using for from in on at of to and or please describe tell explain share outline discuss give example what how have do did can could would'.split(' '));
const tokens = (value: string) => new Set((normalizeQuestion(value).match(/[\p{L}\p{N}]+(?:[+#]+|(?:[.-][\p{L}\p{N}]+)*)?/gu) ?? [])
  .filter((token) => !stop.has(token)));

const differencePatterns = {
  'Technology names differ.': technology,
  'Numerical or duration requirements differ.': /\b(?:\d+(?:[.,]\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|few)\b/gu,
  'Polarity or project outcomes differ.': /\b(?:not|never|no|without|lack\w*|fail\w*|unsuccessful\w*|success\w*|exception|least|most|only|excluding)\b|n't\b/gu,
  'Timing or employment status differs.': /\b(?:now|current\w*|former\w*|previous\w*|today|past|recent\w*|future|before|after|last|this year|employ\w*|unemploy\w*)\b/gu,
  'Qualifications or constraints differ.': /\b(?:required?|qualifications?|certif\w*|licen[cs]\w*|minimum|maximum|at least|at most|words?|characters?|sentences?|degree|diploma)\b/gu,
  'Project type or role differs.': /\b(?:frontend|front.end|backend|back.end|full.stack|mobile|web|embedded|infrastructure|migration|greenfield|open.source|research|management|manager|engineer|designer|analyst|intern|senior|junior|staff|principal)\b/gu,
};
const matchSet = (value: string, pattern: RegExp) => [...new Set(value.match(pattern) ?? [])].sort().join('|');
const namedEntities = (value: string) => matchSet(value.trim().replace(/^\p{Lu}[\p{Ll}]+(?=\s)/u, (word) =>
  stop.has(word.toLowerCase()) ? word.toLowerCase() : word), /\b(?:[A-Z]{2,}[a-zA-Z]*|[A-Z][a-z]+(?:[A-Z][a-z]*)+|[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+|(?<=\b(?:at|for|join|with)\s)[A-Z][a-z]+)\b/g);

export function compareSavedQuestions(saved: string, current: string) {
  const left = normalizeQuestion(saved);
  const right = normalizeQuestion(current);
  const leftTokens = tokens(left);
  const rightTokens = tokens(right);
  const keywords = [...leftTokens].filter((token) => rightTokens.has(token));
  const differences = Object.entries(differencePatterns).flatMap(([label, pattern]) =>
    matchSet(left, pattern) === matchSet(right, pattern) ? [] : [label]);
  const leftNames = namedEntities(saved).toLowerCase();
  const rightNames = namedEntities(current).toLowerCase();
  if (leftNames !== rightNames) differences.push('Named organizations or products may differ.');
  const union = new Set([...leftTokens, ...rightTokens]);
  const exact = saved === current;
  const normalized = left === right;
  const overlap = union.size ? keywords.length / union.size : 0;
  const sameCategory = categorizeAnswer(saved) === categorizeAnswer(current) && categorizeAnswer(current) !== 'UNKNOWN';
  return { exact, normalized, keywords, differences, score: exact || normalized ? 1 :
    Math.min(0.99, overlap * 0.92 + (sameCategory ? 0.08 : 0)) };
}

export function findSavedDuplicates(answers: SavedAnswer[], question: string, proposed?: SavedAnswer) {
  return answers.filter((answer) => {
    if (answer.id === proposed?.id || answer.library?.archived) return false;
    const match = compareSavedQuestions(answer.question, question);
    return match.normalized || match.differences.length === 0 && match.score >= 0.79 && match.keywords.length >= 2;
  });
}

export interface SavedMatchContext {
  preferences: SavedAnswerPreferences;
  resumeContext?: string;
  profileContext?: string;
  now?: number;
  similarThreshold?: number;
  partialThreshold?: number;
}

export function rankedSavedAnswers(field: ScannedField, profile: ApplicantProfile, scan: ScanResult, context: SavedMatchContext): SavedAnswerSuggestion[] {
  const { preferences, resumeContext, now = Date.now(), similarThreshold = 0.56, partialThreshold = 0.35 } = context;
  const original = answerQuestion(field);
  const dropdown = Boolean(field.dropdown && field.dropdown.kind !== 'unknown');
  if (!preferences.enabled || scan.application.status !== 'detected' ||
    (!dropdown && !isMultiline(field)) || !field.visible || !field.interactable || field.disabled || field.readOnly ||
    !original || protectedQuestion([questionText(field), field.name, field.section].join(' ')) ||
    field.labelSource === 'unknown' || field.labelSource === 'attribute') return [];
  const current = savedApplicationContext(scan);
  const profileContext = context.profileContext ?? profileAnswerContext(profile);
  const duplicated = scan.fields.some((other) => other.id !== field.id && other.visible &&
    normalizeQuestion(answerQuestion(other)) === normalizeQuestion(original));
  const matches = profile.savedAnswers.flatMap((answer): SavedAnswerSuggestion[] => {
    const meta = answer.library;
    if (!meta || meta.source === 'LEGACY' || meta.archived || !meta.enabled || meta.profileId !== profile.id ||
      protectedQuestion(answer.question) || protectedQuestion(answer.answer)) return [];
    const match = compareSavedQuestions(answer.question, original);
    if (dropdown && (meta.source !== 'MANUAL' || !meta.approved || !match.normalized)) return [];
    if (!match.normalized && (!preferences.similar || match.score < partialThreshold || match.keywords.length < 2)) return [];
    const privacy = contextualScope(original, answer.answer);
    const company = answer.companyScope || answer.category.split(';').find((part) => /^company:/i.test(part.trim()))?.trim().slice(8);
    const title = answer.jobScope || answer.category.split(';').find((part) => /^job:/i.test(part.trim()))?.trim().slice(4);
    const scopeProblem = savedScopeWarning(answer) ||
      (company && normalizeQuestion(company) !== normalizeQuestion(current.company) ? 'Saved for a different employer.' : undefined) ||
      (title && normalizeQuestion(title) !== normalizeQuestion(current.title) ? 'Saved for a different role.' : undefined) ||
      (meta?.scope === 'APPLICATION_SPECIFIC' && meta.applicationId !== current.applicationId ? 'Saved for a different application.' : undefined) ||
      (privacy && (!company || privacy === 'ROLE_SPECIFIC' && !title) && meta?.scope !== 'APPLICATION_SPECIFIC' ?
        'The employer or role could not be verified.' : undefined);
    if (scopeProblem) return []; // Do not expose private text or permit references outside the original scope.
    const targetContext = answerQuestionContext(field);
    const instructionsChanged = (meta?.questionContext || fingerprint(['', ''])) !== targetContext;
    const constraintsChanged = Boolean(meta?.constraints && meta.constraints !== answerConstraints(field));
    const stale = meta ? savedContextWarning(answer, profile, resumeContext, preferences.freshnessDays, now, profileContext) : undefined;
    const constraint = validateFreeText(answer.answer, field.constraints);
    const differences = [
      ...(match.normalized ? [] : match.differences),
      ...(instructionsChanged ? ['Field instructions differ.'] : []),
      ...(constraintsChanged ? ['Field requirements or limits differ.'] : []),
      ...(duplicated ? ['More than one field has this question.'] : []),
      ...(stale ? [stale] : []), ...(constraint ? [constraint] : []),
    ];
    if (dropdown && differences.length) return [];
    const type = stale ? 'CONTEXT_MISMATCH' : match.exact ? 'EXACT' : match.normalized ? 'NORMALIZED' :
      match.score >= similarThreshold && !match.differences.length ? 'SIMILAR' : 'PARTIAL';
    const explanation = type === 'EXACT' ? 'The question text matches.' : type === 'NORMALIZED' ? 'The question matches after formatting normalization.' :
      type === 'SIMILAR' ? 'The questions share relevant wording. Review the answer before use.' :
      type === 'PARTIAL' ? 'The questions overlap and may ask for different information.' : 'The saved answer needs a new context review.';
    return [{ id: answer.id, revision: answer.updatedAt, answer: answer.answer, type, score: match.score,
      keywords: match.keywords, differences, contextCompatible: !stale,
      referenceAllowed: !stale && !match.differences.length && type !== 'PARTIAL',
      selectable: !stale && !constraint && !match.differences.length, explanation }];
  });
  return matches.sort((left, right) => Number(right.selectable) - Number(left.selectable) || right.score - left.score ||
    Number(right.type === 'EXACT') - Number(left.type === 'EXACT') || left.id.localeCompare(right.id)).slice(0, 12);
}
