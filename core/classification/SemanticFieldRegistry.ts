import type { FieldType } from '../../models/field';

const text = ['text', 'textarea', 'editable', 'search'] as const;
const choice = ['select', 'combobox', 'listbox', 'radio', 'checkbox', 'multiselect'] as const;
const formats = {
  text: [...text, ...choice], long: [...text], email: [...text, 'email'], phone: [...text, 'tel', 'number', ...choice],
  number: [...text, 'number', ...choice], url: [...text, 'url'], date: [...text, 'date', 'month', ...choice],
  boolean: [...text, ...choice], list: [...text, ...choice], file: ['file'], special: [...text, ...choice, 'email', 'tel', 'url', 'number', 'date', 'month', 'time'],
} as const satisfies Record<string, readonly FieldType[]>;

type Format = keyof typeof formats;
function fields<T extends Record<string, readonly [string, Format, string?]>>(category: string, definitions: T, sensitive = false, review = sensitive) {
  return Object.fromEntries(Object.entries(definitions).map(([id, [name, format, mapping]]) => [
    id, { id, name, category, format, mapping: mapping ?? null, sensitive, review, types: formats[format] as readonly FieldType[] },
  ])) as Record<keyof T, { id: string; name: string; category: string; format: Format; mapping: string | null; sensitive: boolean; review: boolean; types: readonly FieldType[] }>;
}

export const semanticFields = {
  ...fields('Personal', {
    FIRST_NAME: ['First name','text','personal.legalFirstName'], LEGAL_FIRST_NAME: ['Legal first name','text','personal.legalFirstName'],
    MIDDLE_NAME: ['Middle name','text','personal.middleName'], LAST_NAME: ['Last name','text','personal.legalLastName'],
    LEGAL_LAST_NAME: ['Legal last name','text','personal.legalLastName'], PREFERRED_NAME: ['Preferred name','text','personal.preferredName'],
    FULL_NAME: ['Full name','text','personal legal name components'], EMAIL: ['Email','email','personal.email'],
    PHONE: ['Phone','phone','personal.phone + countryCallingCode'], PHONE_COUNTRY_CODE: ['Phone country code','phone','personal.countryCallingCode'],
    ADDRESS_LINE_1: ['Address line 1','text','personal.addressLine1'], ADDRESS_LINE_2: ['Address line 2','text','personal.addressLine2'],
    CITY: ['City','text','personal.city'], STATE: ['State or province','text','personal.stateOrProvince'],
    CURRENT_LOCATION: ['Current location','text','personal address components'],
    POSTAL_CODE: ['Postal code','text','personal.postalCode'], COUNTRY: ['Country','text','personal.country'],
  }),
  ...fields('Professional', {
    CURRENT_TITLE: ['Current title','text','professional.currentJobTitle'], CURRENT_COMPANY: ['Current company','text','professional.currentCompany'],
    PROFESSIONAL_SUMMARY: ['Professional summary','long','professional.summary'], YEARS_OF_EXPERIENCE: ['Years of experience','number','professional.yearsOfExperience'],
    LINKEDIN_URL: ['LinkedIn URL','url','professional.linkedInUrl'], GITHUB_URL: ['GitHub URL','url','professional.githubUrl'],
    PORTFOLIO_URL: ['Portfolio URL','url','professional.portfolioUrl'], PERSONAL_WEBSITE_URL: ['Personal website URL','url','professional.websiteUrl'],
    GITLAB_URL: ['GitLab URL','url','professional.gitLabUrl'], PROFESSIONAL_BLOG_URL: ['Professional blog URL','url','professional.blogUrl'],
    OTHER_PROFESSIONAL_URL: ['Other professional link','url','professional.otherProfessionalUrl'],
  }),
  ...fields('Work experience', {
    EMPLOYMENT_COMPANY: ['Employment company','text','workExperience.company'], EMPLOYMENT_TITLE: ['Employment title','text','workExperience.jobTitle'],
    EMPLOYMENT_TYPE: ['Employment type','text','workExperience.employmentType'], EMPLOYMENT_LOCATION: ['Employment location','text','workExperience.location'],
    EMPLOYMENT_START_DATE: ['Employment start date','date','workExperience.startDate'], EMPLOYMENT_END_DATE: ['Employment end date','date','workExperience.endDate'],
    EMPLOYMENT_START_MONTH: ['Employment start month','text','workExperience.startDate'], EMPLOYMENT_START_YEAR: ['Employment start year','number','workExperience.startDate'],
    EMPLOYMENT_END_MONTH: ['Employment end month','text','workExperience.endDate'], EMPLOYMENT_END_YEAR: ['Employment end year','number','workExperience.endDate'],
    CURRENTLY_EMPLOYED: ['Currently employed','boolean','workExperience.currentlyEmployed'],
    EMPLOYMENT_DESCRIPTION: ['Employment description','long','workExperience.description'],
    EMPLOYMENT_RESPONSIBILITIES: ['Employment responsibilities','long','workExperience.responsibilities'],
  }),
  ...fields('Education', {
    EDUCATION_SCHOOL: ['School or university','text','education.school'], EDUCATION_DEGREE: ['Education degree','text','education.degreeType'],
    FIELD_OF_STUDY: ['Field of study','text','education.fieldOfStudy'], EDUCATION_START_DATE: ['Education start date','date','education.startDate'],
    EDUCATION_END_DATE: ['Education end date','date','education.endDate'], EDUCATION_START_MONTH: ['Education start month','text','education.startDate'],
    EDUCATION_START_YEAR: ['Education start year','number','education.startDate'], EDUCATION_END_MONTH: ['Education end month','text','education.endDate'],
    EDUCATION_END_YEAR: ['Education end year','number','education.endDate'], CURRENTLY_STUDYING: ['Currently studying','boolean','education.currentlyStudying'],
    GPA: ['GPA','number','education.gpa'], EDUCATION_DESCRIPTION: ['Education description','long','education.description'],
  }),
  ...fields('Skills', {
    TECHNICAL_SKILLS: ['Technical skills','list','skills.technical'], PROGRAMMING_LANGUAGES: ['Programming languages','list','skills.programmingLanguages'],
    FRAMEWORKS: ['Frameworks','list','skills.frameworks'], TOOLS_AND_TECHNOLOGIES: ['Tools and technologies','list','skills.tools'],
    SPOKEN_LANGUAGES: ['Spoken languages','list','skills.spokenLanguages'], CERTIFICATIONS: ['Certifications','list','skills.certifications'],
  }),
  ...fields('Job preferences', {
    DESIRED_JOB_TITLE: ['Desired job title','list','jobPreferences.desiredJobTitles'],
    DESIRED_EMPLOYMENT_TYPE: ['Desired employment type','list','jobPreferences.employmentTypes'],
    PREFERRED_WORK_ARRANGEMENT: ['Preferred work arrangement','list','jobPreferences.workArrangements'],
    PREFERRED_LOCATION: ['Preferred location','list','jobPreferences.preferredLocations'],
    WILLING_TO_RELOCATE: ['Willing to relocate','boolean','jobPreferences.willingToRelocate'],
    EXPECTED_SALARY: ['Expected salary','number','jobPreferences.salaryMinimum + salaryMaximum'],
    EXPECTED_SALARY_MIN: ['Minimum expected salary','number','jobPreferences.salaryMinimum'],
    EXPECTED_SALARY_MAX: ['Maximum expected salary','number','jobPreferences.salaryMaximum'],
    SALARY_CURRENCY: ['Salary currency','text','jobPreferences.salaryCurrency'], SALARY_PERIOD: ['Salary period','text','jobPreferences.salaryPeriod'],
    NOTICE_PERIOD: ['Notice period','text','jobPreferences.noticePeriod'],
    AVAILABLE_START_DATE: ['Available start date','date','jobPreferences.availableStartDate'],
    WILLING_TO_TRAVEL: ['Willing to travel','boolean','jobPreferences.willingToTravel'],
  }),
  ...fields('Employment eligibility', {
    AGE_ELIGIBILITY: ['Minimum age eligibility','boolean'],
    WORK_AUTHORIZATION: ['Work authorization','boolean','eligibility.authorizedToWork'],
    CURRENT_SPONSORSHIP: ['Current visa sponsorship','boolean','eligibility.requiresSponsorshipNow'],
    FUTURE_SPONSORSHIP: ['Future visa sponsorship','boolean','eligibility.requiresSponsorshipInFuture'],
    COMBINED_SPONSORSHIP: ['Current or future sponsorship','boolean','eligibility sponsorship answers'],
    WORK_AUTHORIZATION_DETAILS: ['Work authorization details','long','eligibility.details'],
  }, true),
  ...fields('Application questions', {
    PREVIOUS_EMPLOYMENT_WITH_COMPANY: ['Previous employment with this company','boolean'],
    WILLING_TO_WORK_OVERTIME: ['Willing to work overtime','boolean'],
    RELEVANT_EXPERIENCE: ['Role-specific experience','number'],
  }, false, true),
  ...fields('Documents', {
    RESUME: ['Resume','file'], COVER_LETTER: ['Cover letter','file'], ADDITIONAL_DOCUMENT: ['Additional document','file'],
    RESUME_UPLOAD: ['Resume upload','file'], COVER_LETTER_UPLOAD: ['Cover letter upload','file'],
    OTHER_DOCUMENT_UPLOAD: ['Other document upload','file'], UNKNOWN_FILE_UPLOAD: ['Unknown file upload','file'],
  }),
  ...fields('Other', {
    REFERRAL_SOURCE: ['Referral source','special'], CUSTOM_QUESTION: ['Custom question','special'],
    ADDITIONAL_INFORMATION: ['Additional information','long'], COVER_LETTER_TEXT: ['Cover letter text','long'],
    UNKNOWN: ['Unknown','special'], UNSUPPORTED: ['Unsupported','special'],
  }),
  ...fields('Sensitive questions', {
    CONSENT: ['Consent','special'], LEGAL_DECLARATION: ['Legal declaration','special'],
    VOLUNTARY_SELF_IDENTIFICATION: ['Voluntary self-identification','special'], DEMOGRAPHIC_QUESTION: ['Demographic question','special'],
  }, true),
};

export type SemanticField = keyof typeof semanticFields;
export const semanticIds = Object.keys(semanticFields) as SemanticField[];
export const isSemanticField = (value: unknown): value is SemanticField =>
  typeof value === 'string' && Object.hasOwn(semanticFields, value);
export const blockedFields = new Set<SemanticField>([
  'CONSENT', 'LEGAL_DECLARATION', 'VOLUNTARY_SELF_IDENTIFICATION', 'DEMOGRAPHIC_QUESTION',
]);
