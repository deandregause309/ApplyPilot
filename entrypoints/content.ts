import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { isPagePing, type PagePong } from '../lib/messaging/protocol';
import { isScanCommand, type ScanUpdate } from '../lib/messaging/scanner';
import { executionReply, isExecutionCommand } from '../lib/messaging/execution';
import { createScanSession } from '../core/scanner/ScanSession';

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
    const world = globalThis as typeof globalThis & { applyPilotScanner?: object };
    if (world.applyPilotScanner) return;
    const session = createScanSession(document, (pageId) => {
      const update: ScanUpdate = { type: 'applypilot/scanner-update', pageId };
      void browser.runtime.sendMessage(update).catch(() => { /* The side panel may be closed. */ });
    });
    world.applyPilotScanner = session;
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (
      message: unknown,
      sender,
      sendResponse,
    ) => {
      // Only extension contexts without a sender tab can send scanner commands.
      if (sender.id !== browser.runtime.id || sender.tab || sender.url !== browser.runtime.getURL('/background.js')) return;

      if (isPagePing(message)) sendResponse({ type: 'applypilot/page-pong' } satisfies PagePong);
      else if (isScanCommand(message)) sendResponse(session.handle(message));
      else if (isExecutionCommand(message)) {
        void session.execute(message).then(sendResponse, () => sendResponse(executionReply(message.requestId, 'INVALID_REQUEST')));
        return true;
      }
    };

    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => {
      browser.runtime.onMessage.removeListener(onMessage);
      session.dispose();
      if (world.applyPilotScanner === session) delete world.applyPilotScanner;
    });
  },
});
