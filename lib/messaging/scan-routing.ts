import { browser } from 'wxt/browser';
import { isScanCommandEnvelope, isScanCommandReply, type ScanCommand, type ScanConnection, type ScanIssue, type ScanReply, type ScanRequest } from './scanner';
import { readAdapterPreferences } from '../storage/adapters';
import { executionProtocolVersion } from './execution';
import { transportError } from './ExecutionTrace';
import { traceScan } from './ScanTrace';
import { chatGptUrl } from '../../models/ai';
import { normalizeApplicationUrl } from '../../core/applications/identity';

class RequestTimeout extends Error {}

async function timed<T>(operation: Promise<T>, timeoutMs = 4500): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RequestTimeout()), timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export function restrictedPage(url: string | undefined) {
  return Boolean(url && (!/^https?:\/\//i.test(url) ||
    url.startsWith(chatGptUrl) ||
    /^https:\/\/(?:chromewebstore\.google\.com(?:\/|$)|chrome\.google\.com\/webstore(?:\/|$))/i.test(url)));
}

export async function routeScan(request: ScanRequest, target: 'active' | 'scanned-tab' = 'active', originalDocumentId?: string): Promise<ScanReply> {
  const { tabId, requestId, windowId, ...operation } = request;
  const start = performance.now();
  const scope = { requestId, tabId, frameId: 0 };
  const connection: ScanConnection = { injectionAttempted: false, receiver: 'unverified' };
  traceScan('worker-received', { ...scope, type: request.type });
  const reply = (issue: ScanIssue | null, state: ScanReply['state'] = null): ScanReply => {
    traceScan('worker-response', { ...scope, type: 'applypilot/scanner-reply', code: issue ?? undefined,
      pageId: state?.pageId, scanId: state?.latest?.id, fieldCount: state?.latest?.counts.total, durationMs: performance.now() - start });
    return { type: 'applypilot/scanner-reply', requestId, tabId, issue, state, connection };
  };
  const targetTab = async () => target === 'scanned-tab' ?
    await browser.tabs.get(tabId) : (await browser.tabs.query({ active: true, windowId }))[0];
  const changingTab = (tab: Awaited<ReturnType<typeof targetTab>> | undefined) =>
    tab?.id !== tabId || tab.windowId !== windowId ||
    // Chrome can report loading for subframes. Background scans still verify the original page ID and URL before use.
    Boolean(tab.pendingUrl && tab.pendingUrl !== tab.url);
  const command: ScanCommand = { ...operation, type: 'applypilot/scanner-command', requestId };
  const userRequested = command.action === 'scan' || command.action === 'automatic' && command.enabled;
  const send = (documentId?: string) => {
    traceScan('worker-dispatch', { ...scope, type: command.type });
    return timed<unknown>(browser.tabs.sendMessage(tabId, command, documentId ? { documentId } : { frameId: 0 }),
      userRequested || command.action === 'latest' ? 8500 : undefined);
  };
  const stale = (value: unknown) => isScanCommandEnvelope(value) && value.requestId === requestId &&
    value.executionProtocol !== executionProtocolVersion;
  try {
    const before = await targetTab();
    if (!before || changingTab(before)) return reply('tab-changed');
    if (restrictedPage(before.url)) return reply('restricted');
    if (userRequested) {
      command.preferences = await readAdapterPreferences();
    }
    let response: unknown;
    try {
      response = await send(originalDocumentId);
    } catch (error) {
      traceScan('worker-transport-error', { ...scope, code: transportError(error) }, error);
      if (error instanceof RequestTimeout) return reply('timeout');
      if (transportError(error) === 'TARGET_GONE') return reply('tab-changed');
      connection.receiver = 'unavailable';
      if (!userRequested) return reply(command.action === 'latest' && before.url ? null : 'content-unavailable');
    }
    const staleReceiver = stale(response);
    if (staleReceiver) connection.receiver = 'incompatible';
    if (staleReceiver && !userRequested) return reply('reconnect');
    if (target === 'active' && userRequested && (response == null || staleReceiver)) {
      const current = await targetTab();
      if (!current || changingTab(current) || current.url !== before.url) return reply('tab-changed');
      try {
        connection.injectionAttempted = true;
        const injected = await timed(browser.scripting.executeScript({ target: { tabId, frameIds: [0] },
          files: ['/content-scripts/content.js'] }));
        const documentId = injected[0]?.documentId;
        response = await send(documentId);
      } catch (error) {
        const code = transportError(error);
        traceScan('worker-reconnect-error', { ...scope, code }, error);
        if (error instanceof RequestTimeout) return reply('timeout');
        if (code === 'TARGET_GONE') return reply('tab-changed');
        if (/chrome:\/\/|extensions gallery|cannot be scripted|chrome web store/i.test(String(error))) return reply('restricted');
        if (code === 'NO_RECEIVER' || code === 'CHANNEL_CLOSED') return reply('content-unavailable');
        return reply(staleReceiver ? 'reconnect' : 'permission');
      }
    }
    const after = await targetTab();
    if (!after || changingTab(after) || before.url !== after.url) return reply('tab-changed');
    if (stale(response)) return reply('reconnect');
    if (response == null) return reply('content-unavailable');
    if (!isScanCommandReply(response) || response.requestId !== requestId) {
      traceScan('worker-validation-failed', { ...scope, code: isScanCommandEnvelope(response) ? 'INVALID_STATE_OR_REQUEST' : 'INVALID_ENVELOPE' });
      return reply('invalid-response');
    }
    const { pageId, auto, latest, issue } = response;
    connection.receiver = 'answered';
    traceScan('worker-response-validated', { ...scope, pageId, scanId: latest?.id, fieldCount: latest?.counts.total });
    return reply(issue, { pageId, auto, latest, pageUrl: normalizeApplicationUrl(after.url ?? response.pageUrl) });
  } catch (error) {
    traceScan('worker-failed', scope, error);
    return reply('failed');
  }
}
