import { launch, type LaunchedChrome, type RemoteDebuggingPipes } from 'chrome-launcher';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExtensionRunner, Wxt } from 'wxt';

interface DevToolsMessage {
  id?: number;
  result?: unknown;
  error?: { message: string };
}

function devTools({ incoming, outgoing }: RemoteDebuggingPipes) {
  const commands = new Map<number, (error: Error | undefined, result?: unknown) => void>();
  let nextId = 0;
  let buffer = '';

  function onData(chunk: string) {
    buffer += chunk;
    let delimiter = buffer.indexOf('\0');
    while (delimiter !== -1) {
      const message = JSON.parse(buffer.slice(0, delimiter)) as DevToolsMessage;
      buffer = buffer.slice(delimiter + 1);
      if (message.id !== undefined) {
        commands.get(message.id)?.(message.error && new Error(message.error.message), message.result);
      }
      delimiter = buffer.indexOf('\0');
    }
  }

  function fail(error: Error) {
    for (const command of commands.values()) command(error);
  }
  const closed = () => fail(new Error('Chrome closed while loading ApplyPilot.'));
  incoming.setEncoding('utf8');
  incoming.on('data', onData);
  incoming.once('close', closed);
  incoming.once('error', fail);
  outgoing.once('error', fail);

  return {
    send<T>(method: string, params?: object, sessionId?: string): Promise<T> {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const finish = (error: Error | undefined, result?: unknown) => {
          clearTimeout(timeout);
          commands.delete(id);
          if (error) reject(error);
          else resolve(result as T);
        };
        const timeout = setTimeout(() => finish(new Error(`Chrome did not respond to ${method}.`)), 10_000);
        commands.set(id, finish);
        // Chrome's private DevTools pipe carries NUL-delimited JSON messages.
        outgoing.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
      });
    },
    close() {
      incoming.off('data', onData);
      incoming.off('close', closed);
      incoming.off('error', fail);
      outgoing.off('error', fail);
    },
  };
}

async function poll<T>(check: () => Promise<T | undefined>, timeout = 4000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
}

async function extensionTab(protocol: ReturnType<typeof devTools>, url: string, expression: string) {
  const { targetId } = await protocol.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
  try {
    const { sessionId } = await protocol.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const navigation = await protocol.send<{ errorText?: string }>('Page.navigate', { url }, sessionId);
    if (navigation.errorText) throw new Error(`Chrome could not open ${url}: ${navigation.errorText}`);
    const pageReady = await poll(async () => {
      const state = await protocol.send<{ result: { value?: boolean } }>('Runtime.evaluate', {
        expression: `location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`, returnByValue: true,
      }, sessionId).catch(() => undefined);
      return state?.result.value || undefined;
    });
    if (!pageReady) throw new Error(`Chrome did not load the temporary development tab at ${url}.`);
    const response = await protocol.send<{ result: { value?: { error?: string } }; exceptionDetails?: unknown }>(
      'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId).catch((error: unknown) => {
      throw new Error(`Chrome did not finish checking ${url}.`, { cause: error });
    });
    if (response.exceptionDetails || response.result.value?.error) {
      throw new Error(response.result.value?.error ?? 'Chrome could not refresh the development extension.');
    }
  } finally {
    await protocol.send('Target.closeTarget', { targetId }).catch(() => {});
  }
}

async function installExtension(pipes: RemoteDebuggingPipes, path: string, existingProfile: boolean) {
  const protocol = devTools(pipes);
  try {
    const { id } = await protocol.send<{ id?: string }>('Extensions.loadUnpacked', { path });
    if (!id) throw new Error('Chrome did not return an extension ID.');
    const origin = `chrome-extension://${id}/`;
    const url = origin + 'background.js';
    const workers = async () => {
      const { targetInfos } = await protocol.send<{ targetInfos: { type: string; url: string; targetId: string }[] }>('Target.getTargets');
      return targetInfos.filter((target) => target.type === 'service_worker' && target.url === url);
    };
    const previous = new Set<string>();
    if (existingProfile) {
      // An existing profile can retain a registered background script from an earlier build.
      (await workers()).forEach(({ targetId }) => previous.add(targetId));
      // Reload from the installed extension. Chrome can destroy the page before acknowledging the call.
      await extensionTab(protocol, origin + 'resume-parser.html', 'chrome.runtime.reload()').catch(() => {});
    }
    const findReplacement = async () => {
      const active = await workers();
      if (active.some(({ targetId }) => previous.has(targetId))) return;
      return active[0];
    };
    if (!await poll(findReplacement, 1500)) {
      // Wake an idle worker without scanning an application or contacting Ollama.
      await extensionTab(protocol, origin + 'resume-parser.html',
        `chrome.runtime.sendMessage({type:'applypilot/dev-worker-probe'}).catch(() => undefined)`);
      if (!await poll(findReplacement)) throw new Error('Chrome did not start the refreshed ApplyPilot background worker.');
    }
    return id;
  } finally {
    protocol.close();
  }
}

export function createChromeDevRunner(wxt: Wxt): ExtensionRunner {
  let chrome: LaunchedChrome | undefined;

  return {
    async canOpen() {
      return true;
    },

    async openBrowser() {
      const userDataDir = join(wxt.config.wxtDir, 'chrome-profile');
      const existingProfile = await access(join(userDataDir, 'Default', 'Preferences')).then(() => true, () => false);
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
        const extensionId = await installExtension(pipes, wxt.config.outDir, existingProfile);
        wxt.logger.success(`Opened Chrome (PID ${chrome.pid}) with the refreshed ApplyPilot extension (${extensionId}).`);
      } catch (error) {
        chrome.kill();
        chrome = undefined;
        throw new Error('Could not load and verify ApplyPilot in Chrome. Automatic loading requires Chrome 126 or later.', { cause: error });
      }
    },

    async closeBrowser() {
      chrome?.kill();
      chrome = undefined;
    },
  };
}
