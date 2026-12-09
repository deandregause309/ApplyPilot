export const chatGptUrl = 'https://chatgpt.com/';
export const openAIOrigin = 'https://api.openai.com/*';
export const defaultOpenAIModel = 'gpt-5-mini';
export const codexBridgeOrigin = 'http://127.0.0.1/*';
export const generationProviders = ['CHATGPT_ASSISTED', 'OPENAI_API', 'CODEX_LOCAL'] as const;
export type GenerationProvider = (typeof generationProviders)[number];
export const openAIModelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
export const writingLanguages = ['American English', 'British English', 'French', 'Spanish', 'German'] as const;
export const writingStyles = ['direct', 'conversational', 'formal'] as const;
export const writingLengths = ['brief', 'moderate', 'detailed'] as const;

export interface ContextPreferences {
  includeSummary: boolean;
  includeWork: boolean;
  includeSkills: boolean;
  includeEducation: boolean;
  includeSavedAnswers: boolean;
}

export interface GenerationPreferences extends ContextPreferences {
  provider: GenerationProvider;
  model: string;
  autoFillDrafts: boolean;
  includeResume: boolean;
  includeJobDescription: boolean;
  language: (typeof writingLanguages)[number];
  style: (typeof writingStyles)[number];
  length: (typeof writingLengths)[number];
}

export const defaultGenerationPreferences: GenerationPreferences = {
  provider: 'CODEX_LOCAL', model: defaultOpenAIModel, autoFillDrafts: true, includeResume: true, includeJobDescription: true,
  language: 'American English', style: 'conversational', length: 'moderate',
  includeSummary: true, includeWork: true, includeSkills: true, includeEducation: true, includeSavedAnswers: false,
};
