import type { AnswerValue, RecordBinding } from '../../models/classification';
import type { ApplicantProfile, Answer } from '../../models/profile';
import type { ScannedField } from '../../models/field';
import { countryMention } from './FieldClassifier';
import { semanticFields, type SemanticField } from './SemanticFieldRegistry';
import { normalizeText } from './TextNormalizer';

export type ProfileValue = {
  value: AnswerValue | null;
  source: 'profile' | 'derived';
  warning?: string;
};

const direct = {
  FIRST_NAME: (p) => p.personal.legalFirstName, LEGAL_FIRST_NAME: (p) => p.personal.legalFirstName,
  LAST_NAME: (p) => p.personal.legalLastName, LEGAL_LAST_NAME: (p) => p.personal.legalLastName,
  MIDDLE_NAME: (p) => p.personal.middleName, PREFERRED_NAME: (p) => p.personal.preferredName, EMAIL: (p) => p.personal.email,
  PHONE: (p) => p.personal.phone, PHONE_COUNTRY_CODE: (p) => p.personal.countryCallingCode,
  ADDRESS_LINE_1: (p) => p.personal.addressLine1, ADDRESS_LINE_2: (p) => p.personal.addressLine2,
  CITY: (p) => p.personal.city, STATE: (p) => p.personal.stateOrProvince, POSTAL_CODE: (p) => p.personal.postalCode,
  COUNTRY: (p) => p.personal.country, CURRENT_TITLE: (p) => p.professional.currentJobTitle,
  CURRENT_COMPANY: (p) => p.professional.currentCompany, PROFESSIONAL_SUMMARY: (p) => p.professional.summary,
  YEARS_OF_EXPERIENCE: (p) => p.professional.yearsOfExperience, LINKEDIN_URL: (p) => p.professional.linkedInUrl,
  GITHUB_URL: (p) => p.professional.githubUrl, PORTFOLIO_URL: (p) => p.professional.portfolioUrl,
  PERSONAL_WEBSITE_URL: (p) => p.professional.websiteUrl,
  GITLAB_URL: (p) => p.professional.gitLabUrl, PROFESSIONAL_BLOG_URL: (p) => p.professional.blogUrl,
  OTHER_PROFESSIONAL_URL: (p) => p.professional.otherProfessionalUrl,
  TECHNICAL_SKILLS: (p) => p.skills.technical, PROGRAMMING_LANGUAGES: (p) => p.skills.programmingLanguages,
  FRAMEWORKS: (p) => p.skills.frameworks, TOOLS_AND_TECHNOLOGIES: (p) => p.skills.tools,
  SPOKEN_LANGUAGES: (p) => p.skills.spokenLanguages, CERTIFICATIONS: (p) => p.skills.certifications,
  DESIRED_JOB_TITLE: (p) => p.jobPreferences.desiredJobTitles, DESIRED_EMPLOYMENT_TYPE: (p) => p.jobPreferences.employmentTypes,
  PREFERRED_WORK_ARRANGEMENT: (p) => p.jobPreferences.workArrangements, PREFERRED_LOCATION: (p) => p.jobPreferences.preferredLocations,
  WILLING_TO_RELOCATE: (p) => booleanAnswer(p.jobPreferences.willingToRelocate),
  EXPECTED_SALARY_MIN: (p) => p.jobPreferences.salaryMinimum, EXPECTED_SALARY_MAX: (p) => p.jobPreferences.salaryMaximum,
  SALARY_CURRENCY: (p) => p.jobPreferences.salaryCurrency, SALARY_PERIOD: (p) => p.jobPreferences.salaryPeriod,
  NOTICE_PERIOD: (p) => p.jobPreferences.noticePeriod, AVAILABLE_START_DATE: (p) => p.jobPreferences.availableStartDate,
  WILLING_TO_TRAVEL: (p) => booleanAnswer(p.jobPreferences.willingToTravel),
} satisfies Partial<Record<SemanticField, (profile: ApplicantProfile) => AnswerValue | null>>;

function booleanAnswer(answer: Answer): boolean | null {
  return answer === 'unspecified' ? null : answer === 'yes';
}

function present(value: AnswerValue | null): AnswerValue | null {
  return value === '' || (Array.isArray(value) && !value.length) ? null : value;
}

export function recordKind(semantic: SemanticField) {
  const category = semanticFields[semantic].category;
  return category === 'Work experience' ? 'employment' : category === 'Education' ? 'education' : null;
}

export function recordKey(field: ScannedField, semantic: SemanticField) {
  const kind = recordKind(semantic);
  return kind ? [kind, field.frameId, field.sectionId ?? field.groupId ?? field.id].join(':') : null;
}

export function suggestRecordBinding(field: ScannedField, semantic: SemanticField, profile: ApplicantProfile | null): RecordBinding | null {
  const kind = recordKind(semantic);
  const section = normalizeText(field.section);
  if (!kind || !section || !profile) return null;
  const matches = kind === 'employment'
    ? profile.workExperience.filter(({ company }) => normalizeText(company) === section)
    : profile.education.filter(({ school }) => normalizeText(school) === section);
  return matches.length === 1 && matches[0] ? { kind, recordId: matches[0].id } : null;
}

function dateComponent(date: string, semantic: SemanticField) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return semantic.endsWith('_MONTH') ? Number(date.slice(5, 7)) : semantic.endsWith('_YEAR') ? Number(date.slice(0, 4)) : date;
}

function recordValue(profile: ApplicantProfile, semantic: SemanticField, binding: RecordBinding | null): ProfileValue {
  const kind = recordKind(semantic);
  if (!binding || kind !== binding.kind) return { value: null, source: 'profile', warning: 'Select the applicable profile record.' };
  let value: AnswerValue | null;
  if (binding.kind === 'employment') {
    const item = profile.workExperience.find(({ id }) => id === binding.recordId);
    if (!item) return { value: null, source: 'profile', warning: 'The selected employment record is unavailable.' };
    switch (semantic) {
      case 'EMPLOYMENT_COMPANY': value = item.company; break;
      case 'EMPLOYMENT_TITLE': value = item.jobTitle; break;
      case 'EMPLOYMENT_TYPE': value = item.employmentType; break;
      case 'EMPLOYMENT_LOCATION': value = item.location; break;
      case 'EMPLOYMENT_DESCRIPTION': value = item.description; break;
      case 'EMPLOYMENT_RESPONSIBILITIES': value = item.responsibilities; break;
      case 'CURRENTLY_EMPLOYED': value = item.currentlyEmployed ? true : item.endDate ? false : null; break;
      default: value = dateComponent(semantic.includes('_START_') ? item.startDate : item.endDate, semantic);
    }
  } else {
    const item = profile.education.find(({ id }) => id === binding.recordId);
    if (!item) return { value: null, source: 'profile', warning: 'The selected education record is unavailable.' };
    switch (semantic) {
      case 'EDUCATION_SCHOOL': value = item.school; break;
      case 'EDUCATION_DEGREE': value = item.degreeType; break;
      case 'FIELD_OF_STUDY': value = item.fieldOfStudy; break;
      case 'EDUCATION_DESCRIPTION': value = item.description; break;
      case 'GPA': value = item.gpa; break;
      case 'CURRENTLY_STUDYING': value = item.currentlyStudying ? true : item.endDate ? false : null; break;
      default: value = dateComponent(semantic.includes('_START_') ? item.startDate : item.endDate, semantic);
    }
  }
  return { value: present(value), source: /_(MONTH|YEAR)$/.test(semantic) ? 'derived' : 'profile' };
}

function eligibilityValue(profile: ApplicantProfile, semantic: SemanticField, field: ScannedField): ProfileValue {
  const { eligibility } = profile;
  const question = normalizeText(field.question ?? field.label);
  const country = countryMention(question);
  const suppliedCountry = normalizeText(eligibility.employmentCountry);
  const stored = countryMention(suppliedCountry) ?? suppliedCountry;
  const unsupportedCountry = /\b(?:work|employment|sponsorship) (?:in|for) (?:the )?[\p{L}]+\b/u.test(question) &&
    !country && !question.includes(' in the future') && !/\b(?:this|your|our) country\b/.test(question) &&
    !question.includes(' in this role') && !(suppliedCountry && question.endsWith(' ' + suppliedCountry));
  const source = semantic === 'COMBINED_SPONSORSHIP' ? 'derived' : 'profile';
  if (!stored || (country && country !== stored) || unsupportedCountry || /\b(any country|multiple countries|all countries)\b/.test(question)) {
    return { value: null, source, warning: 'The profile must explicitly cover the question’s employment country.' };
  }
  const current = booleanAnswer(eligibility.requiresSponsorshipNow);
  const future = booleanAnswer(eligibility.requiresSponsorshipInFuture);
  const combined = current === true || future === true ? true : current === false && future === false ? false : null;
  const values = {
    WORK_AUTHORIZATION: booleanAnswer(eligibility.authorizedToWork), CURRENT_SPONSORSHIP: current,
    FUTURE_SPONSORSHIP: future, COMBINED_SPONSORSHIP: combined, WORK_AUTHORIZATION_DETAILS: eligibility.details,
  } as Partial<Record<SemanticField, AnswerValue | null>>;
  let value = values[semantic] ?? null;
  const warning = country ? undefined : 'Confirm that this question refers to the employment country in the profile.';
  if (typeof value === 'boolean' && /\b(not|never|without|unable|ineligible)\b/.test(question)) {
    if (/\b(?:you (?:are )?not (?:legally )?authori[sz]ed|you (?:do |will )?not (?:need|require))\b/.test(question) &&
      !/\b(without|never|unless|except|and not|or not)\b/.test(question)) value = !value;
    else return { value: null, source, warning: 'Confirm the meaning of this negatively worded question manually.' };
  }
  return { value: present(value), source, warning };
}

const accessors: Partial<Record<SemanticField, (profile: ApplicantProfile) => AnswerValue | null>> = direct;
export function mapProfileField(profile: ApplicantProfile | null, semantic: SemanticField, field: ScannedField, binding: RecordBinding | null): ProfileValue {
  if (!profile) return { value: null, source: 'profile', warning: 'Select an applicant profile.' };
  if (recordKind(semantic)) return recordValue(profile, semantic, binding);
  if (semanticFields[semantic].category === 'Employment eligibility') return eligibilityValue(profile, semantic, field);
  if (semantic === 'FULL_NAME') {
    const { fullName, legalFirstName, middleName, legalLastName, nameSuffix } = profile.personal;
    if (fullName?.trim()) return { value: fullName.trim(), source: 'profile' };
    return { value: legalFirstName && legalLastName ? [legalFirstName, middleName, legalLastName, nameSuffix].filter(Boolean).join(' ') : null, source: 'derived' };
  }
  if (semantic === 'CURRENT_COMPANY' && !profile.professional.currentCompany.trim()) {
    const current = profile.workExperience.filter(({ currentlyEmployed, endDate }) => currentlyEmployed && !endDate);
    return { value: current.length === 1 ? current[0]?.company.trim() || null : null, source: 'derived' };
  }
  if (semantic === 'CURRENT_LOCATION') {
    const { city, stateOrProvince, country } = profile.personal;
    const wording = normalizeText(field.question ?? field.label);
    const region = /\bcity and (?:state|province)\b/.test(wording);
    const nation = /\bcity and country\b/.test(wording);
    const complete = city && (!region || stateOrProvince) && (!(nation || field.adapter?.control === 'search-location') || country);
    const parts = region ? [city, stateOrProvince] : nation ? [city, country] : [city, stateOrProvince, country];
    return { value: complete ? parts.filter(Boolean).join(', ') : null, source: 'derived' };
  }
  if (semantic === 'EXPECTED_SALARY') {
    const { salaryMinimum, salaryMaximum } = profile.jobPreferences;
    const value = salaryMinimum !== null && salaryMaximum !== null
      ? salaryMinimum === salaryMaximum ? salaryMinimum : salaryMinimum + '–' + salaryMaximum
      : null;
    return { value, source: 'derived' };
  }
  if (semantic === 'ADDRESS_LINE_1' && field.autocomplete?.toLowerCase().split(/\s+/).includes('street-address')) {
    const { addressLine1, addressLine2 } = profile.personal;
    return { value: addressLine1 ? [addressLine1, addressLine2].filter(Boolean).join(field.type === 'textarea' ? '\n' : ', ') : null, source: 'derived' };
  }
  return { value: present(accessors[semantic]?.(profile) ?? null), source: 'profile' };
}
