import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { isPageConnectionRequest } from '../lib/messaging/protocol';
import { checkPageConnection } from '../lib/messaging/page-connection';
import { routeScan } from '../lib/messaging/scan-routing';
import { isScanRequest } from '../lib/messaging/scanner';
import { executionEnvelope, executionOwner, executionReply, isExecutionRequest } from '../lib/messaging/execution';
import { routeExecution } from '../lib/messaging/execution-routing';
import { traceExecution } from '../lib/messaging/ExecutionTrace';
import { mappingRepository } from '../lib/storage/classification';
import { answerDraftPrefix, removeLegacyDrafts } from '../lib/storage/answer-draft-migration';
import { migrateGenerationPreferences, readGenerationPreferences, removeGenerationSessions } from '../lib/storage/ai';
import { receiveAttachmentTarget } from '../lib/messaging/attachment-target';
import { isObservation, removeObservation, routeObservation } from '../lib/applications/observation-routing';
import { initializeReminders } from '../lib/applications/reminders';
import { isGenerationCommand, routeGeneration, stopGenerationForTab } from '../lib/messaging/ai-generation';
import { installBackgroundAIRecovery } from '../lib/messaging/background-ai';
import { checkOllama } from '../core/ai/Ollama';
import { defaultGenerationPreferences } from '../models/ai';
import { isResumeCapture } from '../lib/messaging/application-resume';
import { routeResumeCapture } from '../lib/messaging/resume-capture-routing';
import { removeApplicationResumes, removeOtherPageResumes, watchResumeReplacements } from '../lib/storage/application-resumes';
import { normalizeApplicationUrl } from '../core/applications/identity';
import { documentRepository, readDocumentPreferences } from '../lib/storage/documents';
import { clearResumeAnalysis } from '../lib/messaging/resume-analysis';

export default defineBackground({
  type: 'module',
  main() {
    const panelUrl = browser.runtime.getURL('/sidepanel.html');
    initializeReminders();
    installBackgroundAIRecovery();
    documentRepository.subscribe(() => { void clearResumeAnalysis().catch(() => {}); });
    watchResumeReplacements((tabId, attachmentChanged, fallbackChanged) => {
      void clearResumeAnalysis(tabId).catch(() => {});
      void Promise.all([readDocumentPreferences(), readGenerationPreferences()]).then(([documents, ai]) => {
        if (ai.includeResume && documents.resumeContext && (fallbackChanged || attachmentChanged && documents.attachedResumeContext)) {
          stopGenerationForTab(tabId);
        }
      }).catch(() => {});
    });
    void migrateGenerationPreferences().catch(() => {});

    void mappingRepository.migrateRetiredPreferences().catch(() => {});
    void browser.storage.session.get(null).then(async (stored) => {
      await Promise.all(Object.keys(stored).filter((key) => key.startsWith(answerDraftPrefix)).map((key) =>
        navigator.locks.request(key, async () => {
          const current = (await browser.storage.session.get(key))[key];
          const migrated = removeLegacyDrafts(current);
          if (current !== migrated) await browser.storage.session.set({ [key]: migrated });
        })));
    }).catch(() => {});
    browser.tabs.onRemoved.addListener((tabId) => {
      stopGenerationForTab(tabId);
      void clearResumeAnalysis(tabId).catch(() => {});
      void removeGenerationSessions(tabId).catch(() => {});
      void removeObservation(tabId).catch(() => {});
      void removeApplicationResumes(tabId).catch(() => {});
    });
    browser.tabs.onUpdated.addListener((tabId, change) => {
      if (change.status === 'loading' || change.url) stopGenerationForTab(tabId);
      const pageUrl = normalizeApplicationUrl(change.url);
      if (pageUrl) void removeOtherPageResumes(tabId, pageUrl).catch(() => {});
    });

    browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
      if (isResumeCapture(message)) {
        void routeResumeCapture(message, sender).then(sendResponse, () => sendResponse(false));
        return true;
      }
      if (receiveAttachmentTarget(message, sender)) { sendResponse(true); return; }
      if (isObservation(message)) {
        void routeObservation(message, sender).then(sendResponse, () => sendResponse(false));
        return true;
      }
      if (sender.id !== browser.runtime.id || sender.url !== panelUrl) return;
      if (message && typeof message === 'object' && 'type' in message && message.type === 'applypilot/ollama-connection') {
        void readGenerationPreferences().then(async ({ endpoint, model, timeoutSeconds }) => ({
          model, ...await checkOllama({ endpoint, model, timeoutSeconds }),
        })).then(sendResponse, () => sendResponse({
          model: defaultGenerationPreferences.model, state: 'error', models: [],
          message: 'The Local AI worker could not read its settings. Reopen ApplyPilot and try Test Connection again.',
        }));
        return true;
      }
      if (isGenerationCommand(message)) {
        void routeGeneration(message).then(sendResponse, (error: unknown) => {
          if (import.meta.env.DEV) console.debug('[ApplyPilot AI command]', { action: message.action, error: error instanceof Error ? error.name : 'Unknown' });
          sendResponse({ error: 'The background AI command failed. Reopen Autofill and retry.' });
        });
        return true;
      }
      if (isExecutionRequest(message)) {
        traceExecution(message.requestId, 'WORKER_RECEIVED');
        const owner = executionOwner(sender.documentId, message.panelId);
        void routeExecution(message, owner).catch(() =>
          executionReply(message.requestId, 'INTERNAL_ERROR', null, { stage: 'WORKER_RECEIVED' })).then((response) => {
          traceExecution(message.requestId, 'WORKER_RESPONSE_SENT', response.issue ?? response.result?.status);
          sendResponse({ ...response, owner });
        });
        return true;
      }
      const invalidExecution = executionEnvelope(message, 'applypilot/execution-request');
      if (invalidExecution) {
        sendResponse(executionReply(invalidExecution.requestId, invalidExecution.compatible ? 'INVALID_PAYLOAD' : 'PROTOCOL_MISMATCH',
          null, { stage: 'WORKER_RECEIVED' }));
        return;
      }
      if (isScanRequest(message)) {
        void routeScan(message).then(sendResponse);
        return true;
      }
      if (!isPageConnectionRequest(message)) return;

      void checkPageConnection(browser.tabs, message.windowId).then(sendResponse);
      return true;
    });

    // Chrome's built-in side-panel toggle skips the activeTab grant. An ordinary
    // action click grants tab access before opening the panel programmatically.
    const canOpenFromAction = typeof browser.sidePanel.open === 'function';
    if (canOpenFromAction) {
      browser.action.onClicked.addListener((tab) => {
        void browser.sidePanel.open({ windowId: tab.windowId }).catch((error: unknown) => {
          console.error('ApplyPilot could not open its side panel.', error);
        });
      });
    }
    void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: !canOpenFromAction }).catch((error: unknown) => {
      console.error('ApplyPilot could not configure its toolbar action.', error);
    });

    void browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch((error: unknown) => {
      console.error('ApplyPilot could not restrict access to local storage.', error);
    });
    void browser.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
  },
});
