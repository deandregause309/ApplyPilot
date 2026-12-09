export const answerCategories = [
  'TECHNICAL_EXPERIENCE', 'PROGRAMMING_LANGUAGE', 'FRAMEWORK_EXPERIENCE', 'CLOUD_EXPERIENCE',
  'PROJECT_EXPERIENCE', 'SOFTWARE_ENGINEERING', 'AI_EXPERIENCE', 'LEADERSHIP', 'TEAMWORK',
  'BEHAVIORAL', 'PROBLEM_SOLVING', 'WORK_METHODOLOGY', 'CAREER_GOALS', 'COMPANY_MOTIVATION',
  'ROLE_MOTIVATION', 'GENERAL_KNOWLEDGE', 'ADDITIONAL_INFORMATION', 'UNKNOWN',
] as const;
export const answerSources = ['MANUAL', 'AI_GENERATED', 'IMPORTED', 'LEGACY'] as const;
export const answerScopes = ['GENERAL', 'PROFILE_SPECIFIC', 'COMPANY_SPECIFIC', 'ROLE_SPECIFIC', 'APPLICATION_SPECIFIC'] as const;
export type AnswerCategory = typeof answerCategories[number];
export type SavedAnswerSource = typeof answerSources[number];
export type AnswerScope = typeof answerScopes[number];

export interface AnswerLibraryMetadata {
  profileId: string;
  normalizedQuestion: string;
  semanticCategory: AnswerCategory;
  source: SavedAnswerSource;
  scope: AnswerScope;
  applicationId: string;
  profileContext: string;
  resumeContext: string;
  questionContext: string;
  constraints: string;
  reviewedAt: string;
  approved: boolean;
  enabled: boolean;
  archived: boolean;
  usageCount: number;
  usageEvents: string[];
}

export const emptyLibraryMetadata: AnswerLibraryMetadata = {
  profileId: '', normalizedQuestion: '', semanticCategory: 'UNKNOWN', source: 'LEGACY', scope: 'PROFILE_SPECIFIC',
  applicationId: '', profileContext: '', resumeContext: '', questionContext: '', constraints: '', reviewedAt: '',
  approved: false, enabled: true, archived: false, usageCount: 0, usageEvents: [],
};

export interface SavedAnswerPreferences {
  enabled: boolean;
  exact: boolean;
  normalized: boolean;
  similar: boolean;
  autoSaveAI: boolean;
  defaultScope: AnswerScope;
  freshnessDays: number;
}
export const defaultSavedAnswerPreferences: SavedAnswerPreferences = {
  enabled: true, exact: false, normalized: false, similar: true, autoSaveAI: false,
  defaultScope: 'APPLICATION_SPECIFIC', freshnessDays: 90,
};

export type SavedMatchType = 'EXACT' | 'NORMALIZED' | 'SIMILAR' | 'PARTIAL' | 'NO_MATCH' | 'CONTEXT_MISMATCH';
export interface SavedAnswerReference { id: string; revision: string }
export interface SavedAnswerSuggestion {
  id: string;
  answer: string;
  revision: string;
  type: SavedMatchType;
  score: number;
  keywords: string[];
  differences: string[];
  contextCompatible: boolean;
  selectable: boolean;
  referenceAllowed: boolean;
  explanation: string;
}

export const answerLabel = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
