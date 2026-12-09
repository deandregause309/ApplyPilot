export const degreeTypes = ['High School', 'Associate', 'Bachelor of Arts', 'Bachelor of Science', 'Master of Arts', 'Master of Science', 'MBA', 'Ph.D.', 'Other'] as const;
export const employmentTypes = ['Full-time', 'Part-time', 'Contract', 'Temporary', 'Internship', 'Freelance', 'Other'] as const;
export const workArrangements = ['Remote', 'Hybrid', 'Onsite'] as const;
export const salaryPeriods = ['Hourly', 'Weekly', 'Monthly', 'Yearly'] as const;
export const answers = ['unspecified', 'yes', 'no'] as const;
export type Answer = (typeof answers)[number];

export interface PersonalInformation {
  legalFirstName: string;
  middleName: string;
  legalLastName: string;
  nameSuffix: string;
  fullName: string;
  preferredName: string;
  email: string;
  phone: string;
  countryCallingCode: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  stateOrProvince: string;
  postalCode: string;
  country: string;
}

export interface ProfessionalInformation {
  currentJobTitle: string;
  currentCompany: string;
  summary: string;
  yearsOfExperience: number | null;
  linkedInUrl: string;
  githubUrl: string;
  gitLabUrl: string;
  blogUrl: string;
  otherProfessionalUrl: string;
  portfolioUrl: string;
  websiteUrl: string;
}

export interface EmploymentRecord {
  id: string;
  company: string;
  jobTitle: string;
  employmentType: '' | (typeof employmentTypes)[number];
  location: string;
  startDate: string;
  endDate: string;
  currentlyEmployed: boolean;
  description: string;
  responsibilities: string;
}

export interface EducationRecord {
  id: string;
  school: string;
  degreeType: '' | (typeof degreeTypes)[number];
  fieldOfStudy: string;
  startDate: string;
  endDate: string;
  currentlyStudying: boolean;
  gpa: number | null;
  description: string;
}

export const skillCategories = {
  technical: 'Technical skills',
  programmingLanguages: 'Programming languages',
  frameworks: 'Frameworks',
  tools: 'Tools and technologies',
  spokenLanguages: 'Spoken languages',
  certifications: 'Certifications',
} as const;

export type Skills = Record<keyof typeof skillCategories, string[]>;

export interface JobPreferences {
  desiredJobTitles: string[];
  employmentTypes: (typeof employmentTypes)[number][];
  workArrangements: (typeof workArrangements)[number][];
  preferredLocations: string[];
  willingToRelocate: Answer;
  salaryMinimum: number | null;
  salaryMaximum: number | null;
  salaryCurrency: string;
  salaryPeriod: '' | (typeof salaryPeriods)[number];
  noticePeriod: string;
  availableStartDate: string;
  willingToTravel: Answer;
}

export interface EmploymentEligibility {
  employmentCountry: string;
  authorizedToWork: Answer;
  requiresSponsorshipNow: Answer;
  requiresSponsorshipInFuture: Answer;
  details: string;
}

export interface SavedAnswer {
  id: string;
  question: string;
  answer: string;
  category: string;
  keywords: string[];
  createdAt: string;
  updatedAt: string;
  companyScope?: string;
  jobScope?: string;
  lastUsedAt?: string;
  library?: import('./saved-answer').AnswerLibraryMetadata;
}

export interface ProfileData {
  name: string;
  personal: PersonalInformation;
  professional: ProfessionalInformation;
  workExperience: EmploymentRecord[];
  education: EducationRecord[];
  skills: Skills;
  jobPreferences: JobPreferences;
  eligibility: EmploymentEligibility;
  savedAnswers: SavedAnswer[];
}

export interface ApplicantProfile extends ProfileData {
  id: string;
  createdAt: string;
  updatedAt: string;
  contextUpdatedAt?: string;
}

export const profileContextRevision = (profile: ApplicantProfile) => profile.contextUpdatedAt || profile.updatedAt;

export interface ProfileCollection {
  schemaVersion: 1;
  profiles: ApplicantProfile[];
  activeProfileId: string | null;
}

export function emptyProfile(): ProfileData {
  return {
    name: '',
    personal: {
      legalFirstName: '', middleName: '', legalLastName: '', nameSuffix: '', fullName: '', preferredName: '', email: '',
      phone: '', countryCallingCode: '', addressLine1: '', addressLine2: '', city: '', stateOrProvince: '', postalCode: '', country: '',
    },
    professional: {
      currentJobTitle: '', currentCompany: '', summary: '', yearsOfExperience: null,
      linkedInUrl: '', githubUrl: '', gitLabUrl: '', blogUrl: '', otherProfessionalUrl: '', portfolioUrl: '', websiteUrl: '',
    },
    workExperience: [],
    education: [],
    skills: { technical: [], programmingLanguages: [], frameworks: [], tools: [], spokenLanguages: [], certifications: [] },
    jobPreferences: {
      desiredJobTitles: [], employmentTypes: [], workArrangements: [], preferredLocations: [],
      willingToRelocate: 'unspecified', salaryMinimum: null, salaryMaximum: null, salaryCurrency: '', salaryPeriod: '',
      noticePeriod: '', availableStartDate: '', willingToTravel: 'unspecified',
    },
    eligibility: {
      employmentCountry: '', authorizedToWork: 'unspecified', requiresSponsorshipNow: 'unspecified',
      requiresSponsorshipInFuture: 'unspecified', details: '',
    },
    savedAnswers: [],
  };
}

export function emptyEmployment(id: string = crypto.randomUUID()): EmploymentRecord {
  return { id, company: '', jobTitle: '', employmentType: '', location: '', startDate: '', endDate: '', currentlyEmployed: false, description: '', responsibilities: '' };
}

export function emptyEducation(id: string = crypto.randomUUID()): EducationRecord {
  return { id, school: '', degreeType: '', fieldOfStudy: '', startDate: '', endDate: '', currentlyStudying: false, gpa: null, description: '' };
}

export function emptySavedAnswer(id: string = crypto.randomUUID(), timestamp = new Date().toISOString()): SavedAnswer {
  return { id, question: '', answer: '', category: '', keywords: [], createdAt: timestamp, updatedAt: timestamp };
}
