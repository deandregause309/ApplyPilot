import { normalizeText } from '../classification/TextNormalizer';

export function generalKnowledgeQuestion(question: { originalQuestion: string; category: string }) {
  const text = normalizeText(question.originalQuestion);
  // General definitions and explanations are the only drafts that can bypass applicant review.
  return question.category === 'Custom questions' && /^(?:what (?:is|are)|how does|why is)\b/.test(text) &&
    !/\b(?:you|your|applicant|candidate|employer|experience|qualification|eligibility)\b/.test(text);
}

export function canFillBackgroundDraft(question: Parameters<typeof generalKnowledgeQuestion>[0], answer: string) {
  return generalKnowledgeQuestion(question) &&
    !/\b(?:I|my|me|mine|we|our|us|you|your|applicant|candidate)\b/i.test(answer) && !/https?:\/\/|\bwww\./i.test(answer);
}
