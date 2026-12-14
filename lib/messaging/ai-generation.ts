import { browser } from 'wxt/browser';
import { readGenerationSession } from '../storage/ai';
import { cancelBackgroundAutofill, startBackgroundAutofill, stopBackgroundAIForTab, undoBackgroundAutofill } from './background-ai';

interface GenerationCommand {
  type: 'applypilot/ai-generation';
  action: 'generate' | 'cancel' | 'undo' | 'undo-generated';
  tabId: number;
  windowId: number;
  profileId: string;
  requestId: string;
}

export function isGenerationCommand(value: unknown): value is GenerationCommand {
  if (!value || typeof value !== 'object') return false;
  const { type, action, tabId, windowId, profileId, requestId } = value as Partial<GenerationCommand>;
  return type === 'applypilot/ai-generation' && (action === 'generate' || action === 'cancel' || action === 'undo' || action === 'undo-generated') &&
    typeof tabId === 'number' && Number.isSafeInteger(tabId) && tabId >= 0 &&
    typeof windowId === 'number' && Number.isSafeInteger(windowId) && windowId >= 0 &&
    typeof profileId === 'string' && /^[a-z0-9-]{1,100}$/i.test(profileId) &&
    typeof requestId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId);
}

export const stopGenerationForTab = stopBackgroundAIForTab;

export async function routeGeneration({ action, tabId, windowId, profileId, requestId }: GenerationCommand) {
  const tab = await browser.tabs.get(tabId);
  if (tab.windowId !== windowId) return { error: 'The application moved to a different Chrome window. Reopen Autofill on that tab.' };
  const session = await readGenerationSession(tabId, profileId);
  if (!session || session.request.requestId !== requestId || session.request.preferences.provider !== 'OLLAMA_LOCAL') {
    return { error: 'The AI request changed. Refresh the application scan.' };
  }
  if (action === 'cancel') return await cancelBackgroundAutofill(session) || { error: 'This request is no longer running.' };
  if (action === 'undo' || action === 'undo-generated') {
    return await undoBackgroundAutofill(tabId, profileId, requestId, action === 'undo-generated') ||
      { error: 'The background fill has no undoable result.' };
  }
  return startBackgroundAutofill(session, windowId);
}
