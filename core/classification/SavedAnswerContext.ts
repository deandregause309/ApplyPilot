import type { ApplicantDocument } from '../../models/document';
import type { ScannedField } from '../../models/field';
import { emptySavedAnswer, type ApplicantProfile, type SavedAnswer } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import { emptyLibraryMetadata, type AnswerCategory, type AnswerScope, type SavedAnswerSource } from '../../models/saved-answer';
import { buildJobContext } from '../ats/JobContext';
import { restrictedQuestion } from './AliasRegistry';
import { questionCategory } from './FreeText';
import { normalizeText } from './TextNormalizer';

export function normalizeQuestion(value: string | null | undefined): string {
  return (value ?? '').normalize('NFC').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/\s+/gu, ' ').trim()
    .replace(/(?<=[?.])\s*\*$/u, '')
    .replace(/(?<!\*)\s*\*$/u, (marker, offset, text: string) =>
      /\b(?:pointer|c|char|void|int|float|double|long|short|select|glob|wildcard)\s*$/u.test(text.slice(0, offset)) ? marker : '')
    .replace(/(?:\s*\[\s*required\s*\]|\s*\(\s*required\s*\))+$/iu, '').trim()
    .replace(/(?<![.!?])\.(?=\s*$)/u, '').trim();
}

export function fingerprint(value: unknown) {
  const bytes = JSON.stringify(value);
  let first = 2166136261;
  let second = 2246822519;
  for (let index = 0; index < bytes.length; index++) {
    first = Math.imul(first ^ bytes.charCodeAt(index), 16777619);
    second = Math.imul(second ^ bytes.charCodeAt(index), 3266489917);
  }
  return [first, second].map((part) => (part >>> 0).toString(16).padStart(8, '0')).join('');
}

export const protectedQuestion = (question: string) => {
  const text = normalizeText(question).replace(/\brace conditions?\b/g, '');
  return Boolean(restrictedQuestion(text)) ||
    /\b(?:sponsor(?:ship)?|visa|citizenship|work (?:permit|authori[sz]ation|eligibility)|authori[sz]ed to work|eligibility|consent|certify|acknowledg(?:e|ement)|privacy policy|criminal|conviction|background check|medical history|health condition|date of birth|social security|passport|identity verification|driver s license|identification|legal name|home address|willing to disclose|disclosure)\b/.test(text) ||
    /\b(?:years? (?:old|of age)|(?:provide|enter|type|confirm|your) (?:your )?signature)\b/.test(text);
};

export const technology = /(?<![\p{L}\p{N}])(?:react native|react|angular|vue(?:\.js)?|svelte|next\.js|node\.js|express|django|flask|spring boot|asp\.net|\.net|typescript|javascript|java|python|rust|ruby|golang|go(?= (?:language|programming))|swift|kotlin|scala|php|sql|postgresql|mysql|c\+\+|c#|c(?= (?:language|programming|experience))|aws|azure|gcp|google cloud|kubernetes|docker|terraform|pytorch|tensorflow|openai)(?![\p{L}\p{N}])/gu;
const timeSensitive = /\b(?:current(?:ly)?|today|this year|last (?:month|year)|as of|years? (?:of )?experience|availability|available to start|notice period|salary|compensation|pay expectations|relocat\w*|location preferences?|certif\w*|responsibilit\w*)\b/i;
const companyWording = /\b(?:our (?:company|mission|products?|values|customers|organization|team|business|brand|platform|services|culture)|this company|cover letter|why\b.{0,65}\b(?:join|work (?:at|for|with))|what do you know about)\b/i;
const roleWording = /\b(?:this (?:role|position|job|opportunity)|the role|the position)\b/i;

export function categorizeAnswer(question: string): AnswerCategory {
  const text = normalizeQuestion(question);
  if (roleWording.test(text) && /\b(?:why|interes\w*|excit\w*|motivat\w*|apply)\b/i.test(text)) return 'ROLE_MOTIVATION';
  if (companyWording.test(text) || /^\s*why\s+[A-Z][\w-]*(?:\s+[A-Z][\w-]*)*[?.]?\s*$/u.test(question) ||
    questionCategory(question) === 'Motivation and interest') return 'COMPANY_MOTIVATION';
  if (/^(?:what is|define|explain (?:the (?:difference|concept)|how)|how does|compare)\b/i.test(text) &&
    !/\b(?:your|you|our|current|company|experience)\b/.test(text)) return 'GENERAL_KNOWLEDGE';
  if (/\b(?:artificial intelligence|machine learning|generative ai|llms?|ai)\b/.test(text)) return 'AI_EXPERIENCE';
  if (/\b(?:cloud|aws|azure|gcp|google cloud)\b/.test(text)) return 'CLOUD_EXPERIENCE';
  if (/\b(?:frameworks?|react|angular|vue|django|svelte)\b/.test(text)) return 'FRAMEWORK_EXPERIENCE';
  if (/\b(?:languages?|java|javascript|typescript|python|rust)\b|c[+#]/.test(text)) return 'PROGRAMMING_LANGUAGE';
  if (/\b(?:teamwork|collaborat\w*)\b/.test(text)) return 'TEAMWORK';
  if (/\bsoftware engineering\b/.test(text)) return 'SOFTWARE_ENGINEERING';
  const categories: Partial<Record<ReturnType<typeof questionCategory>, AnswerCategory>> = {
    'Additional information': 'ADDITIONAL_INFORMATION', 'Career objectives': 'CAREER_GOALS',
    'Company-specific questions': 'COMPANY_MOTIVATION', 'Leadership experience': 'LEADERSHIP',
    'Problem-solving experience': 'PROBLEM_SOLVING', 'Professional achievements': 'BEHAVIORAL',
    'Project experience': 'PROJECT_EXPERIENCE', 'Technical experience': 'TECHNICAL_EXPERIENCE',
    'Technical skills': 'TECHNICAL_EXPERIENCE', 'Professional experience': 'TECHNICAL_EXPERIENCE',
    'Work methodology': 'WORK_METHODOLOGY', 'Behavioral questions': 'BEHAVIORAL',
  };
  return categories[questionCategory(question)] ?? 'UNKNOWN';
}

export function contextualScope(question: string, answer: string): AnswerScope | undefined {
  const category = categorizeAnswer(question);
  if (category === 'ROLE_MOTIVATION' || roleWording.test(answer)) return 'ROLE_SPECIFIC';
  if (category === 'COMPANY_MOTIVATION' || companyWording.test(answer) ||
    /\b[A-Z][\w-]*(?:['’]s|\s+(?:mission|product|culture|company|platform|values))\b/u.test(answer) ||
    /\b(?:excited|eager|thrilled|interested|drawn|align\w*|impressed)\b.{0,60}\b(?:by|to|in|with)\s+[A-Z][\w-]*/s.test(answer)) return 'COMPANY_SPECIFIC';
}

export function contextDependencies(answer: Pick<SavedAnswer, 'question' | 'answer'>) {
  const freshness = timeSensitive.test(answer.question) || timeSensitive.test(answer.answer);
  const contextual = categorizeAnswer(answer.question) !== 'GENERAL_KNOWLEDGE' || freshness ||
    /\b(?:I|me|my|we|our)\b/i.test(answer.answer);
  return { contextual, freshness };
}

export function profileAnswerContext(profile: ApplicantProfile) {
  const { professional, skills, education, workExperience, jobPreferences, personal } = profile;
  return fingerprint([professional.currentJobTitle, professional.currentCompany, professional.summary, professional.yearsOfExperience,
    skills, education, workExperience, jobPreferences, personal.city, personal.stateOrProvince, personal.country]);
}

export function resumeAnswerContext(document: ApplicantDocument | undefined) {
  return document ? fingerprint([document.id, document.checksum, document.extraction.correctedText, document.extraction.originalText]) : 'none';
}

export function savedApplicationContext(scan: ScanResult) {
  const { company, title, applicationUrl, platform } = buildJobContext(scan);
  const posting = scan.job?.postingId?.value;
  let applicationId = '';
  if (posting && applicationUrl && company) applicationId = fingerprint([platform, applicationUrl, posting, normalizeQuestion(company)]);
  else if (applicationUrl && scan.application.url && company && title) {
    applicationId = fingerprint([platform, scan.application.url.split('#')[0], normalizeQuestion(company), normalizeQuestion(title)]);
  }
  return { company, title, applicationId };
}

export const answerQuestion = (field: ScannedField) => field.question ?? field.label ?? field.accessibleName ?? '';
export const answerQuestionContext = (field: ScannedField) =>
  fingerprint([normalizeQuestion(field.accessibleDescription), normalizeQuestion(field.instructions)]);
export const answerConstraints = (field: ScannedField) =>
  fingerprint([field.required, ...Object.entries(field.constraints).sort(([left], [right]) => left.localeCompare(right))]);

export function reviewSavedAnswer(answer: SavedAnswer, profile: ApplicantProfile, resumeContext: string, source: SavedAnswerSource,
  scope: AnswerScope, approved: boolean, reviewedAt: string, field?: ScannedField, applicationId = ''): SavedAnswer {
  const { contextual } = contextDependencies(answer);
  return { ...answer, library: {
    ...emptyLibraryMetadata, ...answer.library, profileId: profile.id, normalizedQuestion: normalizeQuestion(answer.question),
    semanticCategory: categorizeAnswer(answer.question), source, scope, applicationId,
    profileContext: contextual ? profileAnswerContext(profile) : '', resumeContext: contextual ? resumeContext : '',
    questionContext: field ? answerQuestionContext(field) : answer.library?.questionContext ?? '',
    constraints: field ? answerConstraints(field) : answer.library?.constraints ?? '',
    reviewedAt: approved ? reviewedAt : '', approved, enabled: answer.library?.enabled ?? true,
  } };
}

export function savedScopeWarning(answer: SavedAnswer): string | undefined {
  const scope = answer.library?.scope;
  const required = contextualScope(answer.question, answer.answer);
  if (required === 'ROLE_SPECIFIC' && scope !== 'ROLE_SPECIFIC' && scope !== 'APPLICATION_SPECIFIC') return 'Select the original role or application.';
  if (required === 'COMPANY_SPECIFIC' && scope !== 'COMPANY_SPECIFIC' && scope !== 'ROLE_SPECIFIC' && scope !== 'APPLICATION_SPECIFIC') {
    return 'Select the original employer, role, or application.';
  }
  if ((scope === 'COMPANY_SPECIFIC' || scope === 'ROLE_SPECIFIC') && !answer.companyScope?.trim()) return 'Enter the original employer.';
  if (scope === 'ROLE_SPECIFIC' && !answer.jobScope?.trim()) return 'Enter the original job title.';
  if (scope === 'APPLICATION_SPECIFIC' && !answer.library?.applicationId) return 'Save this answer from its application to assign application scope.';
}

export function applicationSavedAnswer(field: ScannedField, answer: string, profile: ApplicantProfile, scan: ScanResult,
  resumeContext: string, scope: AnswerScope, source: SavedAnswerSource, previous?: SavedAnswer): SavedAnswer {
  const { company, title, applicationId } = savedApplicationContext(scan);
  const companyScoped = scope === 'COMPANY_SPECIFIC' || scope === 'ROLE_SPECIFIC' || scope === 'APPLICATION_SPECIFIC';
  const roleScoped = scope === 'ROLE_SPECIFIC' || scope === 'APPLICATION_SPECIFIC';
  const companyNamed = company && company.length > 2 && normalizeQuestion(answer).includes(normalizeQuestion(company));
  const titleNamed = title && title.length > 2 && normalizeQuestion(answer).includes(normalizeQuestion(title));
  return reviewSavedAnswer({
    ...previous ?? emptySavedAnswer(), question: answerQuestion(field), answer,
    companyScope: companyScoped || companyNamed ? company ?? '' : '',
    jobScope: roleScoped || titleNamed ? title ?? '' : '',
  }, profile, resumeContext, source, scope, !previous, new Date().toISOString(), field,
  scope === 'APPLICATION_SPECIFIC' ? applicationId : '');
}

export function savedContextWarning(answer: SavedAnswer, profile: ApplicantProfile, resumeContext: string | undefined,
  freshnessDays: number, now = Date.now(), profileContext = profileAnswerContext(profile)): string | undefined {
  const { contextual, freshness } = contextDependencies(answer);
  const metadata = answer.library;
  if (!metadata) return 'Review this existing answer to authorize future reuse.';
  if (metadata.profileId !== profile.id) return 'The answer belongs to a different applicant.';
  if (contextual && (metadata.profileContext !== profileContext || !resumeContext || metadata.resumeContext !== resumeContext)) {
    return 'The applicant profile or active resume changed. Review the answer in Saved Answers.';
  }
  if (freshness && metadata.approved && now - Date.parse(metadata.reviewedAt) >= freshnessDays * 86_400_000) {
    return 'Time-sensitive information needs a new review in Saved Answers.';
  }
}
