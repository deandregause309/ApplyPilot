import { browser } from 'wxt/browser';
import { isScanCommandReply, type ScanCommand, type ScanIssue, type ScanReply, type ScanRequest } from './scanner';
import { readAdapterPreferences } from '../storage/adapters';

class RequestTimeout extends Error {}

async function timed<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RequestTimeout()), 4500);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export function restrictedPage(url: string | undefined) {
  return Boolean(url && (!/^https?:\/\//i.test(url) ||
    /^https:\/\/(?:chromewebstore\.google\.com(?:\/|$)|chrome\.google\.com\/webstore(?:\/|$))/i.test(url)));
}

export async function routeScan(request: ScanRequest): Promise<ScanReply> {
  const { tabId, requestId, windowId, ...operation } = request;
  const reply = (issue: ScanIssue | null, state: ScanReply['state'] = null): ScanReply =>
    ({ type: 'applypilot/scanner-reply', requestId, tabId, issue, state });
  const active = async () => (await browser.tabs.query({ active: true, windowId }))[0];
  const command: ScanCommand = { ...operation, type: 'applypilot/scanner-command', requestId };
  const send = () => timed<unknown>(browser.tabs.sendMessage(tabId, command, { frameId: 0 }));
  try {
    const before = await active();
    if (before?.id !== tabId || before.status === 'loading') return reply('tab-changed');
    if (restrictedPage(before.url)) return reply('restricted');
    if (command.action === 'scan' || command.action === 'automatic' && command.enabled) {
      command.preferences = await readAdapterPreferences();
    }
    let response: unknown;
    try {
      response = await send();
    } catch (error) {
      if (error instanceof RequestTimeout) return reply('timeout');
      const userRequested = command.action === 'scan' || (command.action === 'automatic' && command.enabled);
      if (!userRequested) return reply(command.action === 'latest' && before.url ? null : 'permission');
      if ((await active())?.id !== tabId) return reply('tab-changed');
      try {
        const injected = await timed(browser.scripting.executeScript({ target: { tabId, frameIds: [0] },
          files: ['/content-scripts/content.js'] }));
        const documentId = injected[0]?.documentId;
        response = documentId
          ? await timed<unknown>(browser.tabs.sendMessage(tabId, command, { documentId }))
          : await send();
      } catch (error) {
        if (error instanceof RequestTimeout) return reply('timeout');
        if (/chrome:\/\/|extensions gallery|cannot be scripted|chrome web store/i.test(String(error))) return reply('restricted');
        return reply('permission');
      }
    }
    const after = await active();
    if (after?.id !== tabId || after.status === 'loading' || before.url !== after.url) return reply('tab-changed');
    if (!isScanCommandReply(response) || response.requestId !== requestId) return reply('failed');
    const { pageId, auto, latest, issue } = response;
    return reply(issue, { pageId, auto, latest });
  } catch {
    return reply('failed');
  }
}
