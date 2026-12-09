import {
  answers, degreeTypes, employmentTypes, salaryPeriods, workArrangements,
  emptyEducation, emptyEmployment, emptyProfile, emptySavedAnswer,
  type ApplicantProfile, type ProfileCollection, type ProfileData,
} from '../../models/profile';
import { answerCategories, answerScopes, answerSources, emptyLibraryMetadata } from '../../models/saved-answer';
import { normalizeQuestion } from '../../core/classification/SavedAnswerContext';

export class ProfileValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super('Review the profile data.');
  }
}

export const profileSchemaVersion = 1;
const uuidPattern = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const tagKey = (tag: string) => tag.trim().normalize('NFKC').toLowerCase();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkKeys(value: Record<string, unknown>, shape: object, path: string, issues: string[]) {
  if (Object.keys(value).some((key) => !Object.hasOwn(shape, key))) {
    issues.push(`${path} contains an unsupported field.`);
  }
}

type FieldShape = string | boolean | number | null | { [field: string]: FieldShape } | readonly FieldShape[];

// The shape projects known fields and supplies defaults for omitted optional data.
function readFields(value: unknown, shape: FieldShape, path: string, issues: string[]): unknown {
  if (Array.isArray(shape)) {
    if (value === undefined) return [];
    if (Array.isArray(value)) return value.map((item, index) => readFields(item, shape[0], `${path} ${index + 1}`, issues));
    issues.push(`${path} must be a list.`);
    return [];
  }
  if (isRecord(shape)) {
    const record = isRecord(value) ? value : {};
    if (value !== undefined && !isRecord(value)) issues.push(`${path} must be an object.`);
    checkKeys(record, shape, path, issues);
    return Object.fromEntries(Object.entries(shape).filter(([key]) => !['library', 'contextUpdatedAt'].includes(key) || Object.hasOwn(record, key)).map(([key, field]) => [
      key, readFields(Object.hasOwn(record, key) ? record[key] : undefined, field as FieldShape, `${path}.${key}`, issues),
    ]));
  }
  if (value === undefined) return shape;
  if (shape === null ? value === null || (typeof value === 'number' && Number.isFinite(value)) : typeof value === typeof shape) {
    return typeof value === 'string' && !/\.savedAnswers \d+\.(?:answer|question)$/.test(path) ? value.trim() : value;
  }
  issues.push(`${path} has an invalid value type.`);
  return shape;
}

const defaults = emptyProfile();
const profileShape = {
  ...defaults,
  personal: { ...defaults.personal },
  professional: { ...defaults.professional },
  eligibility: { ...defaults.eligibility },
  skills: Object.fromEntries(Object.keys(defaults.skills).map((key) => [key, ['']])),
  jobPreferences: { ...defaults.jobPreferences, desiredJobTitles: [''], employmentTypes: [''], workArrangements: [''], preferredLocations: [''] },
  workExperience: [{ ...emptyEmployment('') }],
  education: [{ ...emptyEducation('') }],
  savedAnswers: [{ ...emptySavedAnswer('', ''), keywords: [''], companyScope: '', jobScope: '', lastUsedAt: '',
    library: { ...emptyLibraryMetadata, usageEvents: [''] } }],
  id: '', createdAt: '', updatedAt: '', contextUpdatedAt: '',
} satisfies FieldShape;

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validTimestamp(value: string) {
  const date = new Date(value);
  return timestampPattern.test(value) && Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function validUrl(value: string) {
  if (!/^https?:\/\//i.test(value) || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function checkDates(issue: (message: string) => void, label: string, start: string, end: string, current: boolean) {
  if ((start && !validDate(start)) || (end && !validDate(end))) issue(`${label} dates must be real dates in YYYY-MM-DD format.`);
  if (start && end && start > end) issue(`${label} end date cannot precede its start date.`);
  if (end && current) issue(`${label} cannot have an end date while marked current.`);
}

function checkTags(tags: string[], label: string, issue: (message: string) => void) {
  const keys = tags.map(tagKey);
  if (keys.includes('') || new Set(keys).size !== keys.length) issue(`${label} must contain unique, non-empty entries.`);
}

function checkChoice(value: string, choices: readonly string[], label: string, issue: (message: string) => void) {
  if (!choices.includes(value)) issue(`${label} has an unsupported choice.`);
}

function checkIdentifiers(ids: string[], label: string, issue: (message: string) => void) {
  if (ids.some((id) => !uuidPattern.test(id)) || new Set(ids.map((id) => id.toLowerCase())).size !== ids.length) {
    issue(`${label} must have unique UUIDs.`);
  }
}

function checkTimestamps(label: string, createdAt: string, updatedAt: string, issue: (message: string) => void) {
  if (!validTimestamp(createdAt) || !validTimestamp(updatedAt) || createdAt > updatedAt) issue(`${label} has invalid timestamps.`);
}

export function validateProfile(data: ProfileData): string[] {
  const issues: string[] = [];
  const issue = (message: string) => issues.push(message);
  const { personal, professional, jobPreferences: preferences, eligibility, savedAnswers } = data;
  if (!data.name.trim()) issue('Profile name is required.');
  if (personal.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(personal.email)) issue('Enter a valid email address.');
  if (professional.yearsOfExperience !== null && (!Number.isFinite(professional.yearsOfExperience) || professional.yearsOfExperience < 0)) {
    issue('Years of experience must be a non-negative number.');
  }
  for (const [label, url] of [['LinkedIn', professional.linkedInUrl], ['GitHub', professional.githubUrl], ['Portfolio', professional.portfolioUrl],
    ['Personal website', professional.websiteUrl], ['GitLab', professional.gitLabUrl], ['Professional blog', professional.blogUrl],
    ['Other professional link', professional.otherProfessionalUrl]]) {
    if (url && !validUrl(url)) issue(`${label} needs a valid HTTP or HTTPS URL.`);
  }

  data.workExperience.forEach((record, index) => {
    const label = `Employment record ${index + 1}`;
    checkDates(issue, label, record.startDate, record.endDate, record.currentlyEmployed);
    if (record.employmentType) checkChoice(record.employmentType, employmentTypes, label, issue);
  });
  data.education.forEach((record, index) => {
    const label = `Education record ${index + 1}`;
    checkDates(issue, label, record.startDate, record.endDate, record.currentlyStudying);
    if (record.degreeType) checkChoice(record.degreeType, degreeTypes, label, issue);
    if (record.gpa !== null && (!Number.isFinite(record.gpa) || record.gpa < 0)) issue(`${label} GPA must be a non-negative number.`);
  });
  checkIdentifiers([...data.workExperience, ...data.education, ...savedAnswers].map(({ id }) => id), 'Profile records', issue);
  for (const [category, tags] of Object.entries(data.skills)) checkTags(tags, `Skills (${category})`, issue);

  const { salaryMinimum, salaryMaximum } = preferences;
  if ([salaryMinimum, salaryMaximum].some((value) => value !== null && (!Number.isFinite(value) || value < 0))) issue('Salary amounts must be non-negative numbers.');
  if (salaryMinimum !== null && salaryMaximum !== null && salaryMinimum > salaryMaximum) issue('Minimum salary cannot exceed maximum salary.');
  if (preferences.availableStartDate && !validDate(preferences.availableStartDate)) issue('Available start date must be a real date.');
  if (preferences.salaryPeriod) checkChoice(preferences.salaryPeriod, salaryPeriods, 'Salary period', issue);
  if (preferences.employmentTypes.some((type) => !employmentTypes.includes(type))) issue('Choose supported employment types.');
  if (preferences.workArrangements.some((type) => !workArrangements.includes(type))) issue('Choose supported work arrangements.');
  checkTags(preferences.desiredJobTitles, 'Desired job titles', issue);
  checkTags(preferences.preferredLocations, 'Preferred locations', issue);
  checkTags(preferences.employmentTypes, 'Employment types', issue);
  checkTags(preferences.workArrangements, 'Work arrangements', issue);
  for (const [label, answer] of [
    ['Willingness to relocate', preferences.willingToRelocate], ['Willingness to travel', preferences.willingToTravel],
    ['Work authorization', eligibility.authorizedToWork], ['Sponsorship now', eligibility.requiresSponsorshipNow],
    ['Future sponsorship', eligibility.requiresSponsorshipInFuture],
  ] as const) checkChoice(answer, answers, label, issue);

  savedAnswers.forEach((answer, index) => {
    if (answer.lastUsedAt && !validTimestamp(answer.lastUsedAt)) issue('A saved answer has an invalid last-used timestamp.');
    const label = `Saved answer ${index + 1}`;
    if (!answer.question.trim() || !answer.answer.trim()) issue(`${label} needs both a question and an answer.`);
    checkTags(answer.keywords, `${label} keywords`, issue);
    checkTimestamps(label, answer.createdAt, answer.updatedAt, issue);
    if (answer.library) {
      const meta = answer.library;
      checkIdentifiers([meta.profileId], `${label} profile`, issue);
      checkChoice(meta.source, answerSources, label, issue);
      checkChoice(meta.scope, answerScopes, label, issue);
      checkChoice(meta.semanticCategory, answerCategories, label, issue);
      if (meta.normalizedQuestion !== normalizeQuestion(answer.question) ||
        !Number.isSafeInteger(meta.usageCount) || meta.usageCount < 0 ||
        meta.reviewedAt && !validTimestamp(meta.reviewedAt) || meta.approved && !meta.reviewedAt ||
        meta.usageEvents.length > 128 || meta.usageEvents.some((event) => !/^[\w.-]{1,180}$/.test(event))) {
        issue(`${label} has invalid library metadata.`);
      }
    }
  });
  return issues;
}

export function parseProfile(value: unknown, label = 'Profile'): ApplicantProfile {
  const issues: string[] = [];
  const profile = readFields(value, profileShape, label, issues) as ApplicantProfile;
  issues.push(...validateProfile(profile));
  checkIdentifiers([profile.id], label, (message) => issues.push(message));
  checkTimestamps(label, profile.createdAt, profile.updatedAt, (message) => issues.push(message));
  if (profile.contextUpdatedAt && !validTimestamp(profile.contextUpdatedAt)) issues.push('The profile has an invalid context timestamp.');
  if (profile.savedAnswers.some(({ library }) => library && library.profileId !== profile.id)) issues.push('A saved answer belongs to a different applicant.');
  if (issues.length) throw new ProfileValidationError(issues);
  return profile;
}

export function parseProfileCollection(value: unknown): ProfileCollection {
  if (!isRecord(value) || !Array.isArray(value.profiles)) throw new ProfileValidationError(['Expected an ApplyPilot profile collection.']);
  const { schemaVersion, profiles: input } = value;
  if (schemaVersion !== 0 && schemaVersion !== profileSchemaVersion) throw new ProfileValidationError(['This profile schema version is unsupported.']);

  // Version 0 allowed an omitted active selection. Optional fields use the current defaults.
  const activeProfileId = schemaVersion === 0 ? value.activeProfileId ?? null : value.activeProfileId;
  const issues: string[] = [];
  checkKeys(value, { schemaVersion: 1, profiles: [], activeProfileId: null }, 'Profile collection', issues);
  if (issues.length) throw new ProfileValidationError(issues);
  const profiles = input.map((profile, index) => parseProfile(profile, `Profile ${index + 1}`));
  checkIdentifiers(profiles.map(({ id }) => id), 'Profiles', (message) => issues.push(message));
  if (activeProfileId !== null && (typeof activeProfileId !== 'string' || !profiles.some(({ id }) => id === activeProfileId))) {
    issues.push('The active profile does not match a profile in the collection.');
  }
  if (issues.length) throw new ProfileValidationError(issues);
  return { schemaVersion: profileSchemaVersion, profiles, activeProfileId: activeProfileId as string | null };
}
