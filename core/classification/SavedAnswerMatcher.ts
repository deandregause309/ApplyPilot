import type { ApplicantProfile, SavedAnswer } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import type { ScannedField } from '../../models/field';
import { includesPhrase, minorTypo, normalizeText, semanticQualifiers } from './TextNormalizer';

export interface SavedMatch { answer: SavedAnswer; confidence: number; evidence: string; review: boolean }

export function matchSavedAnswer(field: ScannedField, profile: ApplicantProfile | null, scan: ScanResult, fuzzy: boolean): SavedMatch | null {
  const question = normalizeText(field.question ?? field.label);
  if (!question || !profile || /\b(sponsor|sponsorship|visa|authorized|authorised|citizenship|consent|certify|agree|disability|veteran)\b/.test(question)) return null;
  const section = normalizeText(field.section);
  const company = normalizeText(scan.application.company);
  const title = normalizeText(scan.application.title);
  const motivational = /\b(why|motivated|interested|want to (?:join|work)|excites you)\b/.test(question) &&
    /\b(our|us|we|this (?:company|role|job|position)|company|role)\b/.test(question);
  const candidates: SavedMatch[] = [];
  for (const answer of profile.savedAnswers) {
    const savedQuestion = normalizeText(answer.question);
    const tags = answer.category.split(';').map((tag) => tag.trim());
    const companyTag = tags.find((tag) => /^company:/i.test(tag));
    const jobTag = tags.find((tag) => /^job:/i.test(tag));
    if (companyTag && (!company || normalizeText(companyTag.slice(8)) !== company)) continue;
    if (jobTag && (!title || normalizeText(jobTag.slice(4)) !== title)) continue;
    if ((motivational && !companyTag && !jobTag) || (/\b(?:today|last year|currently|as of|availability)\b/.test(question) && !jobTag)) continue;
    if (semanticQualifiers(savedQuestion) !== semanticQualifiers(question)) continue;
    const category = normalizeText(tags.find((tag) => !tag.includes(':')) ?? '');
    const categoryMatch = Boolean(category && section && (includesPhrase(section, category) || includesPhrase(category, section)));
    const alias = answer.keywords.some((tag) => /^alias:/i.test(tag) && normalizeText(tag.slice(6)) === question);
    if (savedQuestion === question || alias) {
      if (category && section && !categoryMatch) continue;
      candidates.push({ answer, confidence: alias ? 0.96 : 1, evidence: alias ? 'An explicit saved question alias matches.' : 'Saved question text matches exactly.', review: motivational });
      continue;
    }
    const keywords = answer.keywords.filter((keyword) => !/^alias:/i.test(keyword)).map(normalizeText).filter((keyword) => keyword.length > 3);
    const keywordMatch = categoryMatch && keywords.length >= 2 && keywords.every((keyword) => includesPhrase(question, keyword));
    if ((fuzzy && minorTypo(savedQuestion, question)) || keywordMatch) {
      candidates.push({ answer, confidence: keywordMatch ? 0.72 : 0.8, evidence: keywordMatch ?
        'Saved-answer category and keywords agree. Confirm the question meaning.' : 'Saved question is almost identical. Confirm its meaning.', review: true });
    }
  }
  candidates.sort((left, right) => right.confidence - left.confidence);
  const best = candidates[0];
  return best && candidates[1]?.confidence !== best.confidence ? best : null;
}
