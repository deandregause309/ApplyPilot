import { isPagePong, type PageConnectionResponse, type PagePing } from './protocol';

interface PageConnectionTabs {
  query(options: { active: true; windowId: number }): Promise<{ id?: number }[]>;
  sendMessage(tabId: number, message: PagePing, options: { frameId: 0 }): Promise<unknown>;
}

export async function checkPageConnection(
  tabs: PageConnectionTabs,
  windowId: number,
): Promise<PageConnectionResponse> {
  let activeTab: { id?: number } | undefined;
  try {
    [activeTab] = await tabs.query({ active: true, windowId });
  } catch {
    return { type: 'applypilot/page-connection', status: 'error' };
  }

  if (activeTab?.id === undefined) {
    return { type: 'applypilot/page-connection', status: 'unavailable' };
  }

  const ping: PagePing = { type: 'applypilot/page-ping' };
  let response: unknown;
  try {
    response = await tabs.sendMessage(activeTab.id, ping, { frameId: 0 });
  } catch {
    // Unsupported pages have no receiver. Chrome can also close the channel during navigation.
    return { type: 'applypilot/page-connection', status: 'unavailable' };
  }
  return {
    type: 'applypilot/page-connection',
    status: isPagePong(response) ? 'connected' : 'unavailable',
  };
}
