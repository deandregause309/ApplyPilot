import { describe, expect, it, vi } from 'vitest';
import { checkPageConnection } from '../../lib/messaging/page-connection';
import { isPageConnectionRequest, isPageConnectionResponse, isPagePing } from '../../lib/messaging/protocol';
import { isSecureApplicationOrigin } from '../../lib/messaging/execution';

describe('message protocol', () => {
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
