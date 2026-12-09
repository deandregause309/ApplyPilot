import { browser } from 'wxt/browser';

const pending = new Map<string, { tabId: number; origin: string; documentId?: string }>();
export function expectAttachmentTarget(requestId: string, tabId: number, origin: string) {
  const target: { tabId: number; origin: string; documentId?: string } = { tabId, origin };
  pending.set(requestId, target);
  return { target, done: () => pending.delete(requestId) };
}

export function receiveAttachmentTarget(message: unknown, sender: Parameters<Parameters<typeof browser.runtime.onMessage.addListener>[0]>[1]) {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'applypilot/attachment-target' ||
    !('requestId' in message) || typeof message.requestId !== 'string') return false;
  const expected = pending.get(message.requestId);
  if (!expected || sender.id !== browser.runtime.id || sender.tab?.id !== expected.tabId || sender.frameId !== 0 ||
    sender.origin !== expected.origin || !sender.documentId || expected.documentId) return false;
  pending.delete(message.requestId);
  expected.documentId = sender.documentId;
  return true;
}
