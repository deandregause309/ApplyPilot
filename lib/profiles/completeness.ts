import type { ProfileData } from '../../models/profile';

export function profileCompleteness(profile: ProfileData): number {
  const { personal, professional, workExperience, education, skills, jobPreferences } = profile;
  const fields = [
    personal.legalFirstName.trim(), personal.legalLastName.trim(), personal.email.trim(), personal.phone.trim(),
    professional.currentJobTitle.trim(), professional.summary.trim(), professional.yearsOfExperience !== null,
    [professional.linkedInUrl, professional.githubUrl, professional.portfolioUrl, professional.websiteUrl].some((url) => url.trim()),
    workExperience.some((record) => record.company.trim() && record.jobTitle.trim()),
    education.some((record) => record.school.trim() && record.degreeType),
    Object.values(skills).some((tags) => tags.length > 0),
    jobPreferences.desiredJobTitles.length > 0,
    jobPreferences.workArrangements.length > 0 || jobPreferences.preferredLocations.length > 0,
  ];
  return Math.round(100 * fields.filter(Boolean).length / fields.length);
}
