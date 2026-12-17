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
const previousOllamaModel = 'qwen2.5:7b';
export const defaultOllamaModel = 'qwen3.5:9b';
export const ollamaGenerationDefaults = { temperature: 0.3, num_ctx: 8192, num_predict: 1024, keep_alive: '10m' } as const;
// Independently version automatically generated drafts when the local pipeline changes.
export const ollamaPipelineRevision = 9;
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
  ollamaModelMigrated?: true;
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

// Mark new selections so an explicit choice of the former model survives later reloads.
export function migrateOllamaModel<T extends Partial<GenerationPreferences>>(preferences: T) {
  if (preferences.provider !== 'OLLAMA_LOCAL' || preferences.model !== previousOllamaModel || preferences.ollamaModelMigrated === true) {
    return preferences;
  }
  const migrated: Omit<T, 'model' | 'ollamaModelMigrated'> & { model: string; ollamaModelMigrated: true } = {
    ...preferences, model: defaultOllamaModel, ollamaModelMigrated: true,
  };
  return migrated;
}

export const defaultGenerationPreferences: GenerationPreferences = {
  provider: 'OLLAMA_LOCAL', model: defaultOllamaModel, endpoint: defaultOllamaEndpoint, timeoutSeconds: 120,
  ollamaModelMigrated: true,
  autoFillDrafts: true, textareaMode: 'ALL_TEXTAREAS', includeResume: true, includeJobDescription: true,
  language: 'American English', style: 'conversational', length: 'moderate',
  includeSummary: true, includeWork: true, includeSkills: true, includeEducation: true, includeSavedAnswers: false,
};
