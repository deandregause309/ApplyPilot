import { describe, expect, it, vi } from 'vitest';
import { checkPageConnection } from '../../lib/messaging/page-connection';
import { isPageConnectionRequest, isPageConnectionResponse, isPagePing } from '../../lib/messaging/protocol';
import { executionProtocolVersion, isSecureApplicationOrigin } from '../../lib/messaging/execution';
import { routeScan } from '../../lib/messaging/scan-routing';
import { isScanState } from '../../lib/messaging/scanner';
import { scanSchemaVersion } from '../../models/scanner';

const scannerBrowser = vi.hoisted(() => ({
  tabs: { query: vi.fn(), sendMessage: vi.fn() },
  scripting: { executeScript: vi.fn() },
  storage: { local: { get: vi.fn() } },
}));
vi.mock('wxt/browser', () => ({ browser: scannerBrowser }));

describe('scan routing', () => {
  it('recovers a custom page with authorized injection and reuses the receiver afterward', async () => {
    const { tabs, scripting, storage } = scannerBrowser;
    const tab = { id: 12, windowId: 7, url: 'https://careers.example.test/job/42', status: 'loading' };
    const request = { type: 'applypilot/scanner-request' as const, action: 'scan' as const, requestId: crypto.randomUUID(), tabId: 12, windowId: 7 };
    const response = { type: 'applypilot/scanner-state', requestId: request.requestId, pageId: crypto.randomUUID(), issue: null,
      auto: true, latest: null, executionProtocol: executionProtocolVersion };
    tabs.query.mockReset().mockResolvedValue([tab]);
    storage.local.get.mockReset().mockResolvedValue({});
    tabs.sendMessage.mockReset().mockRejectedValueOnce(new Error('Receiving end does not exist')).mockResolvedValue(response);
    scripting.executeScript.mockReset().mockResolvedValue([{ documentId: 'injected-document' }]);

    await expect(routeScan(request)).resolves.toMatchObject({ issue: null, connection: { injectionAttempted: true, receiver: 'answered' } });
    expect(tabs.sendMessage).toHaveBeenLastCalledWith(12, expect.anything(), { documentId: 'injected-document' });
    await expect(routeScan(request)).resolves.toMatchObject({ issue: null, connection: { injectionAttempted: false, receiver: 'answered' } });
    expect(scripting.executeScript).toHaveBeenCalledTimes(1);
  });

  it('reports a denied site grant and refuses a request after switching tabs', async () => {
    const { tabs, scripting, storage } = scannerBrowser;
    const tab = { id: 12, windowId: 7, url: 'https://careers.example.test/job/42', status: 'complete' };
    const request = { type: 'applypilot/scanner-request' as const, action: 'scan' as const, requestId: crypto.randomUUID(), tabId: 12, windowId: 7 };
    tabs.query.mockReset().mockResolvedValue([tab]);
    storage.local.get.mockReset().mockResolvedValue({});
    tabs.sendMessage.mockReset().mockRejectedValue(new Error('Receiving end does not exist'));
    scripting.executeScript.mockReset().mockRejectedValue(new Error('Cannot access contents without permission.'));

    await expect(routeScan(request)).resolves.toMatchObject({ issue: 'permission', connection: { injectionAttempted: true } });
    tabs.query.mockResolvedValue([{ ...tab, id: 13 }]);
    await expect(routeScan(request)).resolves.toMatchObject({ issue: 'tab-changed', connection: { injectionAttempted: false } });
    expect(scripting.executeScript).toHaveBeenCalledTimes(1);
  });
});

describe('message protocol', () => {
  it('accepts a scan that reports a detected but unsupported multiline editor', () => {
    const id = crypto.randomUUID();
    expect(isScanState({ pageId: crypto.randomUUID(), auto: true, latest: {
      id, schemaVersion: scanSchemaVersion, scannedAt: new Date().toISOString(), durationMs: 1,
      application: {}, platform: {}, counts: {}, frames: [], warnings: [], sections: [],
      fields: [{ id: crypto.randomUUID(), scanId: id, tagName: 'div', type: 'unsupported', multiline: true,
        visible: true, section: null, confidence: 1, locators: [], options: [], warnings: [], constraints: {} }],
    } })).toBe(true);
  });

  it('permits execution on HTTPS and explicit loopback origins only', () => {
    expect(isSecureApplicationOrigin('https://jobs.example.test')).toBe(true);
    expect(isSecureApplicationOrigin('http://127.0.0.1:3000')).toBe(true);
    expect(isSecureApplicationOrigin('http://[::1]:3000')).toBe(true);
    expect(isSecureApplicationOrigin('http://jobs.example.test')).toBe(false);
    expect(isSecureApplicationOrigin('http://localhost.example.test')).toBe(false);
    expect(isSecureApplicationOrigin('https://name:password@jobs.example.test')).toBe(false);
  });
  it('accepts a page check scoped to a real window ID', () => {
    expect(isPageConnectionRequest({ type: 'applypilot/check-page-connection', windowId: 7 })).toBe(true);
  });

  it.each([undefined, null, '7', -1, 1.5, Number.NaN])('rejects an invalid window ID (%s)', (windowId) => {
    expect(isPageConnectionRequest({ type: 'applypilot/check-page-connection', windowId })).toBe(false);
  });

  it('distinguishes page pings from other messages', () => {
    expect(isPagePing({ type: 'applypilot/page-ping' })).toBe(true);
    expect(isPagePing({ type: 'applypilot/page-pong' })).toBe(false);
    expect(isPagePing(null)).toBe(false);
  });

  it('validates the worker response status', () => {
    expect(isPageConnectionResponse({ type: 'applypilot/page-connection', status: 'connected' })).toBe(true);
    expect(isPageConnectionResponse({ type: 'applypilot/page-connection', status: 'ready' })).toBe(false);
  });
});

describe('checkPageConnection', () => {
  const createTabs = () => ({
    query: vi.fn<() => Promise<{ id?: number }[]>>().mockResolvedValue([{ id: 12 }]),
    sendMessage: vi.fn<() => Promise<unknown>>().mockResolvedValue({ type: 'applypilot/page-pong' }),
  });

  it('pings the top frame of the active tab in the panel window', async () => {
    const tabs = createTabs();

    await expect(checkPageConnection(tabs, 7)).resolves.toEqual({
      type: 'applypilot/page-connection',
      status: 'connected',
    });
    expect(tabs.query).toHaveBeenCalledWith({ active: true, windowId: 7 });
    expect(tabs.sendMessage).toHaveBeenCalledWith(12, { type: 'applypilot/page-ping' }, { frameId: 0 });
  });

  it('skips the ping when the active tab is gone', async () => {
    const tabs = createTabs();
    tabs.query.mockResolvedValue([]);

    await expect(checkPageConnection(tabs, 7)).resolves.toMatchObject({ status: 'unavailable' });
    expect(tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('reports a missing receiver as unavailable', async () => {
    const tabs = createTabs();
    tabs.sendMessage.mockRejectedValue(new Error('No receiver'));

    await expect(checkPageConnection(tabs, 7)).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('handles a synchronous browser API failure when sending the ping', async () => {
    const tabs = createTabs();
    tabs.sendMessage.mockImplementation(() => { throw new Error('Extension context invalidated'); });

    await expect(checkPageConnection(tabs, 7)).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('requires a valid pong to report a connection', async () => {
    const tabs = createTabs();
    tabs.sendMessage.mockResolvedValue({ type: 'other/pong' });

    await expect(checkPageConnection(tabs, 7)).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('reports a failed tab query separately', async () => {
    const tabs = createTabs();
    tabs.query.mockRejectedValue(new Error('Window is gone'));

    await expect(checkPageConnection(tabs, 7)).resolves.toMatchObject({ status: 'error' });
    expect(tabs.sendMessage).not.toHaveBeenCalled();
  });
});
