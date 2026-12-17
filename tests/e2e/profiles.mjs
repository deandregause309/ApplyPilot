import assert from 'node:assert/strict';
import console from 'node:console';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { env } from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { launch } from 'chrome-launcher';

const runtimeExceptions = [];

function devTools({ incoming, outgoing }) {
  let id = 0;
  let buffer = '';
  const pending = new Map();
  incoming.setEncoding('utf8');
  incoming.on('data', (chunk) => {
    buffer += chunk;
    let delimiter;
    while ((delimiter = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, delimiter));
      buffer = buffer.slice(delimiter + 1);
      if (message.method === 'Runtime.exceptionThrown') runtimeExceptions.push(message.params.exceptionDetails.text);
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    }
  });
  function disconnect() {
    for (const request of pending.values()) request.reject(new Error('Chrome closed its DevTools pipe.'));
    pending.clear();
  }
  incoming.once('close', disconnect);
  incoming.once('error', disconnect);
  outgoing.once('error', disconnect);
  return (method, params, sessionId) => {
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      outgoing.write(`${JSON.stringify({ id: requestId, method, params, sessionId })}\0`);
    });
  };
}

async function eventually(label, condition) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const match = await condition();
      if (match) return match;
    } catch (error) {
      if (!/execution context|context was destroyed|ENOENT/i.test(error.message)) throw error;
    }
    await delay(75);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function panel(send, sessionId) {
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }

  const text = (value) => JSON.stringify(value);
  async function visibleText(value) {
    try {
      return await eventually(value, () => evaluate(`document.body.innerText.includes(${text(value)})`));
    } catch (error) {
      const status = await evaluate(`[...document.querySelectorAll('[role="alert"], [role="status"], dialog[open]')].map(item => item.textContent.trim())`);
      throw new Error(`${error.message} Panel status: ${status.join(' | ')}`, { cause: error });
    }
  }
  const click = (label) => eventually(`button ${label}`, () => evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === ${text(label)} && item.offsetWidth && !item.disabled);
    if (!button) return false;
    button.click();
    return true;
  })()`));
  const details = (label) => evaluate(`(() => {
    const heading = [...document.querySelectorAll('summary')].find(item => item.textContent.trim() === ${text(label)});
    if (!heading) throw Error('Details section not found');
    heading.parentElement.open = true;
  })()`);
  const fill = (label, value) => eventually(`field ${label}`, () => evaluate(`(() => {
    const label = [...document.querySelectorAll('label')].find(item => item.textContent.trim().startsWith(${text(label)}) && item.control?.offsetWidth);
    const field = label?.control;
    if (!field || field.disabled) return false;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set;
    setter.call(field, ${text(value)});
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return true;
  })()`));
  return { evaluate, click, details, fill, visibleText };
}

const testRoot = await realpath(tmpdir());
const profileDir = await mkdtemp(join(testRoot, 'applypilot-profiles-'));
const downloads = join(profileDir, 'downloads');
await mkdir(downloads);
let chrome;
let send;

async function openBrowser() {
  chrome = await launch({
    chromePath: env.APPLYPILOT_TEST_CHROME,
    userDataDir: profileDir,
    ignoreDefaultFlags: true,
    chromeFlags: ['--headless=new', '--no-first-run', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging'],
  });
  send = devTools(chrome.remoteDebuggingPipes);
  const { id } = await send('Extensions.loadUnpacked', { path: resolve('.output/chrome-mv3') });
  return id;
}

async function openPanel(id) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 740, deviceScaleFactor: 1, mobile: false }, sessionId);
  const navigation = await send('Page.navigate', { url: `chrome-extension://${id}/sidepanel.html` }, sessionId);
  assert.equal(navigation.errorText, undefined);
  const ui = panel(send, sessionId);
  await ui.visibleText('Application');
  return { ui, sessionId };
}

async function closeBrowser() {
  if (!chrome) return;
  const instance = chrome;
  chrome = undefined;
  if (instance.process.exitCode !== null) return;
  const exited = once(instance.process, 'exit');
  void send('Browser.close').catch(() => undefined);
  const closed = await Promise.race([exited.then(() => true), delay(5000, false, { ref: false })]);
  if (!closed) instance.kill();
  await exited;
}

try {
  let id = await openBrowser();
  let { ui, sessionId } = await openPanel(id);
  await ui.click('Create profile');
  const key = async (value, virtualCode) => {
    const event = { key: value, code: value === ' ' ? 'Space' : value, windowsVirtualKeyCode: virtualCode };
    await send('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' }, sessionId);
    await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' }, sessionId);
  };
  await send('Page.bringToFront', {}, sessionId);
  await eventually('profile tab after opening the editor', () => ui.evaluate(`document.querySelector('nav [aria-current=page]')?.textContent.trim() === 'Profiles'`));
  await ui.evaluate(`document.querySelector('nav [aria-current=page]').focus()`);
  await key('Tab', 9);
  assert.equal(await ui.evaluate('document.activeElement.textContent.trim()'), 'Resumes');
  await key(' ', 32);
  await eventually('keyboard opens Resumes', () => ui.evaluate(`document.querySelector('main h1')?.textContent.trim() === 'Resumes'`));
  await ui.click('Profiles');
  await ui.click('New profile');
  await ui.click('Save profile');
  await ui.visibleText('Profile name is required.');
  await ui.fill('Profile name', 'Browser Test Engineering');
  await ui.fill('Legal first name', 'Example');
  await ui.details('Work Experience');
  await ui.click('Add employment record');
  await ui.fill('Company name', 'Example Company');
  await ui.fill('Job title', 'Engineer');
  await ui.click('Add employment record');
  await ui.evaluate(`(() => {
    const field = [...document.querySelectorAll('label')].filter(label => label.textContent === 'Company name').at(-1).control;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Earlier Company');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await ui.click('Move up');
  await ui.details('Education');
  await ui.click('Add education record');
  await ui.fill('School or university', 'Example College');
  await ui.fill('Degree type', 'Bachelor of Science');
  await ui.details('Employment Eligibility');
  assert.equal(await ui.evaluate(`([...document.querySelectorAll('label')].find(label => label.textContent === 'Authorized to work in that country')).control.value`), 'unspecified');
  await ui.fill('Authorized to work in that country', 'no');
  await ui.details('Skills');
  await ui.fill('Technical skills', 'TypeScript');
  await ui.click('Add');
  await ui.fill('Technical skills', 'typescript');
  await ui.visibleText('This entry already exists.');
  await ui.details('Saved Answers');
  await ui.click('Add saved answer');
  await ui.fill('Question', 'What is your work preference?');
  await ui.fill('Answer', 'Remote');
  await ui.fill('Search saved answers', 'No match');
  await ui.visibleText('No answers match your search.');
  await ui.fill('Search saved answers', 'Remote');
  assert.equal(await ui.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
  await ui.click('Save profile');
  await ui.visibleText('Profile saved.');

  await ui.click('Edit');
  await ui.details('Professional');
  await ui.fill('Current job title', 'Example Engineer');
  await ui.click('Autofill');
  await ui.visibleText('Leave without saving?');
  await key('Escape', 27);
  await eventually('Escape dismisses the confirmation', () => ui.evaluate(`!document.querySelector('dialog[open]')`));
  await ui.click('Save profile');
  await ui.visibleText('Example Engineer');
  await ui.click('Duplicate');
  await ui.visibleText('Browser Test Engineering (copy)');
  await ui.click('Autofill');
  const options = await ui.evaluate(`[...document.querySelector('#active-profile').options].map(option => [option.value, option.textContent])`);
  const copyId = options.find(([, label]) => label === 'Browser Test Engineering (copy)')?.[0];
  assert.ok(copyId);
  await ui.fill('Active profile', copyId);
  await eventually('selected active profile', () => ui.evaluate(`document.querySelector('#active-profile').value === ${JSON.stringify(copyId)}`));
  assert.equal(await ui.evaluate(`document.querySelector('button[aria-label="Autofill application"]').disabled`), true);

  const secondPanel = (await openPanel(id)).ui;
  await secondPanel.click('Profiles');
  await secondPanel.click('New profile');
  await secondPanel.fill('Profile name', 'Second panel profile');
  await secondPanel.click('Save profile');
  await secondPanel.visibleText('Profile saved.');
  await eventually('profile update in the first panel', () => ui.evaluate(`document.querySelector('#active-profile').textContent.includes('Second panel profile')`));

  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await ui.click('Profiles');
  await ui.click('Export JSON');
  const exportedPath = join(downloads, 'applypilot-profiles.json');
  const contents = await eventually('profile export', () => readFile(exportedPath, 'utf8'));
  const exported = JSON.parse(contents);
  assert.deepEqual(exported.profiles[0].workExperience.map(({ company }) => company), ['Earlier Company', 'Example Company']);
  assert.equal(exported.profiles[0].education[0].school, 'Example College');
  assert.deepEqual(exported.profiles[0].skills.technical, ['TypeScript']);
  assert.equal(exported.profiles[0].savedAnswers[0].answer, 'Remote');
  assert.equal(exported.profiles[0].eligibility.authorizedToWork, 'no');
  assert.equal(exported.activeProfileId, copyId);
  const { root } = await send('DOM.getDocument', {}, sessionId);
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type="file"]' }, sessionId);
  await send('DOM.setFileInputFiles', { nodeId, files: [exportedPath] }, sessionId);
  await ui.click('Merge profiles');
  await ui.click('Import profiles');
  await ui.visibleText('Profiles imported.');
  await ui.visibleText('Second panel profile (imported)');

  const legacyAI = { provider: 'OLLAMA_LOCAL', model: 'qwen2.5:7b', endpoint: 'http://127.0.0.1:11434',
    timeoutSeconds: 170, textareaMode: 'REQUIRED_ONLY', includeResume: false, language: 'French' };
  const readStoredAI = () => ui.evaluate('chrome.storage.local.get("preferences.ai.v1").then(data => data["preferences.ai.v1"])');
  const profilesBeforeMigration = await ui.evaluate('chrome.storage.local.get("applicantProfiles").then(data => data.applicantProfiles)');
  await ui.evaluate(`chrome.storage.local.set({ 'preferences.ai.v1': ${JSON.stringify(legacyAI)} })`);
  await closeBrowser();
  id = await openBrowser();
  ({ ui } = await openPanel(id));
  const migrated = await eventually('persisted Ollama model migration', async () => {
    const saved = await readStoredAI();
    return saved?.model === 'qwen3.5:9b' && saved;
  });
  assert.deepEqual(migrated, { ...legacyAI, model: 'qwen3.5:9b', ollamaModelMigrated: true });
  assert.deepEqual(await ui.evaluate('chrome.storage.local.get("applicantProfiles").then(data => data.applicantProfiles)'), profilesBeforeMigration);
  await closeBrowser();
  id = await openBrowser();
  ({ ui } = await openPanel(id));
  assert.deepEqual(await readStoredAI(), migrated);
  await eventually('active profile after a full Chrome restart', () => ui.evaluate(`document.querySelector('#active-profile').value === ${JSON.stringify(copyId)}`));
  await ui.click('Profiles');
  await ui.visibleText('Second panel profile (imported)');
  await ui.evaluate(`[...document.querySelectorAll('li')].find(item => item.querySelector('h2')?.textContent === 'Browser Test Engineering (copy)').querySelector('button:last-child').click()`);
  await ui.click('Delete profile');
  await ui.visibleText('Profile deleted.');
  await ui.click('Autofill');
  await eventually('active profile fallback', () => ui.evaluate(`document.querySelector('#active-profile').selectedOptions[0]?.textContent === 'Browser Test Engineering'`));
  assert.deepEqual(runtimeExceptions, []);
  console.log('Chrome profile test passed: editing, records, validation, panel synchronization, export/import, Ollama settings migration, restart persistence, and active fallback.');
} finally {
  await closeBrowser();
  if (dirname(resolve(profileDir)) === testRoot) await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
