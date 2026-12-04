import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { env } from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { URL } from 'node:url';
import { launch } from 'chrome-launcher';
import { build } from 'vite';

const fixturePath = resolve('tests/fixtures/scanner');
const knownOrigin = 'https://jobs.lever.co';
const fixtureOrigin = 'https://career.fixture.invalid';
const runtimeErrors = [];
const fetchErrors = [];

function pipeClient({ incoming, outgoing }) {
  const requests = new Map();
  let commandId = 0;
  let buffer = '';
  let onEvent = () => {};
  function disconnect() {
    for (const request of requests.values()) request.reject(new Error('Chrome closed the debugging pipe.'));
    requests.clear();
  }
  incoming.setEncoding('utf8');
  incoming.on('data', (chunk) => {
    buffer += chunk;
    let offset;
    while ((offset = buffer.indexOf('\0')) >= 0) {
      const reply = JSON.parse(buffer.slice(0, offset));
      buffer = buffer.slice(offset + 1);
      if (!reply.id) {
        if (reply.method === 'Runtime.exceptionThrown') runtimeErrors.push(reply.params.exceptionDetails.exception?.description ?? reply.params.exceptionDetails.text);
        if (reply.method === 'Runtime.consoleAPICalled' && reply.params.type === 'error') {
          runtimeErrors.push(reply.params.args.map((argument) => argument.description ?? argument.value).join(' '));
        }
        onEvent(reply);
        continue;
      }
      const request = requests.get(reply.id);
      if (!request) continue;
      requests.delete(reply.id);
      if (reply.error) request.reject(new Error(reply.error.message));
      else request.resolve(reply.result);
    }
  });
  incoming.once('close', disconnect);
  incoming.once('error', disconnect);
  outgoing.once('error', disconnect);
  return {
    onEvent(listener) { onEvent = listener; },
    async send(method, params, sessionId) {
      const id = ++commandId;
      let timeout;
      try {
        return await new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('Chrome did not answer ' + method)), 12_000);
          requests.set(id, { resolve, reject });
          outgoing.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
        });
      } finally {
        clearTimeout(timeout);
        requests.delete(id);
      }
    },
  };
}

async function eventually(label, check) {
  for (let attempt = 0; attempt < 75; attempt++) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      if (!/execution context|context was destroyed/i.test(error.message)) throw error;
    }
    await delay(80);
  }
  throw new Error('Timed out waiting for ' + label);
}

const fixtures = [
  'standard', 'greenhouse', 'lever', 'ashby', 'workday', 'react', 'custom', 'shadow', 'frames',
  'frame-contact', 'frame-nested', 'conditional', 'unrelated', 'analysis',
];
const assets = new Map(await Promise.all(fixtures.map(async (name) => [
  '/__applypilot/' + name + '.html', { type: 'text/html; charset=utf-8', text: await readFile(join(fixturePath, name + '.html'), 'utf8') },
])));
const react = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: { write: false, lib: { entry: join(fixturePath, 'react-fixture.tsx'), formats: ['iife'], name: 'ScannerFixture' } },
});
const reactBundle = (Array.isArray(react) ? react[0] : react).output.find(({ type }) => type === 'chunk').code;
assets.set('/__applypilot/react-fixture.js', { type: 'text/javascript', text: reactBundle });

const largeFields = Array.from({ length: 300 }, (_, index) => '<label for="answer-' + index + '">Fixture question ' + index +
  '</label><input id="answer-' + index + '" name="answer-' + index + '" required>');
assets.set('/__applypilot/large.html', { type: 'text/html', text: '<!doctype html><title>Scanner stress fixture</title><h1>Job application</h1><form>' +
  '<div><span>Layout</span></div>'.repeat(1500) + largeFields.join('') + '<button>Submit application</button></form>' });

const parent = await realpath(tmpdir());
const root = await mkdtemp(join(parent, 'applypilot-scanner-'));
let chrome;
let cdp;

async function closeChrome() {
  if (!chrome || chrome.process.exitCode !== null) return;
  const exited = once(chrome.process, 'exit');
  void cdp?.send('Browser.close').catch(() => {});
  if (!await Promise.race([exited.then(() => true), delay(5000, false, { ref: false })])) chrome.kill();
  await exited;
}

try {
  const extension = join(root, 'extension');
  const profile = join(root, 'chrome');
  await mkdir(profile);
  await cp(resolve('.output/chrome-mv3'), extension, { recursive: true });
  const manifestPath = join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.deepEqual(manifest.permissions.toSorted(), ['activeTab', 'scripting', 'sidePanel', 'storage']);
  assert.equal(manifest.host_permissions, undefined);
  // A single fixture-only origin lets the automated test exercise generic script injection.
  // Actual development and production builds use activeTab after the user clicks the toolbar action.
  manifest.host_permissions = [fixtureOrigin + '/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const launchChrome = async () => {
    chrome = await launch({ chromePath: env.APPLYPILOT_TEST_CHROME, userDataDir: profile, ignoreDefaultFlags: true,
      chromeFlags: ['--headless=new', '--no-first-run', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging'] });
    cdp = pipeClient(chrome.remoteDebuggingPipes);
  };
  await launchChrome();
  const send = (...args) => cdp.send(...args);
  const { id } = await send('Extensions.loadUnpacked', { path: extension });
  const attach = async () => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Runtime.enable', {}, sessionId);
    return sessionId;
  };
  const host = await attach();
  const panel = await attach();
  const other = await attach();
  const patterns = [{ urlPattern: knownOrigin + '/*' }, { urlPattern: fixtureOrigin + '/*' }];
  await send('Fetch.enable', { patterns }, host);
  await send('Fetch.enable', { patterns }, other);
  cdp.onEvent(({ method, params, sessionId }) => {
    if (method !== 'Fetch.requestPaused' || (sessionId !== host && sessionId !== other)) return;
    const asset = assets.get(new URL(params.request.url).pathname);
    void send('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: asset ? 200 : 404,
      responseHeaders: [{ name: 'content-type', value: asset?.type ?? 'text/plain' }],
      body: Buffer.from(asset?.text ?? '').toString('base64') }, sessionId).catch((error) => fetchErrors.push(error.message));
  });
  const evaluate = async (session, expression, { userGesture = false } = {}) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture }, session);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const page = (expression) => evaluate(host, expression);
  const ui = (expression, options) => evaluate(panel, expression, options);
  const text = (value) => eventually(value, () => ui('document.body.innerText.includes(' + JSON.stringify(value) + ')'));
  const click = (label, options) => eventually('button ' + label, () => ui('(() => { const button = [...document.querySelectorAll("button")].find(' +
    'button => button.textContent.trim() === ' + JSON.stringify(label) + ' && !button.disabled); if (!button) return false; button.click(); return true; })()', options));
  const fixture = async (name, origin = fixtureOrigin, target = host) => {
    await send('Page.bringToFront', {}, target);
    const result = await send('Page.navigate', { url: origin + '/__applypilot/' + name + '.html' }, target);
    assert.equal(result.errorText, undefined);
    await eventually('fixture ' + name, () => evaluate(target, 'document.readyState === "complete" && location.pathname.endsWith(' + JSON.stringify(name + '.html') + ')'));
  };
  const command = async (action, extra = {}) => ui('(async () => { const {id: windowId} = await chrome.windows.getCurrent(); ' +
    'const [{id: tabId}] = await chrome.tabs.query({active:true,windowId}); return chrome.runtime.sendMessage({' +
    'type:"applypilot/scanner-request", tabId, windowId, requestId:crypto.randomUUID(), action:' + JSON.stringify(action) +
    ', ...' + JSON.stringify(extra) + '}); })()');
  const scan = async () => {
    const response = await command('scan');
    assert.equal(response.issue, null, JSON.stringify(response));
    return response.state.latest;
  };

  await send('Page.navigate', { url: 'chrome-extension://' + id + '/sidepanel.html' }, panel);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 720, deviceScaleFactor: 1, mobile: false }, panel);
  await fixture('standard', knownOrigin);
  await text('Application detection');
  assert.equal(await ui('document.documentElement.scrollWidth <= innerWidth'), true);
  await text('Active profile');
  const worker = await eventually('extension service worker', async () => (await send('Target.getTargets')).targetInfos.find(
    (target) => target.type === 'service_worker' && target.url === 'chrome-extension://' + id + '/background.js',
  ));
  const { sessionId: workerSession } = await send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
  await send('Runtime.enable', {}, workerSession);
  const snapshot = () => page('[...document.querySelectorAll("input,select,textarea,[contenteditable]")].map(e=>[e.value,e.checked,e.selectedIndex,e.isContentEditable?e.textContent:null])');
  const values = await snapshot();
  await click('Scan Page');
  await text('Application detected');
  await text('Fixture Engineer');
  await text('Contact email');
  const standard = (await command('latest')).state.latest;
  assert.ok(standard.counts.total >= 17);
  const field = (label) => standard.fields.find((item) => item.label === label);
  assert.equal(field('First name').type, 'text');
  assert.equal(field('Contact email').type, 'email');
  assert.equal(field('Phone').type, 'tel');
  assert.equal(field('Cover letter').type, 'textarea');
  assert.equal(field('Department').type, 'select');
  assert.deepEqual(field('Department').options.map(({ label }) => label), ['Engineering', 'Operations']);
  assert.equal(field('Languages').type, 'multiselect');
  assert.deepEqual(field('Languages').options.filter(({ selected }) => selected).map(({ label }) => label), ['English']);
  assert.equal(standard.fields.filter(({ type }) => type === 'radio').length, 1);
  assert.deepEqual(field('Work authorization').options.map(({ label }) => label), ['Yes', 'No']);
  assert.equal(field('Work authorization').options.find(({ label }) => label === 'Yes').selected, true);
  assert.equal(standard.fields.filter(({ type }) => type === 'checkbox').length, 1);
  assert.deepEqual(field('Preferred locations').options.map(({ label }) => label), ['North', 'South']);
  assert.equal(field('Upload résumé').type, 'file');
  assert.equal(standard.counts.files, 1);
  assert.equal(field('First name').required, true);
  assert.equal(field('Phone').required, false);
  assert.ok(standard.sections.some(({ label }) => label === 'Contact Information'));
  assert.ok(standard.sections.some(({ label }) => label === 'Documents'));
  assert.equal(standard.fields.find(({ label }) => label === 'Hidden question').visibility, 'hidden');
  assert.equal(standard.fields.find(({ label }) => label === 'Offscreen question').visibility, 'offscreen');
  assert.equal(standard.fields.find(({ label }) => label === 'Inactive question').visibility, 'inactive');
  assert.doesNotMatch(JSON.stringify(standard), /PRIVATE_/);
  const original = standard.fields.find(({ label }) => label === 'First name');
  assert.deepEqual(
    { tagName: original.tagName, visible: original.visible, section: original.section, labelSource: original.labelSource, confidence: original.confidence },
    { tagName: 'input', visible: true, section: 'Contact Information', labelSource: 'explicit-label', confidence: 1 },
  );
  const inspected = await ui('JSON.parse([...document.querySelectorAll("li")].find(item => item.querySelector("p")?.textContent === "First name").querySelector("pre").textContent)');
  assert.equal(inspected.tagName, 'input');
  assert.equal(inspected.label, 'First name');
  assert.equal(inspected.locators[0].selector, '#first');
  await ui('[...document.querySelectorAll("li")].find(item => item.querySelector("p")?.textContent === "First name").querySelector("button").click()');
  await eventually('visible highlight', () => page('Boolean(document.querySelector("[data-applypilot-ui]"))'));
  await click('Remove highlight');
  await eventually('highlight removal', () => page('!document.querySelector("[data-applypilot-ui]")'));
  assert.deepEqual(await snapshot(), values);
  assert.equal(await page('document.activeElement === document.body'), true);
  const useNativeClipboard = env.APPLYPILOT_TEST_REAL_CLIPBOARD === '1';
  if (useNativeClipboard) await send('Emulation.setFocusEmulationEnabled', { enabled: true }, panel);
  await ui('(() => { const write = navigator.clipboard.writeText.bind(navigator.clipboard); ' +
    'Object.defineProperty(navigator.clipboard, "writeText", {value: async (text) => { ' +
    (useNativeClipboard ? 'await write(text); ' : '') + 'window.testClipboard = text; }}); })()');
  await click('Copy Scan JSON', { userGesture: useNativeClipboard });
  await text('Sanitized scan JSON copied.');
  const exported = await ui('window.testClipboard');
  if (useNativeClipboard) await send('Emulation.setFocusEmulationEnabled', { enabled: false }, panel);
  assert.doesNotMatch(exported, /PRIVATE_|First name|fixture\.invalid|lever\.co/);
  assert.equal(JSON.parse(exported).counts.total, standard.counts.total);
  await page('document.querySelector("#first").replaceWith(document.querySelector("#first").cloneNode())');
  assert.equal((await command('highlight', { fieldId: original.id, scanId: standard.id, scroll: false })).issue, 'stale');
  await click('Rescan');
  await eventually('rescan with a fresh element identifier', async () => {
    const current = (await command('latest')).state?.latest;
    return current?.id !== standard.id && current?.fields.find(({ label }) => label === 'First name')?.id !== original.id;
  });
  await click('Clear Results');
  await text('Page not scanned');
  assert.equal((await command('latest')).state.latest, null);

  await fixture('conditional');
  await click('Scan Page');
  await text('Total fields');
  await page('document.querySelector("#conditions").click()');
  assert.ok(!(await command('latest')).state.latest.fields.some(({ label }) => label === 'Conditional question'));
  await click('Rescan');
  await text('Conditional question');

  for (const name of ['greenhouse', 'lever', 'ashby', 'workday']) {
    await fixture(name);
    const result = await scan();
    assert.equal(result.platform.id, name);
    assert.equal(result.application.status, 'detected');
    if (name === 'workday') assert.equal(result.sections.filter(({ label }) => label === 'Work Experience').length, 2);
  }
  await fixture('custom');
  const custom = await scan();
  assert.equal(custom.fields.find(({ label }) => label === 'Preferred office').optionsStatus, 'unresolved');
  assert.equal(custom.fields.find(({ label }) => label === 'Preferred team').type, 'multiselect');
  assert.equal(custom.fields.filter(({ type }) => type === 'file').length, 1);
  assert.equal(custom.fields.find(({ label }) => label === 'Interview date').type, 'date');
  assert.equal(await page('document.querySelector("[aria-label=\'Preferred office\']").getAttribute("aria-expanded")'), 'false');

  await fixture('shadow');
  const shadow = await scan();
  assert.equal(shadow.fields.find(({ label }) => label === 'Deep shadow input').locators[0].shadowPath.length, 2);
  assert.ok(!shadow.fields.some(({ label }) => label === 'Closed shadow input'));
  await fixture('frames');
  const frames = await scan();
  assert.equal(frames.frames.filter(({ access }) => access === 'accessible').length, 3);
  assert.equal(frames.frames.filter(({ access }) => access === 'inaccessible').length, 1);
  const framed = frames.fields.find(({ label }) => label === 'Nested email');
  assert.notEqual(framed.frameId, 'main');
  assert.equal((await command('highlight', { fieldId: framed.id, scanId: frames.id, scroll: true })).issue, null);
  assert.ok(await page('Boolean(document.querySelector("iframe").contentDocument.querySelector("iframe").contentDocument.querySelector("[data-applypilot-ui]"))'));
  await command('remove-highlight');

  for (const [name, button, label] of [
    ['conditional', '#conditions', 'Conditional question'], ['react', 'button[type="button"]', 'React supplemental question'],
  ]) {
    await fixture(name);
    await eventually(name + ' fixture control', async () => {
      if (runtimeErrors.length || fetchErrors.length) throw new Error([...runtimeErrors, ...fetchErrors].join('\n'));
      return page('Boolean(document.querySelector(' + JSON.stringify(button) + '))');
    });
    await scan();
    await ui('[...document.querySelectorAll("label")].find(label => label.textContent.includes("Scan automatically")).control.click()');
    await eventually('automatic scan enabled', async () => (await command('latest')).state?.auto);
    await page('document.querySelector(' + JSON.stringify(button) + ').click()');
    await text(label);
    await page('document.querySelector(' + JSON.stringify(button) + ').click()');
    await eventually('automatic removal', async () => {
      const result = (await command('latest')).state?.latest;
      return result && !result.fields.some((field) => field.label === label);
    });
    await command('automatic', { enabled: false });
    await page('history.pushState({}, "", "?new-application=1")');
    await eventually('old results cleared after SPA navigation', async () => (await command('latest')).state?.latest === null);
  }

  await fixture('standard');
  await click('Scan Page');
  await text('Fixture Engineer');
  await fixture('unrelated', fixtureOrigin, other);
  const unrelated = await scan();
  assert.equal(unrelated.application.status, 'none');
  assert.equal(unrelated.counts.total, 0);
  await text('No application detected');
  assert.equal(await ui('document.body.innerText.includes("Fixture Engineer")'), false);
  await send('Page.bringToFront', {}, host);
  await text('Fixture Engineer');
  assert.equal(await ui('document.body.innerText.includes("No application detected")'), false);
  await fixture('analysis');
  const analysisValues = await snapshot();
  const profileIds = await ui(`(async () => {
    const now = new Date().toISOString();
    const profiles = ['Alpha', 'Beta'].map((name) => ({
      id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
      personal: { legalFirstName: 'Fixture ' + name, legalLastName: 'Candidate', preferredName: 'Preferred ' + name,
        email: 'candidate@example.test', countryCallingCode: '+44', phone: '7123 456789', country: 'United States' },
      professional: { currentJobTitle: 'Fixture engineer' },
      jobPreferences: { availableStartDate: '2027-02-03', salaryMinimum: 85000 },
      eligibility: { employmentCountry: 'United States', authorizedToWork: 'yes' },
      workExperience: ['Fixture employer', 'Previous fixture employer'].map(company => ({ id: crypto.randomUUID(), company })),
      education: [{ id: crypto.randomUUID(), school: 'Fixture University' }],
    }));
    await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, profiles, activeProfileId: profiles[0].id } });
    return profiles.map(({ id }) => id);
  })()`);
  await eventually('active profile', () => ui('document.querySelector("#active-profile").value === ' + JSON.stringify(profileIds[0])));
  const card = (label, action) => ui(`(() => {
    const card = [...document.querySelectorAll('article')].find(item => item.querySelector('h3')?.textContent === ${JSON.stringify(label)});
    if (!card) return false;
    return (${action})(card);
  })()`);
  const proposal = (label, value) => eventually(label + ' proposal', () => card(label,
    '(card) => card.querySelector("dd")?.textContent === ' + JSON.stringify(value)));
  const bindRecord = (label, index) => eventually(label + ' record binding', () => card(label, `(card) => {
    const select = card.querySelectorAll('select')[1];
    if (!select?.options[${index}]) return false;
    select.value = select.options[${index}].value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }`));
  await click('Scan Page');
  await click('Analyze Application');
  await proposal('First name', 'Fixture Alpha');
  for (const [label, answer] of [
    ['Last name', 'Candidate'],
    ['Contact email', 'candidate@example.test'],
    ['Phone', '7123 456789'],
    ['Current job title', 'Fixture engineer'],
    ['Available start date', '03/02/2027'],
    ['Minimum expected salary', '85000'],
  ]) await proposal(label, answer);
  assert.equal(await card('First name', String.raw`(card) => {
    const details = card.querySelector('details');
    details.open = true;
    return /\d+% confidence/.test(card.innerText) && details.innerText.includes('Exact normalized label or alias.');
  }`), true);
  assert.equal(await card('Notice period', '(card) => card.textContent.includes("Missing profile data") && !card.querySelector("dd")'), true);
  assert.equal(await card('What motivates you outside of work?', '(card) => card.textContent.includes("Unknown field") && !card.querySelector("dd")'), true);
  assert.equal(await card('First name', `(card) => {
    const textarea = card.querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(textarea, 'Manual proposal');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }`), true);
  await proposal('First name', 'Manual proposal');
  assert.equal(await card('First name', '(card) => card.textContent.includes("Needs review")'), true);
  await click('Reset override');
  await proposal('First name', 'Fixture Alpha');
  await proposal('Country', 'United States');
  assert.equal(await card('Country', '(card) => card.textContent.includes("Web form option: USA")'), true);
  await eventually('existing email preserved', () => card('Email', '(card) => card.textContent.includes("Already populated")'));
  await bindRecord('Company name', 1);
  await bindRecord('Employer name', 2);
  await bindRecord('School', 1);
  await proposal('Company name', 'Fixture employer');
  await proposal('Employer name', 'Previous fixture employer');
  await proposal('School', 'Fixture University');
  const eligibility = 'Are you legally authorized to work in the United States?';
  await proposal(eligibility, 'Yes');
  assert.equal(await card(eligibility, '(card) => card.textContent.includes("Needs review")'), true);
  assert.equal(await card(eligibility, `(card) => {
    [...card.querySelectorAll('button')].find(button => button.textContent === 'Confirm proposal').click();
    return true;
  }`), true);
  await eventually('confirmed eligibility', () => card(eligibility, '(card) => card.textContent.includes("Approved")'));
  const displayName = 'Public display name';
  assert.equal(await card(displayName, `(card) => {
    const select = card.querySelector('select');
    select.value = 'PREFERRED_NAME';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }`), true);
  await proposal(displayName, 'Preferred Alpha');
  await click('Save mapping for this site');
  await text('Mapping saved for this site.');
  await send('Page.reload', {}, panel);
  await text('Answer review');
  await click('Analyze Application');
  await proposal(displayName, 'Preferred Alpha');
  assert.equal(await card(displayName, '(card) => card.textContent.includes("Previously confirmed on this site")'), true);
  await ui(`(() => {
    const select = document.querySelector('#active-profile');
    select.value = ${JSON.stringify(profileIds[1])};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await eventually('previous profile proposals invalidated', () => ui('!document.body.textContent.includes("Fixture Alpha")'));
  await click('Analyze Application');
  await proposal('First name', 'Fixture Beta');
  await proposal(displayName, 'Preferred Beta');
  await click('Rescan');
  await eventually('previous scan proposals invalidated', () => ui('!document.body.textContent.includes("Fixture Beta")'));
  await click('Analyze Application');
  await proposal('First name', 'Fixture Beta');
  assert.deepEqual(await snapshot(), analysisValues);

  await fixture('standard');
  const normalTimes = [];
  for (let sample = 0; sample < 7; sample++) normalTimes.push((await scan()).durationMs);
  await fixture('large');
  const largeTimes = [];
  for (let sample = 0; sample < 7; sample++) {
    const result = await scan();
    assert.equal(result.counts.total, 300);
    largeTimes.push(result.durationMs);
  }
  const stats = (times) => ({ min: Math.min(...times), median: times.toSorted((a, b) => a - b)[3], max: Math.max(...times) });
  await closeChrome();
  await launchChrome();
  const reopened = await send('Extensions.loadUnpacked', { path: extension });
  assert.equal(reopened.id, id);
  const reopenedPanel = await attach();
  await send('Page.navigate', { url: 'chrome-extension://' + id + '/sidepanel.html' }, reopenedPanel);
  await eventually('Classification settings after restarting Chrome', () => evaluate(reopenedPanel, `(() => {
    const settings = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Settings');
    if (!settings) return false;
    settings.click();
    return true;
  })()`));
  await eventually('saved mapping after restarting Chrome', () => evaluate(reopenedPanel,
    'document.body.innerText.includes("public display name") && document.body.innerText.includes("Preferred name")'));
  assert.deepEqual(runtimeErrors, []);
  assert.deepEqual(fetchErrors, []);
  console.log('Chrome scanner and answer review tests passed. Scan timings in ms (7 samples each):', { standard: stats(normalTimes), large: stats(largeTimes) });
} finally {
  await closeChrome();
  if (dirname(resolve(root)) === parent) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
