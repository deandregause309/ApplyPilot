import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { isPagePing, type PagePong } from '../lib/messaging/protocol';
import { isScanCommand, type ScanUpdate } from '../lib/messaging/scanner';
import { executionEnvelope, executionReply, isExecutionCommand, isSecureApplicationOrigin } from '../lib/messaging/execution';
import { executionStages, type ExecutionStage } from '../models/execution';
import { createScanSession } from '../core/scanner/ScanSession';
import { traceExecution } from '../lib/messaging/ExecutionTrace';
import { traceScan } from '../lib/messaging/ScanTrace';
import { observeApplications } from '../lib/applications/observation';
import { normalizeApplicationUrl } from '../core/applications/identity';
import { observeResume } from '../lib/messaging/observe-resume';
import { createPostingContext } from '../core/ats/PostingContext';

export default defineContentScript({
  matches: [
    'https://boards.greenhouse.io/*',
    'https://job-boards.greenhouse.io/*',
    'https://job-boards.eu.greenhouse.io/*',
    'https://jobs.lever.co/*',
    'https://jobs.eu.lever.co/*',
    'https://jobs.ashbyhq.com/*',
    'https://careers.kula.ai/*',
    'https://jobs.smartrecruiters.com/oneclick-ui/*',
  ],
  runAt: 'document_start',
  main(ctx) {
    const world = globalThis as typeof globalThis & { applyPilotScanner?: object };
    if (world.applyPilotScanner) return;
    const tracking = observeApplications(document);
    const session = createScanSession(document, (pageId) => {
      const update: ScanUpdate = { type: 'applypilot/scanner-update', pageId };
      void browser.runtime.sendMessage(update).catch(() => { /* The side panel may be closed. */ });
    }, tracking.report, (pageId) => {
      void browser.runtime.sendMessage({ type: 'applypilot/application-document-closed', pageId }).catch(() => {});
    });
    world.applyPilotScanner = session;
    const resumes = isSecureApplicationOrigin(location.origin) ? observeResume(document, session.resumeSnapshot) : undefined;
    const postingContext = createPostingContext(document);
    const onMessage: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (
      message: unknown,
      sender,
      sendResponse,
    ) => {
      // Only extension contexts without a sender tab can send scanner commands.
      if (sender.id !== browser.runtime.id || sender.tab || sender.url !== browser.runtime.getURL('/background.js')) return;

      if (isPagePing(message)) sendResponse({ type: 'applypilot/page-pong' } satisfies PagePong);
      else if (isScanCommand(message)) {
        const start = performance.now();
        traceScan('content-received', { type: message.type, requestId: message.requestId, frameId: 0 });
        const response = session.handle(message);
        if (message.action === 'scan' || message.action === 'automatic' && message.enabled) tracking.refresh();
        traceScan('content-serialize-response', { type: response.type, requestId: response.requestId, frameId: 0,
          pageId: response.pageId, scanId: response.latest?.id, fieldCount: response.latest?.counts.total,
          code: response.issue ?? undefined, durationMs: performance.now() - start });
        const pageUrl = normalizeApplicationUrl(document.URL);
        const refresh = !response.issue && (message.action === 'scan' || message.action === 'automatic' && message.enabled);
        const snapshot = refresh ? session.resumeSnapshot(false) : null;
        const latest = response.latest;
        void Promise.all([snapshot && resumes?.scan(snapshot).catch(() => {}), latest && postingContext(latest, refresh)])
          .then(([, enriched]) => sendResponse({ ...response, latest: enriched ?? latest, pageUrl }),
            () => sendResponse({ ...response, pageUrl }));
        return true;
      }
      else if (isExecutionCommand(message)) {
        let stage: ExecutionStage = 'CONTENT_RECEIVED';
        const mark = (next: ExecutionStage) => {
          if (executionStages.indexOf(next) >= executionStages.indexOf(stage)) stage = next;
          traceExecution(message.requestId, next);
        };
        mark(stage);
        void session.execute(message, mark).then(async (response) => {
          if (message.action === 'check-file' && !response.issue && !response.result) {
            const recorded: unknown = await browser.runtime.sendMessage({ type: 'applypilot/attachment-target', requestId: message.requestId })
              .catch(() => false);
            if (recorded !== true) { sendResponse(executionReply(message.requestId, 'DOCUMENT_CHANGED', null, { stage })); return; }
          }
          traceExecution(message.requestId, 'CONTENT_RESPONSE_SENT', response.issue ?? response.result?.status);
          sendResponse({ ...response, delivery: { stage } });
        }, () => {
          traceExecution(message.requestId, 'CONTENT_RESPONSE_SENT', 'INTERNAL_ERROR');
          sendResponse(executionReply(message.requestId, 'INTERNAL_ERROR', null, { stage }));
        });
        return true;
      }
      const invalid = executionEnvelope(message, 'applypilot/execution-command');
      if (invalid) sendResponse(executionReply(invalid.requestId, invalid.compatible ? 'INVALID_PAYLOAD' : 'PROTOCOL_MISMATCH'));
    };

    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => {
      try {
        if (browser.runtime.id) browser.runtime.onMessage.removeListener(onMessage);
      } finally {
        tracking.dispose();
        resumes?.dispose();
        session.dispose();
        if (world.applyPilotScanner === session) delete world.applyPilotScanner;
      }
    });
  },
});
