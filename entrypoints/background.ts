import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { isPageConnectionRequest } from '../lib/messaging/protocol';
import { checkPageConnection } from '../lib/messaging/page-connection';
import { routeScan } from '../lib/messaging/scan-routing';
import { isScanRequest } from '../lib/messaging/scanner';
import { isExecutionRequest } from '../lib/messaging/execution';
import { routeExecution } from '../lib/messaging/execution-routing';

export default defineBackground({
  type: 'module',
  main() {
    const panelUrl = browser.runtime.getURL('/sidepanel.html');

    browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id || sender.url !== panelUrl) return;
      if (isExecutionRequest(message)) {
        void routeExecution(message, sender.documentId).then(sendResponse);
        return true;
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
  },
});
