import type { ApplicantProfile } from '../../models/profile';
import type { ContextPreferences } from '../../models/ai';
import { restrictedQuestion } from '../classification/AliasRegistry';
import { normalizeText } from '../classification/TextNormalizer';
import { buildResumeContext, type ResumeContextSource } from '../documents/ResumeContext';
import type { DocumentSection } from '../documents/Text';
import { professionalUrlWarning } from '../classification/ProfessionalUrl';

export function buildApplicantContext(profile: ApplicantProfile,
  preferences: ContextPreferences, applicantNotes: string, documents?: ResumeContextSource, excluded: readonly DocumentSection[] = [],
  references: readonly { questionId: string; answer: string }[] = []) {
  const { personal, professional, workExperience, education, skills } = profile;
  const privateValues = [personal.email, personal.phone, personal.addressLine1, personal.addressLine2, personal.postalCode]
    .filter((value) => value.length >= 4).sort((a, b) => b.length - a.length);
  const safe = (value: string) => {
    if (restrictedQuestion(normalizeText(value))) return '';
    for (const item of privateValues) value = value.replace(new RegExp(item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[redacted]');
    return value.replace(/\bsk-[A-Za-z0-9_-]{12,500}\b/g, '[redacted]')
      .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[redacted]')
      .replace(/(?<!\w)\+?\d[\d(). -]{7,}\d(?!\w)/g, (number) => number.replace(/\D/g, '').length >= 9 ? '[redacted]' : number);
  };
  const portfolioLinks = [...new Set([professional.portfolioUrl, professional.githubUrl, professional.gitLabUrl, professional.websiteUrl]
    .filter((value) => value && !professionalUrlWarning(value, 'PORTFOLIO_URL'))
    .map((value) => {
      const url = new URL(value);
      return url.origin + url.pathname;
    }))];
  const base = {
    professionalTitle: safe(professional.currentJobTitle), company: safe(professional.currentCompany),
    ...(preferences.includeSummary ? { summary: safe(professional.summary) } : {}),
    yearsOfExperience: professional.yearsOfExperience,
    ...(portfolioLinks.length ? { portfolioLinks } : {}),
    ...(applicantNotes.trim() ? { additionalFacts: safe(applicantNotes) } : {}),
    ...(preferences.includeWork ? { workExperience: workExperience.map(({ company, jobTitle, startDate, endDate, currentlyEmployed, description, responsibilities }) =>
      ({ company: safe(company), jobTitle: safe(jobTitle), startDate, endDate, currentlyEmployed,
        description: safe(description), responsibilities: safe(responsibilities) })) } : {}),
    ...(preferences.includeEducation ? { education: education.map(({ school, degreeType, fieldOfStudy, description }) =>
      ({ school: safe(school), degreeType, fieldOfStudy: safe(fieldOfStudy), description: safe(description) })) } : {}),
    ...(preferences.includeSkills ? {
      technicalSkills: [skills.technical, skills.programmingLanguages, skills.frameworks, skills.tools].flat().map(safe).filter(Boolean),
      certifications: skills.certifications.map(safe).filter(Boolean),
    } : {}),
    ...(references.length ? { savedAnswers: references.map(({ questionId, answer }) => ({ questionId, answer: safe(answer) }))
      .filter(({ answer }) => Boolean(answer)) } : {}),
  };
  const knownFacts = [base.professionalTitle, base.company, base.summary ?? '', base.additionalFacts ?? '',
    ...base.workExperience?.flatMap(({ description, responsibilities, jobTitle, company }) => [description, responsibilities, jobTitle, company]) ?? [],
    ...base.education?.flatMap(({ school, description, fieldOfStudy }) => [school, description, fieldOfStudy]) ?? [],
    ...base.technicalSkills ?? [], ...base.certifications ?? [], ...base.savedAnswers?.map(({ answer }) => answer) ?? []];
  return { ...base, ...(documents ? { documentContext: buildResumeContext(documents, knownFacts, safe, excluded) } : {}) };
}

export type ApplicantContext = ReturnType<typeof buildApplicantContext>;
