import type { ApplicantProfile } from '../../models/profile';
import type { ContextPreferences } from '../../models/ai';
import { restrictedQuestion } from '../classification/AliasRegistry';
import { normalizeText } from '../classification/TextNormalizer';
import { buildResumeContext, employmentPassages, readableResumeSections, type ResumeContextSource, type ResumeSection } from '../documents/ResumeContext';
import { indexResumeEvidence, selectResumeEvidence, type ResumePassage } from '../documents/ResumeEvidence';
import type { DocumentSection } from '../documents/Text';
import { professionalUrlWarning } from '../classification/ProfessionalUrl';
import { asksForImplementationOutcome, isDocumentedExperience, researchFindingQuestion } from './BackgroundDraftPolicy';

function professionalTextFilter({ personal }: ApplicantProfile) {
  const privateValues = [personal.email, personal.phone, personal.addressLine1, personal.addressLine2, personal.postalCode,
    personal.fullName, personal.legalFirstName && personal.legalLastName ? `${personal.legalFirstName} ${personal.legalLastName}` : '']
    .filter((value) => value.length >= 4).sort((a, b) => b.length - a.length);
  return (value: string) => {
    if (restrictedQuestion(normalizeText(value))) return '';
    for (const item of privateValues) value = value.replace(new RegExp(item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[redacted]');
    return value.replace(/https?:\/\/[^\s<>"']+/gi, (part) => {
      try {
        const url = new URL(part);
        return url.username || url.password ? '[redacted]' : url.origin + url.pathname;
      } catch { return '[redacted]'; }
    }).replace(/\bsk-[A-Za-z0-9_-]{12,500}\b/g, '[redacted]')
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[redacted]')
      .replace(/(?<![\w$])(?:\+\d{1,3}[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4}(?!\d)/g, '[redacted]');
  };
}

export function buildApplicantContext(profile: ApplicantProfile,
  preferences: ContextPreferences, applicantNotes: string, documents?: ResumeContextSource, excluded: readonly DocumentSection[] = [],
  references: readonly { questionId: string; answer: string }[] = [], questions = '',
  grounding?: { questions: readonly { id: string; text: string }[]; job: string; jobPayload: unknown }) {
  const { professional, workExperience, education, skills } = profile;
  // A tailored CV supplies the professional record. Profile links can supplement it without merging histories.
  const useProfileHistory = !documents?.tailored && !documents?.blocked;
  const safe = professionalTextFilter(profile);
  const portfolioLinks = [...new Set([professional.portfolioUrl, professional.githubUrl, professional.gitLabUrl, professional.websiteUrl]
    .filter((value) => value && !professionalUrlWarning(value, 'PORTFOLIO_URL'))
    .map((value) => {
      const url = new URL(value);
      return url.origin + url.pathname;
    }))];
  const base = {
    professionalTitle: useProfileHistory ? safe(professional.currentJobTitle) : '',
    company: useProfileHistory ? safe(professional.currentCompany) : '',
    ...(preferences.includeSummary && useProfileHistory ? { summary: safe(professional.summary) } : {}),
    yearsOfExperience: useProfileHistory ? professional.yearsOfExperience : null,
    ...(portfolioLinks.length ? { portfolioLinks } : {}),
    ...(applicantNotes.trim() ? { additionalFacts: safe(applicantNotes) } : {}),
    ...(preferences.includeWork && useProfileHistory ? { workExperience: workExperience.map(({ company, jobTitle, startDate, endDate, currentlyEmployed, description, responsibilities }) =>
      ({ company: safe(company), jobTitle: safe(jobTitle), startDate, endDate, currentlyEmployed,
        description: safe(description), responsibilities: safe(responsibilities) })) } : {}),
    ...(preferences.includeEducation && useProfileHistory ? { education: education.map(({ school, degreeType, fieldOfStudy, description }) =>
      ({ school: safe(school), degreeType, fieldOfStudy: safe(fieldOfStudy), description: safe(description) })) } : {}),
    ...(preferences.includeSkills && useProfileHistory ? {
      technicalSkills: [skills.technical, skills.programmingLanguages, skills.frameworks, skills.tools].flat().map(safe).filter(Boolean),
      certifications: skills.certifications.map(safe).filter(Boolean),
    } : {}),
    ...(references.length && !documents?.blocked ? { savedAnswers: references.map(({ questionId, answer }) => ({ questionId, answer: safe(answer) }))
      .filter(({ answer }) => Boolean(answer)) } : {}),
  };
  const knownFacts = [base.professionalTitle, base.company, base.summary ?? '', base.additionalFacts ?? '',
    ...base.workExperience?.flatMap(({ description, responsibilities, jobTitle, company }) => [description, responsibilities, jobTitle, company]) ?? [],
    ...base.education?.flatMap(({ school, description, fieldOfStudy }) => [school, description, fieldOfStudy]) ?? [],
    ...base.technicalSkills ?? [], ...base.certifications ?? [], ...base.savedAnswers?.map(({ answer }) => answer) ?? []];
  if (!documents?.documents.length) return { ...base, documentContext: undefined, resumeEvidence: undefined };
  const sections = readableResumeSections(documents, knownFacts, safe, excluded, !documents.tailored);
  if (!documents.tailored) return { ...base,
    documentContext: buildResumeContext(documents, knownFacts, safe, excluded, questions, sections), resumeEvidence: undefined };
  const size = (value: string) => new TextEncoder().encode(value).length;
  // Reserve space for the chat instructions, output and one factual correction using the same sources.
  const questionBytes = grounding ? Math.max(0, ...grounding.questions.map(({ text }) => size(JSON.stringify(text)))) : 0;
  const budget = 32_768 - size(JSON.stringify(grounding?.jobPayload ?? '')) - size(JSON.stringify(base)) - questionBytes - 8_000;
  const characters = sections.map(({ text }) => text).join('\n\n').length;
  const exclusion = excluded.length ? 'Some resume sections were excluded from the request.' : undefined;
  if (!grounding || characters <= documents.limit && size(JSON.stringify(documentEvidence(sections))) <= budget) return { ...base,
    documentContext: { tailored: true as const, sections, warning: exclusion }, resumeEvidence: undefined };
  const index = indexResumeEvidence(sections);
  const priority = (question: string) => (passage: ResumePassage) =>
    (researchFindingQuestion(question) || asksForImplementationOutcome(question)) && isDocumentedExperience(question, passage.text) ? 12 : 0;
  const resumeEvidence: Record<string, ResumePassage[]> = Object.fromEntries(grounding.questions.map(({ id, text }) => {
    let remaining = budget;
    const passages = selectResumeEvidence(index, text, grounding.job, documents.limit, true, priority(text)).filter(({ id, section, text }) => {
      const length = size(JSON.stringify({ id, section, text })) + 1;
      if (length > remaining) return false;
      remaining -= length;
      return true;
    });
    return [id, passages];
  }));
  const initialResumeEvidence = Object.fromEntries(grounding.questions.map(({ id, text }) => {
    const selected = new Set(selectResumeEvidence(index, text, grounding.job, documents.limit, false, priority(text)).map(({ id }) => id));
    const available = resumeEvidence[id] ?? [];
    const initial = available.filter(({ id }) => selected.has(id));
    return [id, initial.length ? initial.map(({ id }) => id) : available.slice(0, 7).map(({ id }) => id)];
  }));
  return { ...base, documentContext: { tailored: true as const, sections: [],
    warning: 'The full resume exceeded the context budget. Relevant passages were included.' }, resumeEvidence, initialResumeEvidence };
}

type BuiltApplicantContext = ReturnType<typeof buildApplicantContext>;
export type ApplicantContext = Omit<BuiltApplicantContext, 'documentContext' | 'resumeEvidence'> &
  Partial<Pick<BuiltApplicantContext, 'documentContext' | 'resumeEvidence'>> & { initialResumeEvidence?: Record<string, string[]> };

function documentEvidence(sections: readonly ResumeSection[]) {
  return sections.flatMap(({ text, section, document }) =>
    (document !== 'Resume' ? [text] : section === 'Work experience' ? employmentPassages(text) : text.split(/\n\s*\n/))
      .map((part) => ({ text: part, section, document })))
    .map(({ document, ...part }, index) => ({ ...part, id: `${document === 'Resume' ? 'R' : 'D'}${index + 1}`, questionId: undefined }));
}

export function applicantEvidence(applicant: ApplicantContext) {
  const facts = [applicant.professionalTitle, applicant.company, applicant.summary, applicant.additionalFacts,
    ...applicant.portfolioLinks ?? [], ...applicant.technicalSkills ?? [], ...applicant.certifications ?? [],
    ...applicant.workExperience?.flatMap(({ company, jobTitle, description, responsibilities }) => [company, jobTitle, description, responsibilities]) ?? [],
    ...applicant.education?.flatMap(({ school, description, degreeType, fieldOfStudy }) => [school, description, degreeType, fieldOfStudy]) ?? [],
  ].flatMap((text) => text?.trim() ? [text.trim()] : []);
  return [
    ...facts.map((text, index) => ({ id: `S${index + 1}`, text, questionId: undefined, section: undefined })),
    ...documentEvidence(applicant.documentContext?.sections ?? []),
    ...applicant.savedAnswers?.map(({ questionId, answer }) => ({ id: `saved-${questionId}`, text: answer, questionId, section: undefined })) ?? [],
  ];
}

export function relevantApplicantEvidence(applicant: ApplicantContext, questionId: string) {
  const facts = applicantEvidence(applicant).filter((fact) => !fact.questionId || fact.questionId === questionId);
  const passages = applicant.resumeEvidence?.[questionId];
  if (passages) return [...passages.map((passage) => ({ ...passage, questionId: undefined })),
    ...facts.filter(({ section }) => !section)];
  return facts;
}
