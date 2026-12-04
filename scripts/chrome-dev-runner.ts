import { launch, type LaunchedChrome, type RemoteDebuggingPipes } from 'chrome-launcher';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExtensionRunner, Wxt } from 'wxt';

interface LoadUnpackedResponse {
  id?: number;
  result?: { id?: string };
  error?: { message: string };
}

function installExtension({ incoming, outgoing }: RemoteDebuggingPipes, path: string): Promise<string> {
  // Chrome's private DevTools pipe carries NUL-delimited JSON messages.
  return new Promise((resolve, reject) => {
    let buffered = '';
    const timeout = setTimeout(() => fail(new Error('Chrome did not respond while loading ApplyPilot.')), 10_000);

    function cleanup() {
      clearTimeout(timeout);
      incoming.off('data', onData);
      incoming.off('close', onClose);
      incoming.off('error', fail);
      outgoing.off('error', fail);
    }

    function fail(error: Error) {
      cleanup();
      reject(error);
    }

    function onClose() {
      fail(new Error('Chrome closed before ApplyPilot was loaded.'));
    }

    function onData(chunk: string) {
      buffered += chunk;
      let delimiter = buffered.indexOf('\0');
      while (delimiter !== -1) {
        const message = JSON.parse(buffered.slice(0, delimiter)) as LoadUnpackedResponse;
        buffered = buffered.slice(delimiter + 1);
        if (message.id === 1) {
          if (!message.result?.id) {
            fail(new Error(message.error?.message ?? 'Chrome did not return an extension ID.'));
          } else {
            cleanup();
            resolve(message.result.id);
          }
          return;
        }
        delimiter = buffered.indexOf('\0');
      }
    }

    incoming.setEncoding('utf8');
    incoming.on('data', onData);
    incoming.once('close', onClose);
    incoming.once('error', fail);
    outgoing.once('error', fail);
    outgoing.write(`${JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path } })}\0`);
  });
}

export function createChromeDevRunner(wxt: Wxt): ExtensionRunner {
  let chrome: LaunchedChrome | undefined;

  return {
    async canOpen() {
      return true;
    },

    async openBrowser() {
      const userDataDir = join(wxt.config.wxtDir, 'chrome-profile');
      await mkdir(userDataDir, { recursive: true });
      chrome = await launch({
        chromePath: wxt.config.webExt.config.binaries?.chrome,
        userDataDir,
        ignoreDefaultFlags: true,
        chromeFlags: [
          '--no-first-run',
          '--no-default-browser-check',
          '--remote-debugging-pipe',
          // Required for loading a local unpacked extension through the private pipe.
          '--enable-unsafe-extension-debugging',
        ],
      });

      try {
        const pipes = chrome.remoteDebuggingPipes;
        if (!pipes) throw new Error('Chrome did not open its DevTools pipe.');
        const extensionId = await installExtension(pipes, wxt.config.outDir);
        wxt.logger.success(`Opened Chrome (PID ${chrome.pid}) with ApplyPilot installed (${extensionId}).`);
      } catch (error) {
        chrome.kill();
        chrome = undefined;
        throw new Error('Could not load ApplyPilot in Chrome. Automatic loading requires Chrome 126 or later.', { cause: error });
      }
    },

    async closeBrowser() {
      chrome?.kill();
      chrome = undefined;
    },
  };
}
