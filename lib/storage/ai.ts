import { browser } from 'wxt/browser';
import { defaultGenerationPreferences, isLocalOllamaModel, ollamaEndpoint, ollamaPipelineRevision, writingLanguages, writingLengths, writingStyles,
  type GenerationPreferences } from '../../models/ai';
import type { GenerationSession } from '../../core/ai/GenerationSession';

const preferencesKey = 'preferences.ai.v1';
const sessionPrefix = 'application.ai-session.';
const credentialKey = 'credentials.openai.session';
const bridgeKey = 'credentials.codex.bridge';
const sessionKey = (tabId: number, profileId: string) => sessionPrefix + tabId + '.' + profileId;

export function decodeGenerationPreferences(raw: unknown): GenerationPreferences {
  const stored = raw && typeof raw === 'object' ? raw as Partial<GenerationPreferences> : {};
  return {
    provider: 'OLLAMA_LOCAL',
    autoFillDrafts: stored.autoFillDrafts !== false,
    textareaMode: stored.textareaMode === 'REQUIRED_ONLY' ? stored.textareaMode : defaultGenerationPreferences.textareaMode,
    model: stored.provider === 'OLLAMA_LOCAL' && typeof stored.model === 'string' && isLocalOllamaModel(stored.model) ? stored.model : defaultGenerationPreferences.model,
    endpoint: typeof stored.endpoint === 'string' ? ollamaEndpoint(stored.endpoint) ?? defaultGenerationPreferences.endpoint : defaultGenerationPreferences.endpoint,
    timeoutSeconds: typeof stored.timeoutSeconds === 'number' && Number.isInteger(stored.timeoutSeconds) &&
      stored.timeoutSeconds >= 5 && stored.timeoutSeconds <= 240 ? stored.timeoutSeconds : defaultGenerationPreferences.timeoutSeconds,
    includeResume: stored.includeResume !== false,
    includeJobDescription: stored.includeJobDescription !== false,
    language: writingLanguages.find((item) => item === stored.language) ?? defaultGenerationPreferences.language,
    style: writingStyles.find((item) => item === stored.style) ?? defaultGenerationPreferences.style,
    length: writingLengths.find((item) => item === stored.length) ?? defaultGenerationPreferences.length,
    includeSummary: stored.includeSummary !== false,
    includeWork: stored.includeWork !== false,
    includeSkills: stored.includeSkills !== false,
    includeEducation: stored.includeEducation !== false,
    includeSavedAnswers: stored.includeSavedAnswers === true,
  };
}

export async function readGenerationPreferences() {
  return decodeGenerationPreferences((await browser.storage.local.get(preferencesKey))[preferencesKey]);
}

export async function migrateGenerationPreferences() {
  await navigator.locks.request(preferencesKey, async () => {
    const stored = (await browser.storage.local.get(preferencesKey))[preferencesKey] as Partial<GenerationPreferences> | undefined;
    if (stored && stored.provider !== 'OLLAMA_LOCAL') await browser.storage.local.set({ [preferencesKey]: decodeGenerationPreferences(stored) });
  });
  await browser.storage.session.remove([credentialKey, bridgeKey]);
}

export async function saveGenerationPreferences(patch: Partial<GenerationPreferences>) {
  return navigator.locks.request(preferencesKey, async () => {
    const next = decodeGenerationPreferences({ ...await readGenerationPreferences(), ...patch });
    await browser.storage.local.set({ [preferencesKey]: next });
    return next;
  });
}

export async function readGenerationSession(tabId: number, profileId: string): Promise<GenerationSession | null> {
  const key = sessionKey(tabId, profileId);
  const value = (await browser.storage.session.get(key))[key] as GenerationSession | undefined;
  return value?.version === 1 && value.request?.scope?.tabId === tabId && value.request.scope.profileId === profileId ? value : null;
}

export async function pendingAutomaticSessions() {
  const values = await browser.storage.session.get(null);
  return Object.entries(values).flatMap(([key, value]) => {
    if (!key.startsWith(sessionPrefix)) return [];
    const session = value as GenerationSession;
    return session?.request?.preferences?.provider === 'OLLAMA_LOCAL' && typeof session.windowId === 'number' &&
      ['prompt-ready', 'generating', 'response-ready', 'applying'].includes(session.status) ? [session] : [];
  });
}

export function watchGenerationSession(tabId: number, profileId: string, changed: () => void) {
  const key = sessionKey(tabId, profileId);
  const listener: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area === 'session' && Object.hasOwn(changes, key) || area === 'local' && Object.hasOwn(changes, preferencesKey)) changed();
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export function watchGenerationPreferences(changed: () => void) {
  const listener: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, preferencesKey)) changed();
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export async function updateGenerationSession(tabId: number, profileId: string, requestId: string,
  update: (current: GenerationSession) => GenerationSession | undefined | Promise<GenerationSession | undefined>) {
  const key = sessionKey(tabId, profileId);
  return navigator.locks.request(key, async () => {
    const current = await readGenerationSession(tabId, profileId);
    if (!current || current.request.requestId !== requestId) return false;
    const next = await update(current);
    if (!next) return false;
    await browser.storage.session.set({ [key]: next });
    return true;
  });
}

export async function saveGenerationSession(next: GenerationSession, expectedRequestId?: string) {
  const { tabId, profileId } = next.request.scope;
  const key = sessionKey(tabId, profileId);
  await navigator.locks.request(key, async () => {
    const current = await readGenerationSession(tabId, profileId);
    if (expectedRequestId && current?.request.requestId !== expectedRequestId) {
      throw new Error('The active request changed. Reopen the panel before continuing.');
    }
    if (!expectedRequestId && current?.request.requestId !== next.request.requestId &&
      current?.request.preferences.provider === 'OLLAMA_LOCAL' &&
      current.request.pipelineRevision === ollamaPipelineRevision &&
      ['prompt-ready', 'generating', 'response-ready', 'applying'].includes(current.status)) {
      throw new Error('An AI request is already in progress. Wait for it or cancel it before retrying.');
    }
    await browser.storage.session.set({ [key]: next });
  });
}

export async function removeGenerationSessions(tabId: number) {
  const prefix = sessionPrefix + tabId + '.';
  const stored = await browser.storage.session.get(null);
  const keys = Object.keys(stored).filter((key) => key.startsWith(prefix));
  if (keys.length) await browser.storage.session.remove(keys);
}
