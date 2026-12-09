import { normalizeText } from '../classification/TextNormalizer';

export function canFillBackgroundDraft(question: { originalQuestion: string; category: string }, answer: string) {
  const text = normalizeText(question.originalQuestion);
  // General definitions and explanations are the only drafts that can bypass applicant review.
  return question.category === 'Custom questions' && /^(?:what (?:is|are)|how does|why is)\b/.test(text) &&
    !/\b(?:you|your|applicant|candidate|employer|experience|qualification|eligibility)\b/.test(text) &&
    !/\b(?:I|my|me|mine|we|our|us|you|your|applicant|candidate)\b/i.test(answer) && !/https?:\/\/|\bwww\./i.test(answer);
}
