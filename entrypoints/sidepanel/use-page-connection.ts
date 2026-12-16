import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import {
  isPageConnectionResponse,
  type PageConnectionRequest,
  type PageConnectionResponse,
} from '../../lib/messaging/protocol';

export type ConnectionStatus = PageConnectionResponse['status'] | 'checking';

export function usePageConnection() {
  const [status, setStatus] = useState<ConnectionStatus>('checking');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let disposed = false;
    let generation = 0;
    let windowId: number | undefined;
    const unsubscribe: (() => void)[] = [];

    const checkPage = async (targetWindowId: number) => {
      const currentCheck = ++generation;
      setStatus('checking');

      let nextStatus: ConnectionStatus = 'error';
      try {
        const request: PageConnectionRequest = {
          type: 'applypilot/check-page-connection',
          windowId: targetWindowId,
        };
        const response: unknown = await browser.runtime.sendMessage(request);
        if (isPageConnectionResponse(response)) nextStatus = response.status;
      } catch {
        // Chrome may invalidate the panel context while reloading the extension.
      }

      if (!disposed && currentCheck === generation) setStatus(nextStatus);
    };

    const onActivated: Parameters<typeof browser.tabs.onActivated.addListener>[0] = (tab) => {
      if (tab.windowId === windowId) void checkPage(tab.windowId);
    };
    const onUpdated: Parameters<typeof browser.tabs.onUpdated.addListener>[0] = (_id, change, tab) => {
      if (!tab.active || tab.windowId !== windowId) return;

      if (change.status === 'loading' && tab.pendingUrl && tab.pendingUrl !== tab.url && !change.url) {
        generation++;
        setStatus('checking');
      } else if (change.status === 'complete' || change.url) {
        void checkPage(tab.windowId);
      }
    };

    const initialize = async () => {
      try {
        const window = await browser.windows.getCurrent();
        if (disposed) return;
        windowId = window.id;
        if (windowId === undefined) {
          setStatus('error');
          return;
        }

        const { onActivated: tabActivated, onUpdated: tabUpdated } = browser.tabs;
        tabActivated.addListener(onActivated);
        unsubscribe.push(() => tabActivated.removeListener(onActivated));
        tabUpdated.addListener(onUpdated);
        unsubscribe.push(() => tabUpdated.removeListener(onUpdated));
        await checkPage(windowId);
      } catch {
        if (!disposed) setStatus('error');
      }
    };

    void initialize();

    return () => {
      disposed = true;
      for (const removeListener of unsubscribe) removeListener();
    };
  }, [attempt]);

  const refresh = useCallback(() => setAttempt((previous) => previous + 1), []);
  return { status, refresh };
}
