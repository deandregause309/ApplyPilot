import type { SemanticField } from './SemanticFieldRegistry';
import { normalizeText } from './TextNormalizer';

export const aliases: Partial<Record<SemanticField, readonly string[]>> = {
  FIRST_NAME: ['given name', 'forename', 'applicant first name', 'enter first name', 'enter your first name'],
  LEGAL_FIRST_NAME: ['legal given name', 'first name as shown on id', 'official first name'],
  MIDDLE_NAME: ['additional name', 'middle initial', 'applicant middle name'],
  LAST_NAME: ['surname', 'family name', 'applicant last name', 'enter last name', 'enter your last name'],
  LEGAL_LAST_NAME: ['legal family name', 'legal surname', 'official last name'],
  PREFERRED_NAME: ['preferred first name', 'nickname', 'name you go by', 'chosen name'],
  FULL_NAME: ['your name', 'applicant name', 'applicant full name', 'your full name', 'legal name', 'legal full name', 'full legal name', 'candidate name'],
  EMAIL: ['email address', 'contact email', 'personal email', 'applicant email', 'primary email', 'enter email', 'enter your email'],
  PHONE: ['phone number', 'mobile number', 'telephone', 'telephone number', 'cell phone', 'contact number', 'mobile phone', 'international phone number'],
  PHONE_COUNTRY_CODE: ['dialing code', 'dialling code', 'calling code', 'country calling code', 'international dial code', 'phone prefix'],
  ADDRESS_LINE_1: ['street address', 'address 1', 'street and number', 'primary address', 'mailing address line 1'],
  ADDRESS_LINE_2: ['address 2', 'apartment or suite', 'apartment suite unit', 'secondary address', 'apt suite'],
  CITY: ['town', 'city or town', 'municipality', 'city of residence', 'locality'],
  CURRENT_LOCATION: ['current city and state', 'current city and province', 'current city and country', 'please confirm your current location', 'where are you currently located'],
  STATE: ['state', 'province', 'state province', 'region', 'state of residence'],
  POSTAL_CODE: ['zip', 'zip code', 'postcode', 'zip postal code', 'postal zip code'],
  COUNTRY: ['country of residence', 'residential country', 'country region', 'mailing country'],
  CURRENT_TITLE: ['current job title', 'current position', 'current designation', 'present job title'],
  CURRENT_COMPANY: ['current employer', 'present employer', 'current organization', 'present company'],
  PROFESSIONAL_SUMMARY: ['career summary', 'professional bio', 'professional overview', 'profile summary'],
  YEARS_OF_EXPERIENCE: ['total years of experience', 'professional experience in years', 'years of professional experience', 'years experience'],
  LINKEDIN_URL: ['linkedin', 'linkedin profile', 'linkedin profile url', 'linkedin link'],
  GITHUB_URL: ['github', 'github profile', 'github link', 'github profile url', 'GitHub', 'GitHub profile', 'GitHub link', 'GitHub profile URL'],
  PORTFOLIO_URL: ['portfolio', 'link to your portfolio', 'portfolio website', 'work samples url'],
  PERSONAL_WEBSITE_URL: ['website', 'personal website', 'personal site', 'website url', 'personal homepage'],
  GITLAB_URL: ['gitlab', 'gitlab profile', 'gitlab profile url', 'gitlab link'],
  PROFESSIONAL_BLOG_URL: ['blog url', 'professional blog', 'blog link'],
  OTHER_PROFESSIONAL_URL: ['other website', 'other website url', 'other url', 'other professional url'],
  ADDITIONAL_INFORMATION: ['additional comments'],
  COVER_LETTER_TEXT: ['cover letter', 'paste your cover letter', 'cover letter text'],
  EMPLOYMENT_COMPANY: ['employer name', 'previous employer', 'previous company', 'employer organization'],
  EMPLOYMENT_TITLE: ['position held', 'previous job title', 'employment job title', 'role held'],
  EMPLOYMENT_TYPE: ['employment type held', 'type of employment held', 'employment contract type'],
  EMPLOYMENT_LOCATION: ['work location', 'employer location', 'location of employer'],
  EMPLOYMENT_START_DATE: ['date of hire', 'employment from date', 'job start date', 'hire date'],
  EMPLOYMENT_END_DATE: ['last day of employment', 'employment to date', 'job end date', 'departure date'],
  EMPLOYMENT_START_MONTH: ['work start month', 'hire month'], EMPLOYMENT_START_YEAR: ['work start year', 'hire year'],
  EMPLOYMENT_END_MONTH: ['work end month', 'departure month'], EMPLOYMENT_END_YEAR: ['work end year', 'departure year'],
  CURRENTLY_EMPLOYED: ['currently work here', 'i currently work here', 'still employed here', 'current job'],
  EMPLOYMENT_DESCRIPTION: ['job description', 'description of employment', 'role description'],
  EMPLOYMENT_RESPONSIBILITIES: ['responsibilities', 'job duties', 'responsibilities and achievements', 'key accomplishments'],
  EDUCATION_SCHOOL: ['school', 'university', 'college', 'educational institution', 'school name', 'university name', 'school or institution'],
  EDUCATION_DEGREE: ['degree', 'degree earned', 'degree type', 'academic qualification', 'type of degree', 'education level',
    'highest completed degree', 'highest degree completed', 'highest degree', 'highest level of education'],
  FIELD_OF_STUDY: ['major', 'concentration', 'academic discipline', 'area of study', 'major field'],
  EDUCATION_START_DATE: ['date enrolled', 'enrollment date', 'matriculation date'],
  EDUCATION_END_DATE: ['graduation date', 'degree completion date', 'date graduated'],
  EDUCATION_START_MONTH: ['enrollment month', 'matriculation month'], EDUCATION_START_YEAR: ['enrollment year', 'matriculation year'],
  EDUCATION_END_MONTH: ['graduation month', 'completion month'], EDUCATION_END_YEAR: ['graduation year', 'year graduated', 'completion year'],
  CURRENTLY_STUDYING: ['currently enrolled', 'i currently study here', 'still attending'],
  GPA: ['grade point average', 'cumulative gpa', 'overall gpa'], EDUCATION_DESCRIPTION: ['academic description', 'education notes'],
  TECHNICAL_SKILLS: ['skills', 'technical competencies', 'relevant technical skills', 'skill set'],
  PROGRAMMING_LANGUAGES: ['coding languages', 'languages programmed in', 'languages for programming'],
  FRAMEWORKS: ['software frameworks', 'development frameworks', 'framework experience'],
  TOOLS_AND_TECHNOLOGIES: ['tools', 'technical tools', 'software and tools', 'technology stack', 'tools technologies'],
  SPOKEN_LANGUAGES: ['languages spoken', 'language proficiency', 'spoken language skills'],
  CERTIFICATIONS: ['professional certifications', 'licenses and certifications', 'certificates'],
  DESIRED_JOB_TITLE: ['preferred job title', 'desired position', 'target role', 'target job title'],
  DESIRED_EMPLOYMENT_TYPE: ['preferred employment type', 'desired contract type', 'employment type preference'],
  PREFERRED_WORK_ARRANGEMENT: ['work arrangement', 'work model preference', 'remote hybrid or onsite', 'workplace preference', 'workplace type'],
  PREFERRED_LOCATION: ['desired location', 'preferred job location', 'work location preference', 'locations of interest'],
  WILLING_TO_RELOCATE: ['open to relocation', 'relocation willingness', 'are you willing to relocate', 'would you relocate'],
  EXPECTED_SALARY: ['salary expectations', 'desired compensation', 'expected annual salary', 'compensation expectations', 'expected compensation', 'desired salary range'],
  EXPECTED_SALARY_MIN: ['minimum salary', 'minimum salary expectation', 'salary minimum', 'lowest acceptable salary', 'minimum desired compensation'],
  EXPECTED_SALARY_MAX: ['maximum salary', 'maximum salary expectation', 'salary maximum', 'highest expected compensation'],
  SALARY_CURRENCY: ['compensation currency', 'preferred salary currency', 'currency for salary'],
  SALARY_PERIOD: ['compensation period', 'salary frequency', 'pay period', 'rate period'],
  NOTICE_PERIOD: ['required notice', 'notice before starting', 'length of notice period'],
  AVAILABLE_START_DATE: ['earliest start date', 'earliest available date', 'date available to start', 'when can you start'],
  WILLING_TO_TRAVEL: ['open to travel', 'are you willing to travel', 'willingness to travel'],
  WORK_AUTHORIZATION: ['authorized to work', 'legally authorized to work', 'right to work', 'eligibility to work'],
  CURRENT_SPONSORSHIP: ['do you currently require sponsorship', 'do you need sponsorship now', 'current sponsorship requirement'],
  FUTURE_SPONSORSHIP: ['will you require sponsorship in the future', 'future visa sponsorship requirement', 'future sponsorship requirement'],
  COMBINED_SPONSORSHIP: ['require sponsorship now or in the future', 'visa sponsorship now or in future'],
  WORK_AUTHORIZATION_DETAILS: ['work permit details', 'authorization details', 'visa or work permit details'],
  RESUME: ['upload resume', 'attach resume', 'curriculum vitae', 'upload cv', 'cv resume', 'resume cv', 'resume attachment'],
  COVER_LETTER: ['upload cover letter', 'attach cover letter', 'cover letter attachment'],
  ADDITIONAL_DOCUMENT: ['supporting documents', 'additional attachment', 'upload additional file', 'supporting attachment', 'transcript'],
  REFERRAL_SOURCE: ['how did you hear about us', 'how did you find this position', 'source of referral', 'where did you hear about this job'],
  CONSENT: ['i agree', 'privacy consent', 'agreement to terms', 'consent to processing', 'terms and conditions'],
  LEGAL_DECLARATION: ['legal attestation', 'i certify', 'i declare', 'i attest', 'background check authorization'],
  VOLUNTARY_SELF_IDENTIFICATION: ['voluntary self identification', 'self identification questionnaire'],
  DEMOGRAPHIC_QUESTION: ['race', 'ethnicity', 'gender', 'veteran status', 'disability status', 'citizenship', 'nationality'],
};

export const autocompleteFields: Partial<Record<string, SemanticField>> = {
  'given-name': 'FIRST_NAME', 'additional-name': 'MIDDLE_NAME', 'family-name': 'LAST_NAME', name: 'FULL_NAME',
  nickname: 'PREFERRED_NAME', email: 'EMAIL', tel: 'PHONE', 'tel-national': 'PHONE', 'tel-country-code': 'PHONE_COUNTRY_CODE',
  'street-address': 'ADDRESS_LINE_1', 'address-line1': 'ADDRESS_LINE_1', 'address-line2': 'ADDRESS_LINE_2',
  'address-level1': 'STATE', 'address-level2': 'CITY', 'postal-code': 'POSTAL_CODE', country: 'COUNTRY', 'country-name': 'COUNTRY',
  organization: 'CURRENT_COMPANY', 'organization-title': 'CURRENT_TITLE', url: 'PERSONAL_WEBSITE_URL',
};

export const referenceContext = /\b(reference|referee|recommender|supervisor contact|emergency contact|referrer contact|parent guardian)\b/;
export const credentialQuestion = /\b(password|passcode|authentication token|social security|ssn|passport|drivers? licen[cs]e number|national (?:id|identification)(?: number)?|government (?:id|identification)|security answer|identity verification|verify (?:your )?identity|captcha)\b/;
export const sensitiveCategories = /\b(diversity|demographic|voluntary self identification|equal employment opportunity|eeo|self identification)\b/;
export const restrictedQuestion = (text: string): SemanticField | null => {
  if (credentialQuestion.test(text)) return 'UNSUPPORTED';
  if (sensitiveCategories.test(text)) return 'VOLUNTARY_SELF_IDENTIFICATION';
  if (/\b(race|ethnicity|gender|transgender|nonbinary|sex|sexual orientation|pronouns|disability|disabilities|disabled veteran|veteran|hispanic|latino|latina|citizen|citizenship|nationality|religion|marital status|date of birth|birth date|what is your age|age group|age range)\b/.test(text)) return 'DEMOGRAPHIC_QUESTION';
  if (/\b(?:i agree|i consent|consent to|terms and conditions|privacy acknowledgement|privacy acknowledgment|accept the terms|acknowledge.{0,75}privacy (?:notice|policy)|privacy (?:notice|policy).{0,75}(?:consent|agree|acknowledge)|(?:agree|consent|permission|authorize|allow).{0,55}(?:personal data|application data|personal information|talent pool)|can contact me about future job opportunities|authorize sharing of)\b/.test(text)) return 'CONSENT';
  if (/\b(?:i (?:certify|declare|attest|hereby confirm)|confirmation of information provided|under penalty|criminal conviction|background check|legal declaration|electronic signature|sign this (?:application|document))\b/.test(text)) return 'LEGAL_DECLARATION';
  return null;
};

export function contextOf(section: string | null) {
  const text = normalizeText(section);
  if (referenceContext.test(text)) return 'reference';
  if (/\b(education|academic|schooling|educational background|qualifications and education)\b/.test(text)) return 'education';
  if (/\b(current employment|current employer|current position|present employment)\b/.test(text)) return 'current';
  if (/\b(work experience|employment history|work history|previous employment|prior employment|experience entry)\b/.test(text)) return 'employment';
  if (/\b(job preferences|availability|start availability|desired role|work preferences)\b/.test(text)) return 'preferences';
  return 'general';
}

export const contextAliases = {
  employment: {
    'company name': 'EMPLOYMENT_COMPANY', 'company': 'EMPLOYMENT_COMPANY', 'employer': 'EMPLOYMENT_COMPANY',
    'position': 'EMPLOYMENT_TITLE', 'job title': 'EMPLOYMENT_TITLE', 'title': 'EMPLOYMENT_TITLE', 'employment type': 'EMPLOYMENT_TYPE',
    'location': 'EMPLOYMENT_LOCATION', 'start date': 'EMPLOYMENT_START_DATE', 'end date': 'EMPLOYMENT_END_DATE',
    'start month': 'EMPLOYMENT_START_MONTH', 'start year': 'EMPLOYMENT_START_YEAR',
    'end month': 'EMPLOYMENT_END_MONTH', 'end year': 'EMPLOYMENT_END_YEAR', 'description': 'EMPLOYMENT_DESCRIPTION',
  },
  education: {
    'institution': 'EDUCATION_SCHOOL', 'school university': 'EDUCATION_SCHOOL',
    'start date': 'EDUCATION_START_DATE', 'end date': 'EDUCATION_END_DATE',
    'start month': 'EDUCATION_START_MONTH', 'start year': 'EDUCATION_START_YEAR',
    'end month': 'EDUCATION_END_MONTH', 'end year': 'EDUCATION_END_YEAR', 'description': 'EDUCATION_DESCRIPTION',
  },
  current: { 'company name': 'CURRENT_COMPANY', 'company': 'CURRENT_COMPANY', 'employer': 'CURRENT_COMPANY', 'job title': 'CURRENT_TITLE', 'position': 'CURRENT_TITLE' },
  preferences: { 'start date': 'AVAILABLE_START_DATE', 'employment type': 'DESIRED_EMPLOYMENT_TYPE', 'location': 'PREFERRED_LOCATION', 'position': 'DESIRED_JOB_TITLE' },
  reference: {}, general: {},
} as const satisfies Record<ReturnType<typeof contextOf>, Record<string, SemanticField>>;
