export const chatGptUrl = 'https://chatgpt.com/';
export const openAIOrigin = 'https://api.openai.com/*';
export const defaultOpenAIModel = 'gpt-5-mini';
export const codexBridgeOrigin = 'http://127.0.0.1/*';
export const generationProviders = ['OLLAMA_LOCAL', 'CHATGPT_ASSISTED', 'OPENAI_API', 'CODEX_LOCAL'] as const;
export type GenerationProvider = (typeof generationProviders)[number];
export const openAIModelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
export const writingLanguages = ['American English', 'British English', 'French', 'Spanish', 'German'] as const;
export const writingStyles = ['direct', 'conversational', 'formal'] as const;
export const writingLengths = ['brief', 'moderate', 'detailed'] as const;
export const defaultOllamaEndpoint = 'http://localhost:11434';
export const defaultOllamaModel = 'qwen2.5:7b';
// Independently version automatically generated drafts when the local pipeline changes.
export const ollamaPipelineRevision = 1;
export const textareaAutofillModes = { REQUIRED_ONLY: 'Required only', ALL_TEXTAREAS: 'All textareas' } as const;
export type TextareaAutofillMode = keyof typeof textareaAutofillModes;
export const ollamaOrigins = ['http://localhost/*', 'http://127.0.0.1/*'];
export const ollamaModelPattern = /^[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?$/;
export const isLocalOllamaModel = (model: string) =>
  model.length <= 200 && ollamaModelPattern.test(model) && !/(?:^|[:/-])cloud(?:$|[:/-])/i.test(model);

export function ollamaEndpoint(value: string) {
  try {
    const url = new URL(value.trim());
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/' &&
      !url.username && !url.password && !url.search && !url.hash) return url.origin;
  } catch { /* Invalid URL. */ }
  return undefined;
}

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
  endpoint: string;
  timeoutSeconds: number;
  autoFillDrafts: boolean;
  textareaMode: TextareaAutofillMode;
  includeResume: boolean;
  includeJobDescription: boolean;
  language: (typeof writingLanguages)[number];
  style: (typeof writingStyles)[number];
  length: (typeof writingLengths)[number];
}

export const defaultGenerationPreferences: GenerationPreferences = {
  provider: 'OLLAMA_LOCAL', model: defaultOllamaModel, endpoint: defaultOllamaEndpoint, timeoutSeconds: 120,
  autoFillDrafts: true, textareaMode: 'ALL_TEXTAREAS', includeResume: true, includeJobDescription: true,
  language: 'American English', style: 'conversational', length: 'moderate',
  includeSummary: true, includeWork: true, includeSkills: true, includeEducation: true, includeSavedAnswers: false,
};
