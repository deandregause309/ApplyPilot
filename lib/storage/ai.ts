import { browser } from 'wxt/browser';
import { defaultGenerationPreferences, isLocalOllamaModel, migrateOllamaModel, ollamaEndpoint, ollamaPipelineRevision, writingLanguages, writingLengths, writingStyles,
  type GenerationPreferences } from '../../models/ai';
import { generationPending, type GenerationSession } from '../../core/ai/GenerationSession';
import { deleteQueueRecords, listQueueRecords, readQueueRecord, watchQueueRecords, writeQueueRecord } from './application-queue';

const preferencesKey = 'preferences.ai.v1';
export const sessionPrefix = 'application.ai-session.';
const credentialKey = 'credentials.openai.session';
const bridgeKey = 'credentials.codex.bridge';
const sessionKey = (tabId: number, profileId: string) => sessionPrefix + tabId + '.' + profileId;

export function decodeGenerationPreferences(raw: unknown): GenerationPreferences {
  const stored = raw && typeof raw === 'object' ? migrateOllamaModel(raw as Partial<GenerationPreferences>) : {};
  return {
    provider: 'OLLAMA_LOCAL',
    ollamaModelMigrated: true,
    autoFillDrafts: true,
    textareaMode: stored.textareaMode === 'REQUIRED_ONLY' ? 'REQUIRED_ONLY' : defaultGenerationPreferences.textareaMode,
    model: stored.provider === 'OLLAMA_LOCAL' && typeof stored.model === 'string' && isLocalOllamaModel(stored.model) ? stored.model : defaultGenerationPreferences.model,
    endpoint: typeof stored.endpoint === 'string' ? ollamaEndpoint(stored.endpoint) ?? defaultGenerationPreferences.endpoint : defaultGenerationPreferences.endpoint,
    timeoutSeconds: typeof stored.timeoutSeconds === 'number' && Number.isInteger(stored.timeoutSeconds) &&
      stored.timeoutSeconds >= 5 && stored.timeoutSeconds <= 240 ? stored.timeoutSeconds : defaultGenerationPreferences.timeoutSeconds,
    includeResume: stored.includeResume !== false,
    includeJobDescription: true,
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
    if (!stored) return;
    const migrated = stored.provider === 'OLLAMA_LOCAL' ? migrateOllamaModel(stored) : decodeGenerationPreferences(stored);
    if (migrated !== stored) await browser.storage.local.set({ [preferencesKey]: migrated });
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
  const value = await readQueueRecord<GenerationSession>(key);
  return value?.version === 1 && value.request?.scope?.tabId === tabId && value.request.scope.profileId === profileId ? value : null;
}

export async function pendingAutomaticSessions() {
  const values = await listQueueRecords<GenerationSession>(sessionPrefix);
  return values.flatMap(({ value: session }) => {
    return session?.request?.preferences?.provider === 'OLLAMA_LOCAL' && typeof session.windowId === 'number' &&
      generationPending(session) ? [session] : [];
  });
}

export function watchGenerationSession(tabId: number, profileId: string, changed: () => void) {
  const key = sessionKey(tabId, profileId);
  const unwatch = watchQueueRecords(key, changed);
  const listener: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area === 'session' && Object.hasOwn(changes, key) || area === 'local' && Object.hasOwn(changes, preferencesKey)) changed();
  };
  browser.storage.onChanged.addListener(listener);
  return () => { unwatch(); browser.storage.onChanged.removeListener(listener); };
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
    await writeQueueRecord(key, next);
    return true;
  });
}

export async function saveGenerationSession(next: GenerationSession, expectedRequestId?: string) {
  const { tabId, profileId } = next.request.scope;
  const key = sessionKey(tabId, profileId);
  await navigator.locks.request(sessionPrefix + tabId, () => navigator.locks.request(key, async () => {
    const current = await readGenerationSession(tabId, profileId);
    if (expectedRequestId && current?.request.requestId !== expectedRequestId) {
      throw new Error('The active request changed. Reopen the panel before continuing.');
    }
    if (!expectedRequestId && next.request.preferences.provider === 'OLLAMA_LOCAL') {
      const pending = await pendingAutomaticSessions();
      if (pending.some(({ request }) => request.scope.tabId === tabId && request.requestId !== next.request.requestId &&
        request.pipelineRevision === ollamaPipelineRevision)) {
        throw new Error('An AI request is already in progress for this tab. Wait for it or cancel it before retrying.');
      }
    }
    await writeQueueRecord(key, next);
  }));
}

export async function removeGenerationSessions(tabId: number) {
  await deleteQueueRecords(sessionPrefix + tabId + '.');
}

export async function migrateQueueSessions() {
  const stored = await browser.storage.session.get(null);
  const keys = Object.keys(stored).filter((key) => key.startsWith(sessionPrefix));
  for (const key of keys) {
    await navigator.locks.request(key, async () => {
      if (!await readQueueRecord(key)) await writeQueueRecord(key, stored[key]);
    });
  }
  if (keys.length) await browser.storage.session.remove(keys);
}
