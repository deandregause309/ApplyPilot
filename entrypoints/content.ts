import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { isPagePing, type PagePong } from '../lib/messaging/protocol';

export default defineContentScript({
  matches: [
    'https://boards.greenhouse.io/*',
    'https://job-boards.greenhouse.io/*',
    'https://job-boards.eu.greenhouse.io/*',
    'https://jobs.lever.co/*',
    'https://jobs.eu.lever.co/*',
    'https://jobs.ashbyhq.com/*',
  ],
  runAt: 'document_start',
  main(ctx) {
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (
      message: unknown,
      sender,
      sendResponse,
    ) => {
      // A service worker has no sender tab. Ignore requests from content scripts.
      if (sender.id !== browser.runtime.id || sender.tab || !isPagePing(message)) return;

      sendResponse({ type: 'applypilot/page-pong' } satisfies PagePong);
    };

    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(onMessage));
  },
});
