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
import { installBackgroundAIRecovery, stopBackgroundAIForResume } from '../lib/messaging/background-ai';
import { checkOllama } from '../core/ai/Ollama';
import { defaultGenerationPreferences } from '../models/ai';
import { isResumeCapture } from '../lib/messaging/application-resume';
import { routeResumeCapture } from '../lib/messaging/resume-capture-routing';
import { removeApplicationResumes, removeOtherPageResumes, watchResumeReplacements } from '../lib/storage/application-resumes';
import { normalizeApplicationUrl } from '../core/applications/identity';
import { watchResumeAssociations } from '../lib/storage/resume-associations';
import { applicationJobKey, pendingApplication, type ApplicationJob } from '../core/ai/ApplicationQueue';
import { readQueueRecord } from '../lib/storage/application-queue';
import { applicationQueueRows, authorizeQueueAttachment, closeApplicationJobForTab, controlApplicationJob, installApplicationQueue, isApplicationRegistration,
  pauseReplacedApplication, recordRegistrationFailure, registerApplication,
  stopApplicationJobForTab } from '../lib/applications/ApplicationQueueManager';

export default defineBackground({
  type: 'module',
  main() {
    const panelUrl = browser.runtime.getURL('/sidepanel.html');
    initializeReminders();
    installBackgroundAIRecovery();
    installApplicationQueue();
    watchResumeAssociations(stopBackgroundAIForResume);
    watchResumeReplacements((tabId, attachmentChanged, fallbackChanged, jobChanged) => {
      const observedAt = Date.now();
      void readGenerationPreferences().then((ai) => {
        if (jobChanged || ai.includeResume && (fallbackChanged || attachmentChanged)) {
          stopGenerationForTab(tabId, undefined, observedAt);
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
    const replacing = new Map<number, Promise<boolean>>();
    browser.tabs.onReplaced.addListener((added, removed) => {
      const paused = pauseReplacedApplication(removed, added).catch((error: unknown) => { console.error(error); return false; });
      replacing.set(removed, paused);
      void paused.finally(() => setTimeout(() => replacing.delete(removed), 5000));
    });
    browser.tabs.onRemoved.addListener((tabId) => {
      stopGenerationForTab(tabId);
      void Promise.resolve(replacing.get(tabId)).then(async (paused) => {
        if (paused) return;
        await closeApplicationJobForTab(tabId);
        await removeGenerationSessions(tabId);
      }).catch(console.error);
      void removeObservation(tabId).catch(() => {});
      void removeApplicationResumes(tabId).catch(() => {});
    });
    browser.tabs.onUpdated.addListener((tabId, change, tab) => {
      const destination = change.url ?? (change.status === 'loading' ? tab.pendingUrl : undefined);
      if (!tab.discarded && destination) {
        // Ignore anchors and tracking-only changes. Page closure still invalidates a real reload.
        const pageUrl = normalizeApplicationUrl(destination);
        const observedAt = Date.now();
        stopGenerationForTab(tabId, undefined, observedAt, pageUrl);
        stopApplicationJobForTab(tabId, undefined, observedAt, pageUrl);
      }
      if (!tab.discarded && change.status === 'complete') {
        const observedAt = Date.now();
        void readQueueRecord<ApplicationJob>(applicationJobKey(tabId)).then(async (job) => {
          if (!job || job.createdAt > observedAt || job.replacementTabId !== undefined || !pendingApplication(job.status)) return;
          const reply = await routeScan({ type: 'applypilot/scanner-request', action: 'latest',
            tabId, windowId: tab.windowId, requestId: crypto.randomUUID() }, 'scanned-tab');
          if (reply.state && reply.state.pageId !== job.pageId) {
            stopGenerationForTab(tabId, job.pageId, observedAt);
            stopApplicationJobForTab(tabId, job.pageId, observedAt);
          }
        }).catch(console.error);
      }
      const pageUrl = normalizeApplicationUrl(change.url);
      if (pageUrl) void removeOtherPageResumes(tabId, pageUrl).catch(() => {});
    });

    browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
      if (sender.id === browser.runtime.id && sender.frameId === 0 && sender.tab?.id !== undefined &&
        message && typeof message === 'object' && 'type' in message && message.type === 'applypilot/application-document-closed' &&
        'pageId' in message && typeof message.pageId === 'string' && /^[a-f\d-]{36}$/i.test(message.pageId)) {
        stopGenerationForTab(sender.tab.id, message.pageId);
        stopApplicationJobForTab(sender.tab.id, message.pageId);
        sendResponse(true);
        return;
      }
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
      if (message && typeof message === 'object' && 'type' in message && message.type === 'applypilot/application-queue') {
        const command = message as { action?: string; job?: unknown; tabId?: number; jobId?: string; approved?: boolean };
        if (command.action === 'list') {
          void applicationQueueRows().then(sendResponse, () => sendResponse({ error: 'The application queue could not be read.' }));
          return true;
        }
        if (command.action === 'register' && isApplicationRegistration(command.job)) {
          const job = command.job;
          void registerApplication(job).then(sendResponse, (error: unknown) => {
            const issue = error instanceof Error ? error.message : 'The application could not be registered.';
            sendResponse({ error: issue });
            void recordRegistrationFailure(job, issue).catch(console.error);
          });
          return true;
        }
        if ((command.action === 'retry' || command.action === 'cancel' || command.action === 'undo-preparation') &&
          typeof command.tabId === 'number' && typeof command.jobId === 'string') {
          void controlApplicationJob(command.tabId, command.jobId, command.action).then(sendResponse, (error: unknown) => sendResponse({
            error: error instanceof Error ? error.message : 'The application queue action failed.',
          }));
          return true;
        }
        if (command.action === 'authorize-attachment' && typeof command.tabId === 'number' &&
          typeof command.jobId === 'string' && typeof command.approved === 'boolean') {
          void authorizeQueueAttachment(command.tabId, command.jobId, command.approved).then(sendResponse, () => sendResponse(false));
          return true;
        }
        sendResponse({ error: 'The application queue request is invalid. Reopen Autofill and scan the application.' });
        return;
      }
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
