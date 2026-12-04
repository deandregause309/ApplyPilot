import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { isPageConnectionRequest } from '../lib/messaging/protocol';
import { checkPageConnection } from '../lib/messaging/page-connection';

export default defineBackground({
  type: 'module',
  main() {
    const panelUrl = browser.runtime.getURL('/sidepanel.html');

    browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
      if (sender.url !== panelUrl || !isPageConnectionRequest(message)) return;

      void checkPageConnection(browser.tabs, message.windowId).then(sendResponse);
      return true;
    });

    void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error: unknown) => {
      console.error('ApplyPilot could not configure its toolbar action.', error);
    });

    void browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch((error: unknown) => {
      console.error('ApplyPilot could not restrict access to local storage.', error);
    });
  },
});
