import type { ScannedField } from '../../models/field';
import { normalizeText } from './TextNormalizer';

export const isMultiline = (field: ScannedField) => field.type === 'textarea' || field.multiline === true;
export const normalizeMultiline = (answer: string) => answer.replace(/\r\n?/g, '\n');
export const wordCount = (answer: string) => answer.match(/\S+/gu)?.length ?? 0;
export const maxAnswerLength = 16_000;
const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const sentenceNumbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

export function sentenceCount(answer: string) {
  return [...sentenceSegmenter.segment(answer)].filter(({ segment }) => /[\p{L}\p{N}]/u.test(segment)).length;
}

function limit(value: string | undefined) {
  return value !== undefined && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

export function explicitTextLimits(...text: (string | null)[]): ScannedField['constraints'] {
  const wording = text.filter(Boolean).join(' ').replace(/\u00a0/g, ' ');
  const constraints: ScannedField['constraints'] = {};
  for (const match of wording.matchAll(/\b(?:(?:maximum(?: of)?|no more than|at most|limit(?:ed)?(?: your (?:answer|response))? to|up to|max\.?)\s+([\d,]+|[a-z]+)\s*[- ]?\s*(words?|characters?|sentences?)\b|([\d,]+|[a-z]+)\s*[- ]?\s*(words?|characters?|sentences?)\s+(?:max(?:imum)?|limit)\b)/gi)) {
    const count = (match[1] ?? match[3] ?? '').toLowerCase().replace(/,/g, '');
    const value = limit(count) ?? sentenceNumbers.indexOf(count);
    const unit = (match[2] ?? match[4])?.toLowerCase();
    const key = unit?.startsWith('word') ? 'maxwords' : unit?.startsWith('sentence') ? 'maxsentences' : 'maxlength';
    if (value >= 0) constraints[key] = String(Math.min(limit(constraints[key]) ?? value, value));
  }
  return constraints;
}

export function validateFreeText(answer: string, constraints: ScannedField['constraints']): string | null {
  const text = normalizeMultiline(answer);
  const max = Math.min(limit(constraints.maxlength) ?? maxAnswerLength, maxAnswerLength);
  const min = limit(constraints.minlength);
  const words = limit(constraints.maxwords);
  const sentences = limit(constraints.maxsentences);
  if (!text.trim()) return 'Enter an answer before approving it.';
  if (text.length > max) return `Use at most ${max.toLocaleString()} characters.`;
  if (min !== undefined && text.length < min) return `Use at least ${min.toLocaleString()} characters.`;
  if (words !== undefined && wordCount(text) > words) return `Use at most ${words.toLocaleString()} words.`;
  if (sentences !== undefined && sentenceCount(text) > sentences) return `Use at most ${sentences.toLocaleString()} ${sentences === 1 ? 'sentence' : 'sentences'}.`;
  return null;
}

export function roleMotivationQuestion(question: string | null) {
  return /^(?:(?:please )?(?:tell us |describe |explain ))?(?:what (?:(?:interests?|interested|excites?|excited|draws?|drew|attracts?|attracted) you|appeal(?:s|ed)? to you|(?:motivat(?:es?|ed)|prompt(?:s|ed)) you to apply|about .+ (?:interests|excites|appeals to) you|makes you (?:want to (?:join|apply|work)|interested|excited))|why (?:(?:this|our|the) (?:company|employer|organization|team|role|job|position|opportunity)|are you (?:interested|applying)|did you (?:apply|choose to apply)|(?:do you|you) want (?:to (?:join|work|apply)|(?:this|the) (?:job|role|position))|would you like to (?:join|work|apply)|you (?:applied|are (?:interested|applying))))\b/
    .test(normalizeText(question));
}

const categories = [
  ['Sensitive or legal information', /\b(?:your (?:citizenship|visa status|work authorization|immigration status|salary expectations|disability|criminal history)|(?:require|need) (?:visa )?sponsorship|authorized to work)\b/],
  ['General knowledge', /^(?:what (?:is|are)|how does|why is)\b(?!.*\b(?:you|your|applicant|candidate|employer|experience|qualification|eligibility)\b)/],
  ['Hypothetical technical approach', /^(?:how would you (?:design|build|implement|test|debug|evaluate|analy[sz]e|deploy|approach)|suppose|imagine)\b/],
  ['Personal preferences', /\b(?:your prefer(?:red|ences?)|do you prefer|what (?:hours|schedule|location) (?:do|would) you)\b/],
  ['Cover letter', /\bcover letter\b/],
  ['Additional information', /\b(additional (?:information|comments)|anything else|other information)\b/],
  ['Career objectives', /\b(career (?:goals?|objectives?|aspirations?)|next (?:career|role))\b/],
  ['Research and discovery', /\b(?:discover(?:y|ies)|research findings?|unexpected (?:findings?|results?))\b.{0,100}\b(?:research|computational|methods?|experiments?|analysis|data)\b|\b(?:research|computational)\b.{0,80}\b(?:discover(?:y|ies)|findings?)\b/],
  ['Incident management', /\b(?:incident reviews?|post mortems?|systemic fix|root cause)\b/],
  ['Motivation and interest', /\b(motivat\w*|interest(?:ed|s)?|why (?:do you|are you|this|our|apply)|want to (?:join|work)|excites? you)\b/],
  ['Company-specific questions', /\b(what do you know about|our (?:company|mission|products?|values|customers)|this company)\b/],
  ['Leadership experience', /\b(leadership|led a team|manag(?:e|ed|ing) a team|mentor(?:ed|ing)?)\b/],
  ['Problem-solving experience', /\b(problem solv\w*|solv(?:e|ed|ing) a|overcame|debugg\w*|technical challenge)\b/],
  ['Project implementation', /\b(?:develop(?:ed|ing)|optimi[sz]\w*|implement(?:ed|ing))\b.{0,120}\b(?:protocols?|pipelines?|workflows?|systems?|products?|applications?|services?)\b/],
  ['Professional achievements', /\b(achievement\w*|accomplishment\w*|most proud|professional impact)\b/],
  ['Behavioral questions', /\b(tell us about a time|describe a (?:time|situation)|give an example|how did you handle|conflict)\b/],
  ['Project experience', /\b(projects?|portfolio piece)\b/],
  ['Technical experience', /\b(technical experience|experience (?:with|using|in) (?:[\w ]{0,30}\b(?:software|programming|engineering|development|data|systems|cloud|infrastructure)))\b/],
  ['Technical skills', /\b(technical skills?|technologies|programming languages?|technical tools?|frameworks?)\b/],
  ['Work methodology', /\b(work methodology|how do you (?:approach|prioritize|plan|organize|test)|work process|work style|workflow)\b/],
  ['Professional experience', /\b(experience|professional background|work history|qualifications)\b/],
] as const;

export type QuestionCategory = (typeof categories)[number][0] | 'Custom questions';
export function questionCategory(question: string | null): QuestionCategory {
  const text = normalizeText(question);
  return categories.find(([category, pattern]) => pattern.test(text) ||
    category === 'Motivation and interest' && roleMotivationQuestion(text))?.[0] ?? 'Custom questions';
}
