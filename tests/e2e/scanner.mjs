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
import { sampleDocx, samplePdf } from '../fixtures/document-bytes.mjs';
import { startCodexBridge } from '../../scripts/codex-bridge.mjs';

const fixturePath = resolve('tests/fixtures/scanner');
const knownOrigin = 'https://jobs.lever.co';
const regionalLeverOrigin = 'https://jobs.eu.lever.co';
const leverPosting = '/fixture/01234567-89ab-cdef-0123-456789abcdef';
const greenhouseOrigin = 'https://job-boards.greenhouse.io';
const legacyGreenhouseOrigin = 'https://boards.greenhouse.io';
const regionalGreenhouseOrigin = 'https://job-boards.eu.greenhouse.io';
const fixtureOrigin = 'https://career.fixture.invalid';
const insecureFixtureOrigin = 'http://career.fixture.invalid';
const ashbyOrigin = 'https://jobs.ashbyhq.com';
const nativePanel = env.APPLYPILOT_TEST_NATIVE_PANEL === '1';
const devBuild = env.APPLYPILOT_TEST_DEV_BUILD === '1';
const aiAnswerTest = env.APPLYPILOT_TEST_AI_ANSWERS === '1';
const liveCodex = env.APPLYPILOT_TEST_LIVE_CODEX === '1';
const codexBatch = env.APPLYPILOT_TEST_LIVE_CODEX === 'batch';
const localCodex = env.APPLYPILOT_TEST_LIVE_CODEX === 'local' || codexBatch;
const documentTest = env.APPLYPILOT_TEST_DOCUMENTS === '1';
const trackingTest = env.APPLYPILOT_TEST_TRACKING === '1';
const dropdownTest = env.APPLYPILOT_TEST_DROPDOWNS === '1';
const previousBuild = env.APPLYPILOT_TEST_PREVIOUS_BUILD;
const benchmark = env.APPLYPILOT_TEST_BENCHMARK === '1';
const benchmarkBuild = benchmark ? env.APPLYPILOT_TEST_BENCHMARK_BUILD : undefined;
const transportTest = env.APPLYPILOT_TEST_TRANSPORT;
const runtimeErrors = [];
const fetchErrors = [];
const transportTrace = [];
const autofillTrace = [];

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
        if (reply.method === 'Runtime.consoleAPICalled' && reply.params.args[0]?.value === '[ApplyPilot execution]') {
          transportTrace.push(Object.fromEntries(reply.params.args[1]?.preview?.properties?.map(({ name, value }) => [name, value]) ?? []));
        }
        if (reply.method === 'Runtime.consoleAPICalled' && reply.params.args[0]?.value === '[ApplyPilot autofill]') {
          autofillTrace.push(reply.params.args[1]?.preview?.properties?.find(({ name }) => name === 'event')?.value);
        }
        onEvent(reply);
        continue;
      }
      const request = requests.get(reply.id);
      if (!request) continue;
      requests.delete(reply.id);
      if (reply.error) request.reject(new Error(request.method + ': ' + reply.error.message));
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
          requests.set(id, { resolve, reject, method });
          outgoing.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
        });
      } finally {
        clearTimeout(timeout);
        requests.delete(id);
      }
    },
  };
}

async function eventually(label, check, attempts = 75) {
  for (let attempt = 0; attempt < attempts; attempt++) {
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
  'frame-contact', 'frame-nested', 'conditional', 'unrelated', 'analysis', 'execution', 'execution-frame',
  'greenhouse-modern', 'greenhouse-embed', 'greenhouse-react', 'native-three',
  'lever-application', 'lever-embed', 'lever-react', 'lever-structured', 'textarea', 'greenhouse-scan-contract', 'ashby-fields', 'documents', 'saved-answers', 'tracking',
  'dropdowns', 'alchemi-questions', 'codex-background',
];
const assets = new Map(await Promise.all(fixtures.map(async (name) => [
  '/__applypilot/' + name + '.html', { type: 'text/html; charset=utf-8', text: await readFile(join(fixturePath, name + '.html'), 'utf8') },
])));
assets.set('/fixture/jobs/601', assets.get('/__applypilot/greenhouse-modern.html'));
assets.set('/fixture/jobs/602', assets.get('/__applypilot/greenhouse-modern.html'));
assets.set('/fixture/jobs/603', assets.get('/__applypilot/native-three.html'));
assets.set(leverPosting + '/apply', assets.get('/__applypilot/lever-application.html'));
assets.set(leverPosting, { type: 'text/html; charset=utf-8', text: '<!doctype html><main><h1>Fixture Lever Engineer</h1></main>' });
const react = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: { write: false, lib: { entry: join(fixturePath, 'react-fixture.tsx'), formats: ['iife'], name: 'ScannerFixture' } },
});
const reactBundle = (Array.isArray(react) ? react[0] : react).output.find(({ type }) => type === 'chunk').code;
assets.set('/__applypilot/react-fixture.js', { type: 'text/javascript', text: reactBundle });
if (dropdownTest) {
  const dropdownBundle = await build({ configFile: false, publicDir: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { write: false, lib: { entry: join(fixturePath, 'react-dropdown.tsx'), formats: ['iife'], name: 'DropdownFixture' } },
  });
  const code = (Array.isArray(dropdownBundle) ? dropdownBundle[0] : dropdownBundle).output.find(({ type }) => type === 'chunk').code;
  assets.set('/__applypilot/react-dropdown.js', { type: 'text/javascript', text: code });
}

const largeFields = Array.from({ length: 300 }, (_, index) => '<label for="answer-' + index + '">Fixture question ' + index +
  '</label><input id="answer-' + index + '" name="answer-' + index + '" required>');
assets.set('/__applypilot/large.html', { type: 'text/html', text: '<!doctype html><title>Scanner stress fixture</title><h1>Job application</h1><form>' +
  '<div><span>Layout</span></div>'.repeat(1500) + largeFields.join('') + '<button>Submit application</button></form>' });
for (const count of [10, 25, 50, 100]) {
  const fields = Array.from({ length: count }, (_, index) => '<label for="bench-' + index + '">' +
    (index % 2 === 0 ? 'First name' : 'Last name') + '</label><input id="bench-' + index + '" required>');
  assets.set('/__applypilot/bench-' + count + '.html', { type: 'text/html',
    text: '<!doctype html><meta charset="utf-8"><h1>Job application</h1><form>' + fields.join('') + '<button>Submit application</button></form>' });
}
assets.set('/__applypilot/recovery.html', { type: 'text/html', text: `<!doctype html><meta charset="utf-8">
<h1>Job application</h1><form>
  <label>First name <input id="stable" required></label>
  <label>Last name <input id="replacement" name="replacement"></label>
  <label>Email <input id="reject" type="email"></label>
  <label>Phone <input id="ambiguous" name="ambiguous" type="tel"></label>
  <label>Years of experience <input id="validation" type="number"></label>
  <button>Submit application</button>
</form>
<script>
window.rejectCount = 0;
window.rejectFill = true;
document.querySelector('#stable').addEventListener('change', () => {
  const target = document.querySelector('#replacement');
  target.replaceWith(target.cloneNode());
  const ambiguous = document.querySelector('#ambiguous');
  ambiguous.replaceWith(ambiguous.cloneNode(), ambiguous.cloneNode());
  document.querySelector('#validation').max = '1';
});
document.querySelector('#reject').addEventListener('input', event => {
  window.rejectCount++;
  if (window.rejectFill) event.target.value = '';
});
</script>` });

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

async function run() {
  const extension = join(root, 'extension');
  const profile = join(root, 'chrome');
  await mkdir(profile);
  await cp(resolve(previousBuild ?? benchmarkBuild ?? (devBuild ? '.output/chrome-mv3-dev' : '.output/chrome-mv3')), extension, { recursive: true });
  const manifestPath = join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!devBuild) {
    assert.deepEqual(manifest.permissions.toSorted(), ['activeTab', 'alarms', 'notifications', 'scripting', 'sidePanel', 'storage']);
    assert.equal(manifest.host_permissions, undefined);
  }
  // A single fixture-only origin lets the automated test exercise generic script injection.
  // Actual development and production builds use activeTab after the user clicks the toolbar action.
  manifest.host_permissions = [...(manifest.host_permissions ?? []), fixtureOrigin + '/*'];
  if (liveCodex || localCodex) manifest.host_permissions.push('http://127.0.0.1/*');
  if (aiAnswerTest) manifest.host_permissions.push('https://api.openai.com/*');
  if (trackingTest) manifest.host_permissions.push(insecureFixtureOrigin + '/*');
  await writeFile(manifestPath, JSON.stringify(manifest));
  const launchChrome = async () => {
    chrome = await launch({ chromePath: env.APPLYPILOT_TEST_CHROME, userDataDir: profile, ignoreDefaultFlags: true,
      chromeFlags: [...nativePanel ? [] : ['--headless=new'], '--no-first-run', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging'] });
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
  const patterns = [knownOrigin, regionalLeverOrigin, fixtureOrigin, ...(trackingTest ? [insecureFixtureOrigin] : []),
    greenhouseOrigin, legacyGreenhouseOrigin, regionalGreenhouseOrigin, ashbyOrigin]
    .map((origin) => ({ urlPattern: origin + '/*' }));
  await send('Fetch.enable', { patterns }, host);
  await send('Fetch.enable', { patterns }, other);
  cdp.onEvent(({ method, params, sessionId }) => {
    if (method !== 'Fetch.requestPaused' || (sessionId !== host && sessionId !== other)) return;
    const path = new URL(params.request.url).pathname;
    const asset = assets.get((trackingTest || previousBuild) && /^\/tracking\/jobs\/\d+$/.test(path) ? '/__applypilot/tracking.html' : path);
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
  const text = (value) => eventually(value, () => ui(`(() => {
    const value = ${JSON.stringify(value)};
    if (document.body.innerText.includes(value)) return true;
    const detail = [...document.querySelectorAll('details[aria-label="Needs attention"],details[aria-label="Application tracking controls"]')]
      .find(node => !node.open && node.textContent.includes(value));
    if (detail) detail.open = true;
    return document.body.innerText.includes(value);
  })()`));
  const analyzed = async () => {
    try {
      await eventually('automatic analysis', () => ui('Boolean(document.querySelector(\'[aria-label="Autofill summary"]\'))'));
    } catch (error) {
      const status = await ui(`[...document.querySelectorAll('[role="status"],[role="alert"]')].map(node => node.innerText)`);
      throw new Error(error.message + ' on ' + await page('location.pathname') + ': ' + JSON.stringify(status), { cause: error });
    }
  };
  const openAdvanced = () => ui(`(() => {
    const details = document.querySelector('details[aria-label="Advanced diagnostics"]');
    if (details) details.open = true;
    return Boolean(details);
  })()`);
  const click = async (label, options) => {
    if (['Copy Scan JSON', 'Remove highlight', 'Clear Results', 'Copy diagnostics', 'Copy execution report'].includes(label)) await openAdvanced();
    return eventually('button ' + label, () => ui(`(() => {
      const labels = ${JSON.stringify(label === 'Scan Page' ? ['Scan Page', 'Rescan'] : [label])};
      const button = [...document.querySelectorAll('button')].find(button =>
        !button.matches(':disabled') && labels.some(label => button.textContent.trim() === label || button.getAttribute('aria-label') === label));
      if (!button) return false;
      button.click();
      return true;
    })()`, options));
  };
  const readPrompt = () => ui(`(() => {
    const section = document.querySelector('[aria-labelledby="ai-answers-heading"]');
    const button = [...(section?.querySelectorAll('button') ?? [])].find(item => item.textContent === 'Preview Prompt');
    if (button?.getAttribute('aria-expanded') === 'false') button.click();
    return section?.querySelector('textarea[readonly]')?.value;
  })()`);
  const fixture = async (name, origin = fixtureOrigin, target = host) => {
    await send('Page.bringToFront', {}, target);
    const url = origin + '/__applypilot/' + name + '.html';
    const result = await send('Page.navigate', { url }, target);
    assert.equal(result.errorText, undefined);
    await eventually('fixture ' + name, () => evaluate(target, 'document.readyState === "complete" && location.href === ' + JSON.stringify(url)));
    if (target === host) await eventually('active Chrome tab for ' + name, () => ui(`(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab?.status === 'complete' && (tab.url === undefined || tab.url === ${JSON.stringify(url)});
    })()`));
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
  await ui(`chrome.storage.local.set({ 'preferences.ai.v1': { provider: 'CHATGPT_ASSISTED' } })`);
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 720, deviceScaleFactor: 1, mobile: false }, panel);
  await fixture('standard', knownOrigin);
  await text('Application detected');
  assert.equal(await ui('document.documentElement.scrollWidth <= innerWidth'), true);
  await text('Active profile');
  if (liveCodex || localCodex || env.APPLYPILOT_TEST_LIVE_DISCERN === '1') {
    const replyFile = env.APPLYPILOT_TEST_DISCERN_REPLY;
    await ui(`(async () => {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id, profiles: [
        { id, name: 'Discern verification', createdAt: now, updatedAt: now },
      ] } });
    })()`);
    if (localCodex) await fixture('codex-background');
    else {
      await send('Fetch.disable', {}, host);
      const navigation = await send('Page.navigate', {
        url: ashbyOrigin + '/Discern/86a45dff-638b-4261-a288-9f073ef47e1f/application',
      }, host);
      assert.equal(navigation.errorText, undefined);
    }
    const question = 'What is a registered agent and why is it important?';
    const textarea = `Array.from(document.querySelectorAll('label')).find(label => label.textContent.includes(${JSON.stringify(question)}))?.control`;
    await eventually('Discern live application', async () => page(`Boolean((${textarea})?.matches('textarea')) || (() => {
      const apply = [...document.querySelectorAll('a,button,[role="tab"]')].find(item =>
        /^(?:application|apply(?: now| for this job)?)$/i.test(item.textContent.trim()));
      if (apply && !location.pathname.endsWith('/application')) apply.click();
      return false;
    })()`), 200);
    await send('Page.stopLoading', {}, host);
    await send('Page.bringToFront', {}, host);
    if (codexBatch) await page(`document.querySelector('form').insertAdjacentHTML('beforeend',
      '<label>What is a database transaction?<textarea id="transaction" maxlength="120" required></textarea></label>' +
      '<label>What is a database index?<textarea id="index" required></textarea></label>' +
      '<label>How many years of professional COBOL experience do you have? Give your job titles and years.<textarea id="experience" required></textarea></label>')`);
    await click('Scan Page');
    const scanned = await eventually('Discern scan', async () => {
      const scan = (await command('latest')).state?.latest;
      return scan?.fields.find((field) => field.type === 'textarea' && (field.question ?? field.label) === question);
    });
    assert.equal(scanned.required, true);
    assert.equal(scanned.constraints.maxsentences, '2');
    assert.equal(await page(`(${textarea})?.value`), '');
    if (liveCodex || localCodex) {
      const { server, token } = startCodexBridge({ extensionId: id });
      try {
        await once(server, 'listening');
        await ui(`(async () => {
          await chrome.storage.session.set({ 'credentials.codex.bridge': ${JSON.stringify(token)} });
          await chrome.storage.local.set({ 'preferences.ai.v1': { provider: 'CODEX_LOCAL', autoFillDrafts: true,
            includeSummary: false, includeWork: false, includeSkills: false, includeEducation: false, includeResume: false,
            includeJobDescription: false, includeSavedAnswers: false } });
        })()`);
        await text('Codex Local');
        await text('Connected');
        assert.equal(await ui(`(() => {
          const section = document.querySelector('[aria-labelledby="ai-answers-heading"]');
          return [...section.querySelectorAll('button,textarea,summary')].some(node => /Copy Prompt|Import AI|Preview Prompt|Select questions|Generate AI Answers/.test(node.textContent));
        })()`), false);
        await click('Autofill application');
        const job = () => ui(`(async () => Object.values(await chrome.storage.session.get(null))
          .find(value => value?.request?.preferences?.provider === 'CODEX_LOCAL'))()`);
        const started = await eventually('Codex accepted the real Discern request', async () => {
          const value = await job();
          if (value?.status === 'failed') throw new Error(value.error);
          return value?.bridgeAccepted && value;
        }, 400);
        assert.ok(started.request.questions.some(({ id }) => id === scanned.id));
        assert.equal(started.request.questions.length, codexBatch ? 4 : 1);
        if (codexBatch) await page(`(() => {
          const input = document.getElementById('index');
          input.value = 'My existing answer';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        console.log(`Codex bridge accepted ${started.request.questions.length} required question(s). Closing the panel during generation.`);
        await send('Page.navigate', { url: 'about:blank' }, panel);
        await send('Page.navigate', { url: 'chrome-extension://' + id + '/manifest.json' }, other);
        if (localCodex && env.APPLYPILOT_TEST_CODEX_RECOVERY === '1') {
          const findWorker = async () => (await send('Target.getTargets')).targetInfos.find(({ type, url }) =>
            type === 'service_worker' && url === 'chrome-extension://' + id + '/background.js');
          const worker = await eventually('original Codex service worker', findWorker);
          await send('ServiceWorker.enable', {}, other);
          await send('ServiceWorker.stopAllWorkers', {}, other);
          await eventually('Codex service worker actually stopped', async () => (await findWorker())?.targetId !== worker.targetId);
          console.log('Chrome stopped the original Codex worker; allowing the persisted alarm to recover the job.');
        }
        const answer = await eventually('real Codex-filled textarea with panel closed', async () => {
          const status = await evaluate(other, `(async () => Object.values(await chrome.storage.session.get(null))
            .find(value => value?.request?.preferences?.provider === 'CODEX_LOCAL'))()`);
          if (['failed', 'review-required', 'needs-information', 'cancelled'].includes(status?.status)) {
            throw new Error('Codex job ' + status.status + ': ' + JSON.stringify({ error: status.error, issues: status.issues,
              answers: status.answers, execution: { issue: status.execution?.issue, results: status.execution?.results } }));
          }
          return page(`(${textarea})?.value`);
        }, 1500);
        await send('Page.bringToFront', {}, host);
        await send('Page.navigate', { url: 'chrome-extension://' + id + '/sidepanel.html' }, panel);
        const completed = await eventually('verified Codex job', async () => {
          const value = await job();
          if (value?.status === 'failed') throw new Error(value.error);
          return value?.status === 'completed' && value;
        });
        assert.equal(completed.answers.find(({ questionId }) => questionId === scanned.id)?.answer, answer);
        assert.ok([...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(answer)].length <= 2);
        const expectedIds = [scanned.id];
        if (codexBatch) {
          const transaction = started.request.questions.find(({ originalQuestion }) => originalQuestion === 'What is a database transaction?');
          const experience = started.request.questions.find(({ originalQuestion }) => originalQuestion.includes('COBOL experience'));
          expectedIds.push(transaction.id);
          const transactionAnswer = completed.answers.find(({ questionId }) => questionId === transaction.id)?.answer;
          assert.ok(transactionAnswer?.length > 0 && transactionAnswer.length <= 120);
          assert.equal(await page('document.getElementById("transaction").value'), transactionAnswer);
          assert.equal(completed.answers.find(({ questionId }) => questionId === experience.id)?.status, 'needs_information');
          assert.equal(await page('document.getElementById("experience").value'), '');
          assert.equal(await page('document.getElementById("index").value'), 'My existing answer');
          assert.ok(completed.issues.some(({ code }) => code === 'stale-scope'));
        }
        assert.deepEqual(completed.execution.results.map(({ fieldId }) => fieldId).sort(), expectedIds.sort());
        assert.ok(completed.execution.results.every(({ status, verification }) => status === 'FILLED' && verification === 'verified'));
        await click('Undo Autofill');
        await eventually('Codex textarea undo', async () => await page(`(${textarea})?.value`) === '').catch(async (error) => {
          const active = await job();
          const alerts = await ui(`[...document.querySelectorAll('[role="status"],[role="alert"]')].map(node => node.textContent)`);
          throw new Error(error.message + ': ' + JSON.stringify({ alerts, status: active?.status,
            execution: active?.execution?.status, issue: active?.execution?.issue, restorations: active?.execution?.restorations }), { cause: error });
        });
        if (codexBatch) {
          assert.equal(await page('document.getElementById("transaction").value'), '');
          assert.equal(await page('document.getElementById("index").value'), 'My existing answer');
          console.log('Real Codex batch verified ID mapping, answer constraints, missing facts, and protection of an applicant edit.');
        }
        console.log('Real Codex generated, returned, automatically filled, verified and undid the ' + (localCodex ? 'local fixture' : 'live Discern') + ' answer:', answer);
      } finally { await new Promise((resolve) => server.close(resolve)); }
      return;
    }
    await click('Autofill application');
    await text('Waiting for ChatGPT transfer');
    const request = await eventually('Discern prompt', async () => {
      const prompt = await readPrompt();
      return prompt && JSON.parse(prompt.slice(prompt.indexOf('\n\n{') + 2));
    });
    assert.deepEqual(request.questions.map(({ questionId }) => questionId), [scanned.id]);
    console.log('Discern required textarea', JSON.stringify({ requestId: request.requestId, ...request.questions[0] }));
    if (!replyFile) return;
    const response = await eventually('externally generated Discern response', () => readFile(replyFile, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }), 4500);
    const parsed = JSON.parse(response.replace(/^\uFEFF/, ''));
    assert.equal(parsed.requestId, request.requestId);
    assert.equal(parsed.answers.length, 1);
    assert.equal(parsed.answers[0].questionId, scanned.id);
    assert.equal(parsed.answers[0].status, 'ready');
    await send('Page.bringToFront', {}, host);
    await eventually('original Discern tab selected', () => ui(`(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab?.status === 'complete' && (!tab.url || tab.url.includes('/Discern/'));
    })()`), 200);
    await click('Scan Page');
    await click('Import AI Answers').catch(async (error) => {
      const status = await ui(`(async () => ({ statuses: [...document.querySelectorAll('[role="status"],[role="alert"]')].map(node => node.textContent),
        tab: (await chrome.tabs.query({ active: true, currentWindow: true })).map(({ id, url, status }) => ({ id, url, status })) }))()`);
      throw new Error(error.message + ': ' + JSON.stringify(status) + ' | ' + await page('location.href'), { cause: error });
    });
    await ui(`(() => {
      const input = document.querySelector('[aria-labelledby="ai-answers-heading"] form textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(JSON.stringify(parsed))});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('Validate and import');
    await text('Review required');
    assert.equal(await page(`(${textarea})?.value`), '');
    await click('Approve and Autofill');
    await eventually('Discern textarea DOM value', async () =>
      await page(`(${textarea})?.value`) === parsed.answers[0].answer);
    await text('Autofill verified');
    await click('Undo Autofill');
    await eventually('Discern textarea restored', async () => await page(`(${textarea})?.value`) === '');
    console.log('Discern live textarea matched the reviewed response and Undo restored its original value.');
    if (devBuild) {
      const events = [...new Set(autofillTrace)];
      for (const name of ['AI_REQUEST_PREPARED', 'AI_TRANSFER_REQUIRED', 'AI_RESPONSE_VALIDATED', 'AI_ANSWERS_MAPPED', 'AI_TEXTAREA_VERIFIED']) {
        assert.ok(events.includes(name), 'Missing development trace event ' + name);
      }
      console.log('Discern development trace', events.join(', '));
    }
    return;
  }
  if (env.APPLYPILOT_TEST_LIVE_ALCHEMI === '1') {
    await ui(`(async () => {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id, profiles: [{
        id, name: 'Local preview fixture', createdAt: now, updatedAt: now,
        professional: { summary: 'I maintained a synthetic test harness.' },
      }] } });
    })()`);
    await send('Fetch.disable', {}, host);
    const result = await send('Page.navigate', {
      url: ashbyOrigin + '/Alchemi/3f4c5b04-6295-4ef2-8fa2-4acee88e0b7d/application',
    }, host);
    if (result.errorText) throw new Error(result.errorText);
    await eventually('Alchemi application document', () => page('document.readyState === "complete"'));
    await page(`(() => {
      if (document.querySelector('textarea')) return;
      const tab = [...document.querySelectorAll('a,button,[role="tab"]')].find((node) =>
        /^(?:application|apply(?: now| for this job)?)$/i.test(node.textContent.trim()));
      tab?.click();
    })()`);
    await eventually('Alchemi application controls', () => page('Boolean(document.querySelector("textarea"))'), 100).catch(() => {});
    const response = await command('scan');
    const fields = response.state?.latest?.fields ?? [];
    const questions = fields.filter(({ type }) => type === 'textarea').map(({ question, label, instructions, accessibleDescription }) =>
      ({ question: question ?? label, instructions: instructions ?? accessibleDescription }));
    console.log('Alchemi read-only scan', JSON.stringify({
      title: await page('document.title'), issue: response.issue, status: response.state?.latest?.application.status,
      formControls: await page('document.querySelectorAll("input, textarea, select").length'), questions,
      questionFound: questions.some(({ question }) => question === 'Why Alchemi?'),
    }));
    if (questions.some(({ question }) => question === 'Why Alchemi?')) {
      await click('Generate AI Answers');
      const prompt = await eventually('Alchemi local batch preview', readPrompt);
      const batch = JSON.parse(prompt.slice(prompt.indexOf('\n\n{') + 2));
      assert.equal(batch.questions.length, 3);
      assert.equal(batch.questions.find(({ question }) => question === 'Why Alchemi?')?.instructions,
        'Tell us something specific to you, not something we already know about us.');
      console.log('Alchemi local prompt prepared with all three live questions and the authored helper instruction.');
    }
    return;
  }
  if (benchmark) {
    const stats = (items) => {
      const sorted = items.toSorted((a, b) => a - b);
      return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) };
    };
    const report = { chrome: (await send('Browser.getVersion')).product, fixtures: {} };
    for (const name of ['standard', 'large']) {
      await fixture(name);
      for (let warmup = 0; warmup < 3; warmup++) await scan();
      await send('HeapProfiler.collectGarbage', {}, host);
      const before = await send('Runtime.getHeapUsage', {}, host);
      const times = [];
      const sizes = [];
      for (let sample = 0; sample < 11; sample++) {
        const result = await scan();
        times.push(result.durationMs);
        sizes.push(Buffer.byteLength(JSON.stringify(result)));
      }
      await send('HeapProfiler.collectGarbage', {}, host);
      const after = await send('Runtime.getHeapUsage', {}, host);
      report.fixtures[name] = { scanMs: stats(times), serializedScanBytes: stats(sizes), heapUsedBefore: before.usedSize,
        heapUsedAfter: after.usedSize };
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const worker = await eventually('extension service worker', async () => (await send('Target.getTargets')).targetInfos.find(
    (target) => target.type === 'service_worker' && target.url === 'chrome-extension://' + id + '/background.js',
  ));
  const { sessionId: workerSession } = await send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
  await send('Runtime.enable', {}, workerSession);
  const applicationRows = (session = panel) => evaluate(session, `new Promise((resolve, reject) => {
    const request = indexedDB.open('applypilot-applications');
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('applications')) request.transaction.abort();
    };
    request.onsuccess = () => {
      const db = request.result;
      const rows = db.transaction('applications').objectStore('applications').getAll();
      rows.onsuccess = () => { db.close(); resolve(rows.result); };
      rows.onerror = () => reject(rows.error);
    };
    request.onerror = () => request.error?.name === 'AbortError' ? resolve([]) : reject(request.error);
  })`);
  if (previousBuild) {
    const profileId = await ui(`(async () => {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id,
        profiles: [{ id, name: 'Upgrade fixture', createdAt: now, updatedAt: now }] },
        'preferences.applications.v1': { discovery: true, confirmation: true } });
      return id;
    })()`);
    await send('Page.bringToFront', {}, host);
    await send('Page.navigate', { url: greenhouseOrigin + '/tracking/jobs/12345' }, host);
    const original = await eventually('v1 record before upgrade', async () =>
      (await applicationRows()).find((item) => item.profileId === profileId && item.identity.jobId === '12345'));
    await closeChrome();
    await cp(resolve('.output/chrome-mv3'), extension, { recursive: true, force: true });
    await launchChrome();
    const updated = await send('Extensions.loadUnpacked', { path: extension });
    assert.equal(updated.id, id);
    const reopened = await attach();
    await send('Page.navigate', { url: 'chrome-extension://' + id + '/sidepanel.html' }, reopened);
    await eventually('open History to initialize the updated store', () => evaluate(reopened, `(() => {
      const tab = [...document.querySelectorAll('nav button')].find((button) => button.textContent.trim() === 'History');
      if (!tab) return false;
      tab.click();
      return true;
    })()`));
    const version = await eventually('upgraded history schema', () => evaluate(reopened, `new Promise((resolve, reject) => {
      const request = indexedDB.open('applypilot-applications');
      request.onsuccess = () => {
        const db = request.result;
        const indexes = [...db.transaction('applications').objectStore('applications').indexNames];
        const value = db.version === 2 && indexes.includes('followUp') && indexes.includes('updated');
        db.close();
        resolve(value);
      };
      request.onerror = () => reject(request.error);
    })`)).catch(async (error) => {
      const state = await evaluate(reopened, `document.body.innerText.slice(0, 500)`);
      throw new Error(error.message + ': ' + state, { cause: error });
    });
    assert.equal(version, true);
    assert.deepEqual((await applicationRows(reopened)).find((item) => item.id === original.id), original);
    assert.equal(await evaluate(reopened, `(async () => {
      const storage = await chrome.storage.local.get(['applicantProfiles', 'preferences.applications.v1']);
      return storage.applicantProfiles.activeProfileId === ${JSON.stringify(profileId)} &&
        storage['preferences.applications.v1'].discovery === true;
    })()`), true);
    console.log('Chrome upgraded Phase 12 history in place: records, timeline, active profile and explicit tracking settings were preserved.');
    return;
  }
  if (dropdownTest) {
    await ui(`(async () => {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      const education = [
        { id: crypto.randomUUID(), school: 'Fixture University', degreeType: 'Bachelor of Science', endDate: '2018-05-15', currentlyStudying: false },
        { id: crypto.randomUUID(), school: 'Fixture University', degreeType: 'Master of Science', currentlyStudying: true },
      ];
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id, profiles: [{
        id, name: 'Dropdown fixture', createdAt: now, updatedAt: now, education,
        personal: { legalFirstName: 'Fixture', email: 'fixture@example.test', country: 'United States', stateOrProvince: 'WA', city: 'Springfield' },
        eligibility: { employmentCountry: 'United States', authorizedToWork: 'yes' },
        skills: { technical: ['Java', 'TypeScript', 'Missing'], spokenLanguages: ['French'] },
        jobPreferences: { workArrangements: ['Remote'], employmentTypes: ['Full-time'] },
      }] } });
    })()`);
    await fixture('dropdowns');
    await eventually('real React Select initialized', () => page('Boolean(document.querySelector("#react-select-fixture-skills-input"))'));
    const first = await scan();
    const fields = new Map(first.fields.map((field) => [field.htmlId, field]));
    assert.equal(fields.get('dropdown-country').dropdown.kind, 'native');
    assert.equal(fields.get('dropdown-languages').dropdown.kind, 'native-multiple');
    assert.equal(fields.get('dropdown-city').dropdown.kind, 'autocomplete');
    assert.equal(fields.get('dropdown-work').dropdown.kind, 'custom');
    assert.equal(fields.get('react-select-fixture-skills-input').dropdown.kind, 'react-select');
    assert.equal(fields.get('react-select-fixture-skills-input').dropdown.multiple, true);
    assert.equal(fields.get('dropdown-country').options[0].placeholder, true);
    assert.equal(fields.get('dropdown-country').options[1].group, 'North America');
    assert.equal(await page('dropdownFixture.opens + dropdownFixture.queries'), 0);
    const cardQuery = (label) => `[...document.querySelectorAll('article')].find((row) => row.querySelector('h3')?.textContent.trim() === ${JSON.stringify(label)})`;
    const approve = (label) => eventually('confirm dropdown ' + label, () => ui(`(() => {
      const row = ${cardQuery(label)};
      const button = [...row?.querySelectorAll('button') ?? []].find((item) => item.textContent.trim() === 'Confirm proposal');
      if (!button || button.disabled) return false;
      row.querySelector('details').open = true;
      button.click();
      return true;
    })()`));
    try {
      for (const label of ['State', 'City', 'Spoken languages', 'Technical skills', 'Preferred work arrangement']) await approve(label);
    } catch (error) {
      console.error(await ui(`[...document.querySelectorAll('article')].map((row) => row.textContent.trim().split('Edit proposal')[0].slice(0, 500))`));
      throw error;
    }
    assert.equal(await ui(`${cardQuery('Are you authorized to work in the United States?')}.textContent.includes('Include in autofill')`), false);
    const read = () => page(`(() => {
      const field = (id) => document.getElementById(id);
      return { country: field('dropdown-country').value, state: field('dropdown-state').value, city: field('dropdown-city').value,
        degree: field('dropdown-degree').value, languages: [...field('dropdown-languages').selectedOptions].map((node) => node.label),
        react: field('dropdown-react-state').textContent, skills: field('dropdown-react-skills').textContent,
        work: field('dropdown-work').getAttribute('aria-valuetext'), protected: field('dropdown-protected').value };
    })()`);
    await click('Autofill application');
    await eventually('dropdown execution has settled', () => ui(`Boolean(document.getElementById('execution-report')?.textContent.includes('Autofill finished'))`));
    if ((await read()).skills !== 'JavaScript|Java|TypeScript') {
      console.error(await page('document.getElementById("dropdown-react-queries").textContent'));
      console.error(await ui(`${cardQuery('Technical skills')}?.textContent.split('Edit proposal')[0]`));
    }
    assert.deepEqual(await read(), { country: 'US', state: 'WA', city: 'Springfield, Washington, USA',
      degree: 'ba', languages: ['English', 'French'], react: 'full', skills: 'JavaScript|Java|TypeScript', work: 'Remote', protected: '' });
    await eventually('partial multi-select is reported', () => ui(`${cardQuery('Technical skills')}?.textContent.includes('Some requested options were selected and verified')`));
    assert.equal(await page('dropdownFixture.unrelated + dropdownFixture.submissions'), 0);
    await click('Undo Autofill');
    await eventually('restored dropdown selections', async () => JSON.stringify(await read()) === JSON.stringify({
      country: '', state: '', city: '', degree: '', languages: ['English'], react: '', skills: 'JavaScript', work: null, protected: '',
    }));
    await text('Undo finished');
    await fixture('dropdowns');
    await scan();
    await page('dropdownFixture.rejectCity = true');
    await eventually('include only the rejected autocomplete', () => ui(`(() => {
      const city = ${cardQuery('City')};
      const confirm = [...city?.querySelectorAll('button') ?? []].find((item) => item.textContent.trim() === 'Confirm proposal');
      if (confirm && !confirm.disabled) { confirm.click(); return false; }
      const target = city?.querySelector('input[type=checkbox]');
      if (!target) return false;
      const other = [...document.querySelectorAll('article input[type=checkbox]')].find((input) =>
        input !== target && input.checked && input.closest('label')?.textContent.includes('Include in autofill'));
      if (other) { other.click(); return false; }
      if (!target.checked) { target.click(); return false; }
      return true;
    })()`));
    await click('Autofill application');
    await eventually('rejected suggestion reports failure', () => ui(`${cardQuery('City')}?.textContent.includes('The website rejected or changed the value')`));
    assert.equal((await read()).city, '');
    assert.equal(await page('dropdownFixture.submissions'), 0);
    assert.deepEqual(runtimeErrors, []);
    console.log('Chrome dropdown fixture passed passive detection, delayed country/state, location portal, protected answers, completed degree, controlled React select, React Select async multi-select, existing choices, partial results, verified values, and undo.');
    return;
  }
  if (trackingTest) {
    const ids = await ui(`(async () => {
      const now = new Date().toISOString();
      const profiles = ['First', 'Second'].map((name) => ({ id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
        personal: { legalFirstName: name, legalLastName: 'Applicant', email: name.toLowerCase() + '@example.test' } }));
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: profiles[0].id, profiles } });
      return profiles.map(({ id }) => id);
    })()`);
    const rows = applicationRows;
    await send('Page.bringToFront', {}, host);
    await send('Page.navigate', { url: greenhouseOrigin + '/tracking/jobs/12344' }, host);
    await text('New application');
    assert.equal((await rows()).some((row) => row.identity.jobId === '12344'), false);
    await ui(`chrome.storage.local.set({ 'preferences.applications.v1': { snapshots: false } })`);
    await click('Save job');
    const manual = await eventually('manually saved job with snapshots disabled', async () =>
      (await rows()).find((row) => row.identity.jobId === '12344' && row.status === 'SAVED'));
    assert.equal(manual.snapshot, undefined);
    await click('Open application details');
    await click('Delete application');
    await eventually('confirm removal of the temporary saved job', () => ui(`(() => {
      const button = [...document.querySelectorAll('dialog[open] button')].find((node) => node.textContent.trim() === 'Delete application');
      if (!button) return false;
      button.click();
      return true;
    })()`));
    await eventually('manual job removed', async () => !(await rows()).some((row) => row.id === manual.id));
    await click('Settings');
    const enableTracking = (label) => eventually(label, () => ui(`(() => {
      const field = [...document.querySelectorAll('label')].find((node) => node.textContent.trim() === ${JSON.stringify(label)})?.querySelector('input');
      if (!field || field.matches(':disabled')) return false;
      if (!field.checked) field.click();
      return field.checked;
    })()`));
    await enableTracking('Save job description snapshots');
    await enableTracking('Detect submission confirmations');
    await enableTracking('Automatically track detected applications');
    await eventually('tracking opt-in persisted', () => ui(`(async () => {
      const prefs = (await chrome.storage.local.get('preferences.applications.v1'))['preferences.applications.v1'];
      return prefs.discovery && prefs.confirmation && prefs.snapshots;
    })()`));
    const site = greenhouseOrigin + '/tracking/jobs/12345';
    await send('Page.bringToFront', {}, host);
    await send('Page.navigate', { url: site }, host);
    await click('Autofill');
    const found = await eventually('tracked application', async () => (await rows()).find((row) => row.identity.jobId === '12345'));
    assert.equal(found.title, 'Software Engineer');
    assert.equal(found.company, 'Tracking Fixture');
    assert.equal(found.profileId, ids[0]);
    assert.match(found.snapshot.description, /synthetic test application/);
    assert.equal(found.status, 'DISCOVERED');
    await send('Page.navigate', { url: site }, other);
    await eventually('second tab shares the application identity', async () => (await rows()).find(({ id }) => id === found.id)?.recentVisits.length === 2);
    await click('Rescan');
    await analyzed();
    await click('Rescan');
    await analyzed();
    assert.equal((await rows()).filter((row) => row.identity.jobId === '12345').length, 1);
    await eventually('autofill action', () => ui('Boolean([...document.querySelectorAll("button")].find(node => /^Autofill 3 fields$/.test(node.textContent.trim()) && !node.disabled))'));
    await click('Autofill 3 fields');
    await eventually('tracked execution', async () => (await rows()).find(({ id }) => id === found.id)?.executions.length);
    assert.equal(await page('fixtureSubmissions'), 0);
    assert.equal((await rows()).find(({ id }) => id === found.id).submittedAt, undefined);
    const submit = async () => {
      const point = await page(`(() => {
        const button = document.querySelector('button[type="submit"]');
        button.scrollIntoView();
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
      })()`);
      await send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 }, host);
      await send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 }, host);
    };
    await submit();
    await eventually('failed submission remains unconfirmed', async () => (await rows()).find(({ id }) => id === found.id)?.status === 'SUBMISSION_UNCONFIRMED');
    assert.equal(await page('fixtureSubmissions'), 1);
    assert.equal((await rows()).find(({ id }) => id === found.id).submittedAt, undefined);
    await page('fixtureOutcome = "success"');
    await submit();
    const confirmed = await eventually('confirmed fixture submission', async () => (await rows()).find(({ id, status }) => id === found.id && status === 'APPLIED'));
    assert.equal(confirmed.confirmation, 'automatic');
    assert.equal(await page('fixtureSubmissions'), 2);
    await send('Page.navigate', { url: site + '?utm_source=fixture' }, host);
    await text('This profile already submitted this application.');
    await click('View existing record');
    await text('Submission');
    const filterSearch = (query) => ui(`(() => {
      const search = document.querySelector('input[type="search"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, ${JSON.stringify(query)});
      search.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await filterSearch('unrelated-company');
    await text('No applications match your filters.');
    await filterSearch('tracking fixture');
    await text('Applications (1)');
    await filterSearch('');
    const updateStatus = (status) => ui(`(() => {
      const select = document.querySelector('[aria-label="Application details"] select');
      select.value = ${JSON.stringify(status)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await updateStatus('INTERVIEWING');
    await eventually('manually corrected status', async () => (await rows()).find(({ id }) => id === found.id)?.status === 'INTERVIEWING');
    await updateStatus('APPLIED');
    await eventually('restored applied status', async () => (await rows()).find(({ id }) => id === found.id)?.status === 'APPLIED');
    const openDetails = (label) => ui(`(() => {
      const node = [...document.querySelectorAll('summary')].find((item) => item.textContent.trim().startsWith(${JSON.stringify(label)}));
      if (!node) return false;
      node.parentElement.open = true;
      return true;
    })()`);
    await openDetails('Follow-up');
    const scheduleFollowUp = (at) => eventually('follow-up form ready', () => ui(`(() => {
      const form = document.querySelector('input[name="message"]')?.form;
      const field = form?.elements.namedItem('at');
      const button = form?.querySelector('button');
      if (!field || field.defaultValue || !button || button.disabled) return false;
      field.value = ${JSON.stringify(at)};
      form.requestSubmit(button);
      return true;
    })()`));
    await scheduleFollowUp('2031-01-15T12:00');
    await eventually('saved reminder', async () => (await rows()).find(({ id }) => id === found.id)?.followUp);
    await click('Cancel follow-up');
    await eventually('cancelled reminder', async () => !(await rows()).find(({ id }) => id === found.id)?.followUp);
    await scheduleFollowUp('2020-01-15T12:00');
    await eventually('saved overdue follow-up', async () => Boolean((await rows()).find(({ id }) => id === found.id)?.followUp));
    assert.ok(await evaluate(workerSession, 'chrome.alarms.get("applypilot-follow-ups")'));
    await evaluate(workerSession, 'chrome.alarms.create("applypilot-follow-ups", { delayInMinutes: 0.02 })');
    await eventually('notification dispatched for missed follow-up', async () =>
      (await rows()).find(({ id }) => id === found.id)?.followUp?.notifiedAt, 450);
    await click('Cancel follow-up');
    await eventually('cleared delivered reminder', async () => !(await rows()).find(({ id }) => id === found.id)?.followUp);
    await openDetails('Interviews');
    await ui(`(() => {
      const type = document.querySelector('input[name="type"]');
      type.value = 'Technical';
      type.form.elements.namedItem('at').value = '2031-01-20T10:00';
    })()`);
    await click('Add interview');
    await eventually('saved interview', async () => (await rows()).find(({ id }) => id === found.id)?.interviews.length === 1);
    await click('Archive application');
    await eventually('archived application', async () => (await rows()).find(({ id }) => id === found.id)?.status === 'ARCHIVED');
    await click('Restore application');
    await eventually('restored application', async () => (await rows()).find(({ id }) => id === found.id)?.status === 'APPLIED');
    await openDetails('Import, export and delete');
    await ui(`(() => {
      window.fixtureExports = [];
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        window.fixtureExports.push(blob.text());
        return create(blob);
      };
      HTMLAnchorElement.prototype.click = function () {};
    })()`);
    await click('Export CSV');
    await click('Export JSON');
    const [csv, json] = await ui('Promise.all(window.fixtureExports)');
    assert.match(csv, /Tracking Fixture/);
    assert.equal(JSON.parse(json).applications.find(({ id }) => id === found.id).snapshot, undefined);
    const file = join(root, 'application-import.json');
    await writeFile(file, json);
    const { root: { nodeId } } = await send('DOM.getDocument', {}, panel);
    const field = await send('DOM.querySelector', { nodeId, selector: 'input[type="file"][accept="application/json,.json"]' }, panel);
    await send('DOM.setFileInputFiles', { nodeId: field.nodeId, files: [file] }, panel);
    await text('Imported 0. Skipped 1 existing records.');
    await ui(`(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      applicantProfiles.activeProfileId = ${JSON.stringify(ids[1])};
      await chrome.storage.local.set({ applicantProfiles });
    })()`);
    await send('Page.navigate', { url: site + '?utm_source=second' }, other);
    const secondRecord = await eventually('separate profile gets its own record', async () => (await rows()).find(({ profileId }) => profileId === ids[1]));
    assert.equal(secondRecord.status, 'DISCOVERED');
    assert.equal((await rows()).find(({ id }) => id === found.id).status, 'APPLIED');
    await ui(`chrome.storage.local.set({ 'preferences.applications.v1': { discovery: false } })`);
    await send('Page.bringToFront', {}, host);
    await send('Page.navigate', { url: greenhouseOrigin + '/tracking/jobs/12346' }, host);
    await eventually('new form loaded with discovery disabled', () => page('location.pathname.endsWith("/12346") && Boolean(document.querySelector("#email"))'));
    const disabledScan = await scan();
    assert.equal(disabledScan.application.status, 'detected');
    assert.equal((await rows()).some((item) => item.identity.jobId === '12346'), false);
    await fixture('tracking', insecureFixtureOrigin);
    await click('Autofill');
    await text('Autofill requires an HTTPS application page.');
    assert.equal((await command('scan')).issue, 'insecure-page');
    assert.equal(await page('document.querySelector("#first_name").value'), '');
    assert.equal(await page('fixtureSubmissions'), 0);
    await closeChrome();
    await launchChrome();
    const reloaded = await send('Extensions.loadUnpacked', { path: extension });
    const reopened = await attach();
    await send('Page.navigate', { url: 'chrome-extension://' + reloaded.id + '/sidepanel.html' }, reopened);
    const persisted = await eventually('restart persistence', async () =>
      (await rows(reopened)).find(({ id }) => id === found.id));
    assert.equal(persisted.status, 'APPLIED');
    assert.equal(persisted.interviews[0].type, 'Technical');
    await eventually('History after browser restart', () => evaluate(reopened, `(() => {
      const history = [...document.querySelectorAll('nav button')].find((button) => button.textContent.trim() === 'History');
      if (!history) return false;
      history.click();
      return true;
    })()`));
    await eventually('select second profile’s application', () => evaluate(reopened, `(() => {
      const row = [...document.querySelectorAll('li')].find((item) => item.textContent.includes('Discovered · Second'));
      const box = row?.querySelector('input[type="checkbox"]');
      if (!box) return false;
      box.click();
      return true;
    })()`));
    await eventually('delete selection ready', () => evaluate(reopened, `(() => {
      const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Delete selected');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`));
    await eventually('confirm delete selected', () => evaluate(reopened, `(() => {
      const button = [...document.querySelectorAll('[role="alertdialog"] button, dialog button')].find((item) => item.textContent.trim() === 'Delete selected');
      if (!button) return false;
      button.click();
      return true;
    })()`));
    await eventually('removed selected application', async () => !(await rows(reopened)).some(({ id }) => id === secondRecord.id));
    assert.equal((await rows(reopened)).find(({ id }) => id === found.id).status, 'APPLIED');
    assert.equal(await evaluate(reopened, '(async () => (await chrome.storage.local.get("applicantProfiles")).applicantProfiles.profiles.length)()'), 2);
    console.log('Chrome tracking fixture passed: concurrent tabs, profile isolation, discovery toggle, autofill, failed and confirmed submissions, duplicate warning, search, manual status updates, interview, reminder delivery and cancellation, archive/restore, export/import, restart, selected deletion.');
    return;
  }
  if (env.APPLYPILOT_TEST_LIVE_DOCUMENTS === '1') {
    const profileId = await ui(`(async () => {
      const now = new Date().toISOString(), id = crypto.randomUUID();
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id,
        profiles: [{ id, name: 'Read-only fixture', createdAt: now, updatedAt: now }] },
        'preferences.applications.v1': { discovery: true } });
      return id;
    })()`);
    await send('Fetch.disable', {}, host);
    for (const [site, url] of [
      ['Greenhouse', 'https://job-boards.greenhouse.io/planningcenter/jobs/4361725009'],
      ['Greenhouse', 'https://job-boards.greenhouse.io/headlandstechnologiesllc/jobs/4336806009'],
      ['Lever', 'https://jobs.lever.co/leverdemo-8/c737ad83-0a87-4472-9ec3-1813ca12f7fa/apply'],
      ['Lever', 'https://jobs.lever.co/shyftlabs/1a665cf5-1f3f-4610-be00-b46ffa13a675/apply'],
      ['Lever', 'https://jobs.lever.co/infinit/92090d39-0235-4729-a52a-a7ccacfdada7/apply'],
      ['Ashby', 'https://jobs.ashbyhq.com/wayve/6b430c44-261b-4be8-883d-ad4799c37285'],
      ['Ashby', 'https://jobs.ashbyhq.com/Kobalt%20Labs/0c96afd7-4469-4121-9232-847e8f8f4502'],
    ]) {
      try {
        await send('Page.bringToFront', {}, host);
        const navigation = await send('Page.navigate', { url }, host);
        if (navigation.errorText) throw new Error(navigation.errorText);
        if (site === 'Ashby') await eventually('public Ashby application tab', () => page(`(() => {
          if (document.querySelector('input[type="file"]')) return true;
          const link = [...document.querySelectorAll('a,button,[role="tab"]')].find(item =>
            /^(?:application|apply(?: now| for this job)?)$/i.test(item.textContent.trim()));
          if (!link) return false;
          link.click();
          return true;
        })()`), 100);
        await eventually(site + ' public native file input', () => page('Boolean(document.querySelector(\'input[type="file"]\'))'), 100);
        const before = await page('Array.from(document.querySelectorAll(\'input[type="file"]\'), input => input.files.length)');
        const result = await eventually(site + ' public scanner result', async () => {
          const response = await command('scan');
          const current = response.state?.latest;
          return current?.platform.id === site.toLowerCase() && current.fields.some((field) => field.type === 'file') && current;
        }, 100);
        const detected = result.fields.filter(({ type }) => type === 'file').map(({ label, file, hasValue }) =>
          ({ label, native: file?.native === true, hasValue }));
        assert.deepEqual(await page('Array.from(document.querySelectorAll(\'input[type="file"]\'), input => input.files.length)'), before);
        console.log(site + ' public read-only file scan', JSON.stringify(detected));
        console.log(site + ' public read-only dropdown scan', JSON.stringify(result.fields.filter(({ dropdown }) => dropdown)
          .map(({ label, dropdown, optionsStatus }) => ({ label, kind: dropdown.kind, optionsStatus }))));
        const jobId = /\/(?:jobs\/)?([\da-f-]{8,})\/?(?:apply|application)?$/i.exec(new URL(url).pathname)?.[1];
        const record = await eventually(site + ' public tracked application', async () => (await applicationRows())
          .find((item) => item.profileId === profileId && item.identity.jobId === jobId));
        assert.equal(record.status, 'DISCOVERED');
        console.log(site + ' public tracking', JSON.stringify({ company: record.company, title: record.title, status: record.status }));
      } catch (error) {
        console.log(site + ' public read-only file scan unavailable', error.message);
      }
    }
    return;
  }
  if (documentTest) {
    const pdf = join(root, 'developer.pdf');
    const docx = join(root, 'projects.docx');
    const txt = join(root, 'letter.txt');
    await Promise.all([writeFile(pdf, samplePdf()), writeFile(docx, sampleDocx()),
      writeFile(txt, 'Summary\nI write Unicode café tests.\nApplicant at private@example.test')]);
    await ui(`chrome.storage.local.set({ 'preferences.applications.v1': { discovery: true } })`);
    const [first, second] = await ui(`(async () => {
      const now = new Date().toISOString();
      const profiles = ['First', 'Second'].map((name) => ({ id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
        personal: { legalFirstName: name, legalLastName: 'Applicant', email: name.toLowerCase() + '@example.test' } }));
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: profiles[0].id, profiles } });
      return profiles.map(({id}) => id);
    })()`);
    await click('Resumes');
    const select = (label, value) => ui(`(() => {
      const field = [...document.querySelectorAll('label')].find(node => node.firstChild?.textContent.trim() === ${JSON.stringify(label)})
        ?.querySelector('select');
      if (!field) return false;
      field.value = ${JSON.stringify(value)};
      field.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    const setFiles = async (cdpSession, selector, files) => {
      const { root: { nodeId } } = await send('DOM.getDocument', {}, cdpSession);
      const target = await send('DOM.querySelector', { nodeId, selector }, cdpSession);
      assert.ok(target.nodeId);
      await send('DOM.setFileInputFiles', { files, nodeId: target.nodeId }, cdpSession);
    };
    const upload = (files) => setFiles(panel, 'input[aria-label="Choose resume or cover letter"]', files);
    await eventually('resume library', () => ui('Boolean(document.querySelector(\'input[aria-label="Choose resume or cover letter"]:enabled\'))'));
    await upload([pdf, docx]);
    await text('Documents saved.');
    const preview = (name) => ui(`(() => {
      const row = [...document.querySelectorAll('article')].find(node => node.querySelector('h2')?.textContent === ${JSON.stringify(name)});
      const details = row?.querySelector('details');
      if (!details) return null;
      details.open = true;
      return details.querySelector('textarea').value;
    })()`);
    assert.match(await eventually('PDF extraction', () => preview('developer')), /Maintained a PDF test library/);
    assert.match(await eventually('DOCX extraction', () => preview('projects')), /Unicode café fixture/);
    await upload([pdf]);
    await text('This file is already saved for this profile and category.');
    assert.equal(await select('Document category', 'COVER_LETTER'), true);
    await upload([txt]);
    await text('Document saved.');
    assert.match(await eventually('TXT extraction', () => preview('letter')), /Unicode café tests/);
    assert.equal(await select('Applicant profile', second), true);
    await text('No documents found.');
    assert.equal(await select('Applicant profile', first), true);
    await text('developer.pdf');
    await click('Settings');
    const enable = (label) => eventually(label, () => ui(`(() => {
      const checkbox = [...document.querySelectorAll('label')].find(node => node.textContent.trim() === ${JSON.stringify(label)})?.querySelector('input');
      if (!checkbox || checkbox.matches(':disabled')) return false;
      if (!checkbox.checked) checkbox.click();
      return true;
    })()`));
    await enable('Include active resume in AI prompts');
    await enable('Offer active resume attachment during autofill');
    await enable('Offer active cover letter attachment during autofill');
    await click('Autofill');
    await fixture('documents');
    await eventually('React upload fixture', () => page('Boolean(document.querySelector("#cover"))'));
    await text('Autofill 5 fields');
    await click('Generate AI Answers');
    const prompt = readPrompt;
    const originalPrompt = await eventually('resume in prompt', async () => {
      const value = await prompt();
      return value?.includes('Maintained a PDF test library') && value;
    });
    assert.doesNotMatch(originalPrompt, /private@example|first@example/);
    await eventually('switch active resume', () => ui(`(() => {
      const choice = [...document.querySelectorAll('label')].find(node => node.firstChild?.textContent.trim() === 'Active resume')?.querySelector('select');
      const alternate = [...(choice?.options ?? [])].find(option => option.textContent === 'projects');
      if (!alternate) return false;
      choice.value = alternate.value;
      choice.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`));
    await text('Application, profile, or document context changed.');
    await click('Generate AI Answers');
    const updatedPrompt = await eventually('updated resume in prompt', async () => {
      const value = await prompt();
      return value?.includes('Built a Unicode café fixture.') && value;
    });
    const promptData = JSON.parse(updatedPrompt.slice(updatedPrompt.indexOf('\n\n{') + 2));
    const questionId = promptData.questions.find(({ question }) => question === 'Describe a project')?.questionId;
    assert.ok(questionId);
    const answer = 'I built a Unicode café fixture.';
    await click('Import AI Answers');
    await ui(`(() => {
      const field = document.querySelector('[aria-labelledby="ai-answers-heading"] form textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(JSON.stringify({
        schemaVersion: 1, requestId: promptData.requestId, answers: [{ questionId, status: 'ready', answer }],
      }))});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('Validate and import');
    await click('Approve All Valid Answers');
    await text('Autofill 6 fields');
    await click('Autofill application');
    await text('Attach documents to this application?');
    assert.equal(await page('document.querySelector("#resume").files.length'), 0);
    await click('Attach and autofill');
    await text('Autofill finished');
    const files = (selector) => page(`Array.from(document.querySelector(${JSON.stringify(selector)}).files, file => [file.name, file.size, file.type])`);
    assert.deepEqual(await files('#resume'), [['projects.docx', sampleDocx().length, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']]);
    assert.equal(await page('document.querySelector("#selected-letter").textContent'), 'letter.txt');
    assert.deepEqual(await files('#passport'), []);
    assert.equal(await page('document.querySelector("#email").value'), 'first@example.test');
    assert.equal(await page('document.querySelector("#project").value'), answer);
    assert.equal(await page('document.body.dataset.submitted'), undefined);
    await text('Upload confirmed');
    await click('Undo Autofill');
    await eventually('React and native file undo', async () => !(await files('#resume')).length && !(await files('#cover')).length);
    await text('Undo finished');
    assert.equal(await page('document.querySelector("#project").value'), '');
    await setFiles(host, '#resume', [pdf]);
    assert.equal((await files('#resume'))[0][0], 'developer.pdf');
    await click('Rescan');
    await text('The existing attachment is protected.');
    assert.equal((await files('#resume'))[0][0], 'developer.pdf');
    console.log('Chrome verified PDF, DOCX and TXT ingestion, resume prompt context, confirmation, native and React attachment, protection, and undo.');

    await fixture('documents');
    await text('Autofill 5 fields');
    await click('Autofill application');
    const activate = (profileId) => ui(`(async () => {
      const {applicantProfiles} = await chrome.storage.local.get('applicantProfiles');
      applicantProfiles.activeProfileId = ${JSON.stringify(profileId)};
      await chrome.storage.local.set({applicantProfiles});
    })()`);
    await activate(second);
    await eventually('second applicant selected', () => ui(`document.getElementById('active-profile')?.value === ${JSON.stringify(second)}`));
    await click('Attach and autofill');
    await text('The active profile changed.');
    assert.deepEqual(await files('#resume'), []);
    await activate(first);
    await text('Autofill 5 fields');
    await click('Autofill application');
    await fixture('standard');
    await click('Attach and autofill');
    await eventually('stale application remained empty', () => page('document.querySelector("#resume")?.files.length === 0'));
    console.log('Chrome rejected attachment proposals from a previous applicant and application.');

    for (const [site, origin, path, selector] of [
      ['Greenhouse', greenhouseOrigin, '/fixture/jobs/601', '#resume'],
      ['Lever', knownOrigin, leverPosting + '/apply', '#resume'],
      ['Ashby', ashbyOrigin, '/__applypilot/ashby-fields.html', '#ashby-resume'],
    ]) {
      await send('Page.navigate', { url: origin + path }, host);
      if (site === 'Ashby') {
        await eventually('Ashby fixture', () => page('Boolean(document.querySelector("#applicant-name"))'));
        await page(`document.querySelector('section').insertAdjacentHTML('beforeend',
          '<label>Resume <input type="file" id="ashby-resume" accept=".pdf,.docx"></label>')`);
      }
      await eventually(site + ' file field', () => page(`Boolean(document.querySelector(${JSON.stringify(selector)}))`));
      await eventually(site + ' ready document proposal', () => ui(`(() => {
        const review = document.querySelector('details[aria-label="Needs attention"]');
        if (review) review.open = true;
        return [...document.querySelectorAll('article')].some(row => row.innerText.includes('projects.docx') && row.innerText.includes('Ready'));
      })()`));
      await click('Autofill application');
      await click('Attach and autofill');
      await eventually(site + ' selected file', async () => (await files(selector))[0]?.[0] === 'projects.docx');
      await text(site === 'Ashby' ? 'Waiting for ChatGPT transfer' : 'Autofill finished');
      if (site === 'Greenhouse' || site === 'Lever') {
        const usage = await eventually(site + ' tracked resume usage', async () => (await applicationRows()).find((item) =>
          item.profileId === first && item.identity.platform === site.toLowerCase() && item.attachedResume?.filename === 'projects.docx'));
        assert.equal(usage.selectedResume.id, usage.attachedResume.id);
        assert.ok(usage.attachedResume.revision);
        assert.ok(['FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED'].includes(usage.attachedResume.attachment));
        assert.equal(usage.submittedAt, undefined);
      }
      await click('Undo Autofill');
      await eventually(site + ' undo', async () => !(await files(selector)).length);
      console.log('Chrome ' + site + ' fixture verified attachment, selection metadata, and undo.');
    }
    await closeChrome();
    await launchChrome();
    const reopened = await send('Extensions.loadUnpacked', { path: extension });
    assert.equal(reopened.id, id);
    const reopenedPanel = await attach();
    await send('Page.navigate', { url: 'chrome-extension://' + id + '/sidepanel.html' }, reopenedPanel);
    await eventually('resume tab after Chrome restart', () => evaluate(reopenedPanel, `(() => {
      const tab = [...document.querySelectorAll('button')].find(button => button.textContent === 'Resumes');
      if (!tab) return false;
      tab.click();
      return true;
    })()`));
    await eventually('all documents survive restart', () => evaluate(reopenedPanel,
      '["developer.pdf","projects.docx","letter.txt"].every(name => document.body.innerText.includes(name))'));
    const reopenedClick = (label) => eventually(label, () => evaluate(reopenedPanel, `(() => {
      const scope = document.querySelector('dialog[open]') ?? document;
      const button = [...scope.querySelectorAll('button:enabled')].find(node =>
        node.textContent.trim() === ${JSON.stringify(label)} && node.getClientRects().length);
      if (!button) return false;
      button.click();
      return true;
    })()`));
    await evaluate(reopenedPanel, `(() => {
      const card = [...document.querySelectorAll('article')].find(item => item.querySelector('h2')?.textContent === 'developer');
      card.querySelector('details').open = true;
      [...card.querySelectorAll('button')].find(button => button.textContent.trim() === 'Delete document').click();
    })()`);
    await eventually('confirmation identifies the intended file', () => evaluate(reopenedPanel,
      'document.querySelector("dialog[open]")?.textContent.includes("developer.pdf")'));
    await reopenedClick('Delete document');
    const remaining = await eventually('binary and metadata deleted', () => evaluate(reopenedPanel, `new Promise((resolve, reject) => {
      const open = indexedDB.open('applypilot-documents');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction('documents').objectStore('documents').getAll();
        request.onerror = () => { db.close(); reject(request.error); };
        request.onsuccess = () => {
          const names = request.result.map(item => item.metadata.filename).sort();
          db.close();
          resolve(names.length === 2 && names);
        };
      };
    })`));
    assert.deepEqual(remaining, ['letter.txt', 'projects.docx']);
    assert.deepEqual(runtimeErrors, []);
    console.log('Chrome restart preserved applicant documents, and deletion removed the original and metadata together.');
    return;
  }
  if (aiAnswerTest) {
    await ui(`chrome.storage.local.set({ 'preferences.applications.v1': { discovery: true } })`);
    await ui(`(async () => {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id, profiles: [
        { id, name: 'AI fixture', createdAt: now, updatedAt: now,
          personal: { legalFirstName: 'Fixture', legalLastName: 'Applicant', email: 'fixture@example.test' },
          professional: { summary: 'I maintain an internal test harness.', linkedInUrl: 'https://www.linkedin.com/in/ai-fixture' } },
      ] } });
    })()`);
    const promptText = () => eventually('batch prompt preview', readPrompt);
    const promptData = async () => {
      const prompt = await promptText();
      return JSON.parse(prompt.slice(prompt.indexOf('\n\n{') + 2));
    };
    const prepare = async () => {
      await click('Generate AI Answers');
      await text('Prompt ready');
      return promptData();
    };
    const setText = (query, value) => ui(`(() => {
      const input = document.querySelector(${JSON.stringify(query)});
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const paste = async (data) => {
      await setText('[aria-labelledby="ai-answers-heading"] form textarea', data);
      await click('Validate and import');
    };
    const builtResponse = (requestId, answers) => JSON.stringify({ schemaVersion: 1, requestId, answers });
    const fillThenUndo = async (site, targets, afterFill) => {
      const selectors = JSON.stringify(Object.keys(targets));
      const values = () => page(`${selectors}.map(id => document.querySelector(id).value)`);
      assert.deepEqual(await values(), Object.keys(targets).map(() => ''));
      await click('Autofill application');
      await eventually(site + ' verified values', async () => {
        const current = await values();
        return current.every((value, index) => value === Object.values(targets)[index]);
      });
      if (afterFill) await afterFill();
      await click('Undo Autofill');
      await eventually(site + ' undo', async () => (await values()).every((value) => value === ''));
    };
    const alchemi = async () => {
      await fixture('alchemi-questions', ashbyOrigin);
      await eventually('Alchemi-style fields are analyzed', () => ui(`
        Boolean(document.querySelector('[aria-label="Autofill summary"]')?.textContent.includes('Required AI drafts3'))
      `));
    };
    await alchemi();
    await click('Autofill application');
    await text('Prompt ready').catch(async (error) => {
      const diagnostic = await ui(`[...document.querySelectorAll('[role=status],[role=alert],[aria-label="Autofill summary"]')].map(node => node.textContent)`);
      throw new Error(error.message + ': ' + JSON.stringify(diagnostic), { cause: error });
    });
    assert.deepEqual(await page('[...document.querySelectorAll("form input")].slice(0, 2).map(input => input.value)'),
      ['Fixture Applicant', 'fixture@example.test']);
    await text('Unanswered questions need a draft.');
    await text('Paste the copied prompt into ChatGPT');
    assert.equal(await ui('document.querySelector("#execution-report").dataset.autofillPhase'), 'WAITING_FOR_USER_TRANSFER');
    assert.deepEqual(await page('[...document.querySelectorAll("form textarea")].map(input => input.value)'), ['', '', '']);
    const alchemiBatch = await promptData();
    await eventually('ChatGPT handoff visible above the sticky Autofill button', () => ui(`(() => {
      const handoff = Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === 'Copy Prompt & Open ChatGPT');
      const footer = document.querySelector('[aria-label="Autofill actions"]');
      if (!handoff || !footer) return false;
      const { top, bottom } = handoff.getBoundingClientRect();
      return top >= 0 && bottom > top && bottom <= footer.getBoundingClientRect().top;
    })()`));
    assert.equal(alchemiBatch.questions.length, 3);
    const motivation = alchemiBatch.questions.find(({ question }) => question === 'Why Alchemi?');
    assert.equal(motivation.instructions, 'Tell us something specific to you, not something we already know about us.');
    await click('Import AI Answers');
    const motivationAnswer = 'I maintain a test harness and want to apply that experience to developer tools.';
    await paste(builtResponse(alchemiBatch.requestId, [
      { questionId: motivation.questionId, status: 'ready', answer: motivationAnswer },
      ...alchemiBatch.questions.filter(({ questionId }) => questionId !== motivation.questionId).map(({ questionId }) =>
        ({ questionId, status: 'needs_information', answer: '', missingInformation: ['An applicant-specific fact'] })),
    ]));
    await text('Review required');
    await click('Approve and Autofill');
    await eventually('approved batch committed to Ashby textarea', () => page(
      `document.querySelector('#why-alchemi').value === ${JSON.stringify(motivationAnswer)}`));
    await click('Undo Autofill');
    await eventually('AI-only undo preserves the previous profile fill', () => page(
      `document.querySelector('#why-alchemi').value === '' && document.querySelector('#candidate-email').value === 'fixture@example.test'`));
    assert.equal(await page('document.querySelector("form").dataset.submissions'), '0');

    // Intercept the external provider in this isolated worker before any request can leave Chrome.
    const workerTarget = await eventually('ApplyPilot worker', async () => (await send('Target.getTargets')).targetInfos.find(
      ({ type, url }) => type === 'service_worker' && url === 'chrome-extension://' + id + '/background.js'));
    const { sessionId: worker } = await send('Target.attachToTarget', { targetId: workerTarget.targetId, flatten: true });
    await evaluate(worker, `(() => {
      const originalFetch = globalThis.fetch.bind(globalThis);
      const originalContains = chrome.permissions.contains.bind(chrome.permissions);
      chrome.permissions.contains = (query) => query.origins?.includes('https://api.openai.com/*') ? Promise.resolve(true) : originalContains(query);
      globalThis.apiFixtureCalls = 0;
      const responseGate = new Promise((resolve) => { globalThis.releaseApiFixture = resolve; });
      globalThis.fetch = async (url, options) => {
        if (url !== 'https://api.openai.com/v1/responses') return originalFetch(url, options);
        const attempt = ++globalThis.apiFixtureCalls;
        if (attempt === 1) return Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 });
        if (attempt === 3) return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
          globalThis.apiFixtureCancelled = true;
          reject(options.signal.reason);
        }, { once: true }));
        const body = JSON.parse(options.body);
        if (body.model !== 'gpt-5-mini' || body.store !== false || body.text.format.strict !== true ||
          options.credentials !== 'omit' || options.headers.Authorization !== 'Bearer sk-synthetic_fixture_key_only') {
          throw new Error('Unexpected test request');
        }
        const input = JSON.parse(body.input);
        await responseGate;
        const text = JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
          answers: input.questions.map(({ questionId }) => ({ questionId, status: 'ready', answer: 'A verified fixture answer — café.' })) });
        return Response.json({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] });
      };
    })()`);
    await ui(`(async () => {
      const originalContains = chrome.permissions.contains.bind(chrome.permissions);
      chrome.permissions.contains = query => query.origins?.includes('https://api.openai.com/*') ? Promise.resolve(true) : originalContains(query);
      await chrome.storage.local.set({ 'preferences.ai.v1': { provider: 'OPENAI_API', model: 'gpt-5-mini' } });
      await chrome.storage.session.set({ 'credentials.openai.session': 'sk-synthetic_fixture_key_only' });
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      applicantProfiles.profiles[0].professional.linkedInUrl = 'https://jobs.ashbyhq.com/Fixture/apply';
      await chrome.storage.local.set({ applicantProfiles });
    })()`);
    await alchemi();
    await click('Autofill application');
    await text('The OpenAI project has insufficient quota.');
    assert.equal(await page('document.querySelector("#candidate-email").value'), 'fixture@example.test');
    assert.equal(await page('document.querySelector("#candidate-linkedin").value'), '');
    assert.equal(await page('document.querySelector("#why-alchemi").value'), '');
    await click('Autofill application');
    await text('Generating AI answers');
    assert.equal(await ui('document.getElementById("execution-report").dataset.autofillPhase'), 'GENERATING_AI_ANSWERS');
    assert.equal(await ui('Boolean(document.querySelector(\'button[aria-label="Import AI Answers"]\'))'), false);
    await fixture('standard', knownOrigin, other);
    await evaluate(worker, 'globalThis.releaseApiFixture()');
    await eventually('API response stored while the application tab is inactive', () => ui(`(async () => {
      const sessions = Object.values(await chrome.storage.session.get(null));
      return sessions.some(session => session?.request?.preferences?.provider === 'OPENAI_API' && session.status === 'review-required');
    })()`));
    assert.equal(await evaluate(other, `[...document.querySelectorAll('textarea')].every(input => !input.value.includes('A verified fixture answer'))`), true);
    await send('Page.bringToFront', {}, host);
    await text('3 generated · 0 approved');
    await click('Review Answers');
    await click('Approve and Autofill');
    await eventually('approved API batch committed to all three textareas', () => page(
      `[...document.querySelectorAll('form textarea')].every(input => input.value === 'A verified fixture answer — café.')`));
    await text('Autofill finished');
    assert.deepEqual(await page('[...document.querySelectorAll("form textarea")].map(input => input.value)'),
      Array(3).fill('A verified fixture answer — café.'));
    await click('Undo Autofill');
    await eventually('API generated answers restored', () => page('[...document.querySelectorAll("form textarea")].every(input => !input.value)'));
    assert.equal(await page('document.querySelector("form").dataset.submissions'), '0');
    assert.equal(await evaluate(worker, 'globalThis.apiFixtureCalls'), 2);
    await alchemi();
    await click('Autofill application');
    await eventually('third API call started', () => evaluate(worker, 'globalThis.apiFixtureCalls === 3'));
    await click('Cancel Generation');
    await text('Request cancelled').catch(async (error) => {
      const alerts = await ui(`[...document.querySelectorAll('[role="status"],[role="alert"]')].map(node => node.textContent)`);
      throw new Error(error.message + ': ' + JSON.stringify(alerts), { cause: error });
    });
    await eventually('worker cancelled the API request', () => evaluate(worker, 'globalThis.apiFixtureCancelled === true'));
    assert.deepEqual(await page('[...document.querySelectorAll("form textarea")].map(input => input.value)'), ['', '', '']);
    await fixture('codex-background');
    await text('Ready to draft answers');
    await click('Autofill application');
    await eventually('OpenAI API automatically wrote the general-knowledge draft', () =>
      page('document.getElementById("agent").value.includes("A verified fixture answer")'));
    await text('AI answers verified');
    assert.equal(await page('document.getElementById("optional").value'), '');
    await click('Undo Autofill');
    await eventually('automatic API draft undone', () => page('!document.getElementById("agent").value'));
    await eventually('select an optional question for an individual API draft', () => ui(`(() => {
      const field = [...document.querySelectorAll('article')].find(card => card.querySelector('h3')?.textContent === 'What is a database view?');
      const button = [...(field?.querySelectorAll('button') ?? [])].find(button => button.textContent === 'Generate AI answer');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`));
    await click('Draft this answer for review');
    await text('Review required');
    assert.equal(await page('document.getElementById("optional").value'), '');
    await eventually('only the selected optional question was drafted for review', () => ui(`(async () =>
      Object.values(await chrome.storage.session.get(null)).some(session => session?.status === 'review-required'
        && session.request.questions.length === 1 && session.request.questions[0].originalQuestion === 'What is a database view?'
        && session.reviewOnly === true))()`));
    await ui(`(async () => {
      await chrome.storage.local.set({ 'preferences.ai.v1': { provider: 'CHATGPT_ASSISTED' } });
      await chrome.storage.session.remove('credentials.openai.session');
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      applicantProfiles.profiles[0].professional.linkedInUrl = 'https://www.linkedin.com/in/ai-fixture';
      await chrome.storage.local.set({ applicantProfiles });
    })()`);
    console.log('Chrome verified the Alchemi-style assisted and intercepted API batches, quota recovery, approved DOM writes, and undo.');

    await fixture('textarea');
    await eventually('React textarea exists', () => page('Boolean(document.querySelector("#phase8-controlled"))'));
    await text('Autofill 3 fields');
    await click('Settings');
    await text('ChatGPT Assisted');
    assert.equal(await ui('document.body.innerText.includes("Mock textarea answers")'), false);
    await click('Autofill');
    await text('Autofill 3 fields');
    const localScan = await scan();
    const questionId = (result, htmlId) => result.fields.find((field) => field.htmlId === htmlId)?.id;
    const ids = Object.fromEntries(['native', 'controlled', 'offscreen', 'limited', 'sensitive', 'existing'].map((suffix) =>
      [suffix, questionId(localScan, 'phase8-' + suffix)]));
    const { requestId, questions, applicant, job } = await prepare();
    assert.equal(applicant.summary, 'I maintain an internal test harness.');
    assert.doesNotMatch(JSON.stringify(applicant), /fixture@example.test/);
    assert.equal(job.description, 'Build test tools.');
    assert.equal(questions.find((question) => question.questionId === ids.limited)?.constraints.maxlength, '35');
    assert.ok(questions.some((question) => question.questionId === ids.native && question.question.length > 8000));
    assert.ok(!questions.some((question) => question.questionId === ids.sensitive || question.questionId === ids.existing));

    const nativeClipboard = env.APPLYPILOT_TEST_REAL_CLIPBOARD === '1';
    if (nativeClipboard) await send('Emulation.setFocusEmulationEnabled', { enabled: true }, panel);
    await ui(`(() => {
      const write = navigator.clipboard.writeText.bind(navigator.clipboard);
      Object.defineProperty(navigator.clipboard, 'writeText', { value: async (prompt) => {
        if (${nativeClipboard}) await write(prompt);
        window.copiedPrompt = prompt;
      } });
    })()`);
    await click('Copy Prompt', { userGesture: nativeClipboard });
    await text('Prompt copied.');
    assert.equal(await ui('window.copiedPrompt'), await promptText());
    if (nativeClipboard) await send('Emulation.setFocusEmulationEnabled', { enabled: false }, panel);
    await click('Open ChatGPT');
    await eventually('public ChatGPT tab', async () => (await send('Target.getTargets')).targetInfos.some(({ type, url }) =>
      type === 'page' && new URL(url || 'about:blank').origin === 'https://chatgpt.com'));
    await send('Page.bringToFront', {}, host);
    await text('Waiting for a response');
    await send('Page.reload', {}, panel);
    await text('Waiting for a response');
    await click('Preview Prompt');
    assert.equal((await promptData()).requestId, requestId);
    await click('Import AI Answers');
    await paste(builtResponse('wrong-request', []));
    await text('The request ID does not match this prompt.');
    const ready = (questionId, answer) => ({ questionId, status: 'ready', answer });
    const nativeAnswer = 'I maintain an internal test harness.';
    const controlled = 'I reproduced the issue.\n\nI wrote a test to verify the fix.';
    const offscreen = 'I keep a written checklist.';
    await paste(['```json', builtResponse(requestId, [
      ready(ids.offscreen, offscreen), ready(ids.controlled, controlled), ready(ids.native, nativeAnswer),
      ready(ids.limited, 'This answer is intentionally longer than the form allows.'),
      { questionId: ids.limited, status: 'ready', answer: 'A duplicate' },
      { questionId: questionId(localScan, 'phase8-optional'), status: 'needs_information', answer: '', missingInformation: ['A relevant detail'] },
    ]), '```'].join('\n'));
    await text('This question appears more than once.');
    await text('A relevant detail');
    await text('Review required');
    await text('Autofill 3 fields');
    await click('Rescan');
    await text('3 generated · 0 approved');
    await click('Approve All Valid Answers');
    await text('Autofill 6 fields');

    const draft = `[...document.querySelectorAll('article')].find(row =>
      row.querySelector('h3')?.textContent === 'Describe a technical challenge.')`;
    const edited = 'I isolated the issue and wrote a regression test.';
    await ui(`${draft}.querySelector('details').open = true`);
    await ui(`${draft}.querySelector('textarea').id = 'edited-ai-fixture-answer'`);
    await setText('#edited-ai-fixture-answer', edited);
    await text('Autofill 5 fields');
    await ui(`[...${draft}.querySelectorAll('button')].find(button => button.textContent === 'Approve answer').click()`);
    await text('Autofill 6 fields');
    await send('Page.reload', {}, panel);
    await text('Autofill 6 fields');
    await text('3 generated · 3 approved');
    const trackedAi = await eventually('AI request and approval summaries', async () => (await applicationRows()).find((item) =>
      item.title === 'Fixture Engineer' && item.answers.some((answer) =>
        answer.requestId === requestId && answer.approved.length === 3))).catch(async (error) => {
      const records = (await applicationRows()).map(({ identity, answers, events }) => ({
        platform: identity.platform, answers: answers.map(({ requestId: id, generated, approved }) => ({ current: id === requestId, generated, approved: approved.length })),
        events: events.map(({ type }) => type),
      }));
      throw new Error(error.message + ': ' + JSON.stringify(records), { cause: error });
    });
    assert.equal(trackedAi.answers.find((answer) => answer.requestId === requestId).generated, 3);
    await fillThenUndo('local AI fixture', { '#phase8-first': 'Fixture', '#phase8-last': 'Applicant', '#phase8-email': 'fixture@example.test',
      '#phase8-native': nativeAnswer, '#phase8-controlled': edited, '#phase8-offscreen': offscreen }, async () => {
      await page('document.querySelector("#phase8-rerender").click()');
      await eventually('React keeps approved AI text after rerender', () =>
        page(`document.querySelector('#phase8-react-state').textContent === ${JSON.stringify(edited)} &&
          document.querySelector('#phase8-controlled').value === ${JSON.stringify(edited)}`));
      assert.equal(await page('document.querySelector("form").dataset.submissions'), '0');
      assert.equal(await page('document.querySelector("#phase8-existing").value'), 'Entered on the website');
    });
    assert.equal(await page('document.querySelector("#phase8-react-state").textContent'), '');
    await eventually('save an approved AI answer', () => ui(`(() => {
      const row = ${draft};
      const select = [...row?.querySelectorAll('select') ?? []].find((item) => item.querySelector('option[value="PROFILE_SPECIFIC"]'));
      const save = [...row?.querySelectorAll('button') ?? []].find((button) => button.textContent === 'Save approved AI answer');
      if (!select || !save || save.disabled) return false;
      row.querySelector('details').open = true;
      select.value = 'PROFILE_SPECIFIC';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`));
    await ui(`[...${draft}.querySelectorAll('button')].find((button) => button.textContent === 'Save approved AI answer').click()`);
    await text('Answer saved to the active profile.');
    await click('Regenerate Selected');
    const regenerated = await promptData();
    assert.notEqual(regenerated.requestId, requestId);
    await click('Import AI Answers');
    await paste(builtResponse(requestId, [ready(ids.native, nativeAnswer)]));
    await text('The request ID does not match this prompt.');
    await click('Cancel Generation');
    await text('Request cancelled');
    console.log('Chrome local fixture verified prompt copying, ChatGPT navigation, request restoration, validation, editing, mixed fill and undo.');

    const examples = [
      { site: 'Greenhouse', name: 'greenhouse-scan-contract', origin: greenhouseOrigin, question: 'project',
        inputs: { '#first_name': 'Fixture', '#last_name': 'Applicant', '#email': 'fixture@example.test' } },
      { site: 'Lever', name: null, origin: knownOrigin, question: 'comments',
        inputs: { '#full-name': 'Fixture Applicant', '#email': 'fixture@example.test', '#linkedin': 'https://www.linkedin.com/in/ai-fixture' } },
      { site: 'Ashby', name: 'ashby-fields', origin: ashbyOrigin, question: 'registered-agent',
        inputs: { '#applicant-name': 'Fixture Applicant', '#applicant-email': 'fixture@example.test', '#applicant-linkedin': 'https://www.linkedin.com/in/ai-fixture' } },
    ];
    for (const { site, name, origin, question, inputs } of examples) {
      if (name) await fixture(name, origin);
      else await send('Page.navigate', { url: origin + leverPosting + '/apply' }, host);
      await eventually(site + ' form', () => page(`Boolean(document.getElementById(${JSON.stringify(question)}))`));
      const scanResult = await eventually(site + ' scan', async () => {
        const current = (await command('latest')).state?.latest;
        return current && questionId(current, question) && current;
      });
      const batch = await prepare();
      assert.equal(batch.job.platform, site.toLowerCase());
      if (site === 'Greenhouse') assert.equal(batch.job.companyDescription, 'Builds developer tools.');
      await click('Import AI Answers');
      const answer = site === 'Ashby' ? 'A registered agent receives legal documents for a business.' : nativeAnswer;
      await paste(builtResponse(batch.requestId, [ready(questionId(scanResult, question), answer)]));
      await text('Review required');
      await click('Approve All Valid Answers');
      await fillThenUndo(site, { ...inputs, ['#' + question]: answer });
      console.log('Chrome ' + site + ' fixture verified approved AI and profile autofill, verification and undo.');
    }
    await click('Profiles');
    const library = `document.querySelector('details[aria-label="Saved answer library"]')`;
    await eventually('saved answer library', () => ui(`(() => {
      const library = ${library};
      if (!library) return false;
      library.open = true;
      return library.textContent.includes('Describe a technical challenge.');
    })()`)).catch(async (error) => {
      const controls = await ui(`({ selected: document.querySelector('[aria-current=page]')?.textContent,
        headings: [...document.querySelectorAll('h1,h2,summary,[role=alert]')].map((item) => item.textContent.slice(0, 160)).slice(0, 30),
        library: (${library})?.textContent.slice(-600) })`);
      const stored = await ui(`(async () => {
        const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
        return applicantProfiles?.profiles[0]?.savedAnswers?.map(({ question, library }) => [question.slice(0, 150), library?.source]);
      })()`);
      throw new Error(error.message + ': ' + JSON.stringify({ controls, stored }), { cause: error });
    });
    const addAnswer = async (question, answer, company) => {
      await click('Add answer');
      await ui(`(() => {
        const form = (${library}).querySelector('form');
        const [input, body] = [form.querySelector('input[required]'), form.querySelector('textarea[required]')];
        for (const [element, value] of [[input, ${JSON.stringify(question)}], [body, ${JSON.stringify(answer)}]]) {
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
          element.dispatchEvent(new Event('input', { bubbles: true }));
        }
      })()`);
      if (company) {
        await ui(`(() => {
          const scope = (${library}).querySelector('form select');
          scope.value = 'COMPANY_SPECIFIC'; scope.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await ui(`(() => {
          const employer = [...(${library}).querySelectorAll('form label')].find((label) => label.textContent === 'Employer');
          const input = document.getElementById(employer.htmlFor);
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(company)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
      }
      await click('Save library answer');
      await eventually('new answer in library', () => ui(`(() => {
        const row = [...(${library}).querySelectorAll('li > details')].find((item) => item.firstElementChild.textContent === ${JSON.stringify(question)});
        const button = [...(row?.querySelectorAll('button') ?? [])].find((item) => item.textContent === 'Review and approve reuse');
        if (!button || button.matches(':disabled')) return false;
        row.open = true; button.click(); return true;
      })()`));
      await text('Answer reviewed and enabled for future reuse.');
    };
    await addAnswer('What is a deadlock.', 'A circular wait prevents competing processes from continuing.');
    await addAnswer('Describe your React and TypeScript experience on frontend projects.', 'I wrote React components with TypeScript.');
    await addAnswer('Why do you want to work at our company?', 'I admire Fixture Labs and its product.', 'Fixture Labs');
    await click('Settings');
    for (const label of ['Automatically reuse approved exact matches', 'Automatically reuse approved normalized matches']) {
      await eventually(label, () => ui(`(() => {
        const setting = [...document.querySelectorAll('label')].find((item) => item.textContent === ${JSON.stringify(label)})?.querySelector('input');
        if (!setting || setting.matches(':disabled')) return false;
        if (!setting.checked) setting.click();
        return setting.checked;
      })()`));
    }
    await click('Autofill');
    await fixture('saved-answers');
    await text('Application detected');
    await text('Saved answer · Exact match');
    await text('Saved answer · Normalized match');
    await click('Generate AI Answers');
    const fallback = await promptData();
    assert.ok(fallback.questions.some(({ question }) => question.includes('team frontend projects')));
    assert.ok(!fallback.questions.some(({ question }) => /technical challenge|deadlock|Additional information/.test(question)));
    assert.equal(fallback.applicant.savedAnswers, undefined);
    await click('Cancel Generation');
    await eventually('select a similar match', () => ui(`(() => {
      const row = [...document.querySelectorAll('article')].find((item) => item.querySelector('h3')?.textContent.includes('team frontend projects'));
      const button = [...row?.querySelectorAll('button') ?? []].find((item) => item.textContent === 'Use saved answer');
      if (!button) return false;
      for (const details of row.querySelectorAll('details')) details.open = true;
      button.click();
      return true;
    })()`));
    await text('Saved answer · Similar question');
    await eventually('approve the selected similar answer', () => ui(`(() => {
      const row = [...document.querySelectorAll('article')].find((item) => item.querySelector('h3')?.textContent.includes('team frontend projects'));
      const button = [...row?.querySelectorAll('button') ?? []].find((item) => item.textContent === 'Approve answer');
      if (!button) return false; button.click(); return true;
    })()`));
    await fillThenUndo('saved library fixture', {
      '#library-first': 'Fixture', '#library-last': 'Applicant', '#library-email': 'fixture@example.test',
      '#library-exact': edited, '#library-normalized': 'A circular wait prevents competing processes from continuing.',
      '#library-similar': 'I wrote React components with TypeScript.',
    }, async () => {
      assert.deepEqual(await page(`['#library-company','#library-existing'].map(id => document.querySelector(id).value)`), ['', 'Website draft']);
      assert.equal(await page('document.querySelector("form").dataset.submissions'), '0');
      await eventually('verified reuse counts once per field', () => ui(`(async () => {
        const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
        return applicantProfiles.profiles[0].savedAnswers.filter((answer) => answer.library.usageCount === 1).length === 3;
      })()`));
      const trackedReuse = await eventually('three tracked saved answer references', async () => (await applicationRows()).find((item) =>
        item.company === 'Library Fixture Labs' && item.executions.some((execution) => execution.saved.length === 3)));
      assert.equal(trackedReuse.submittedAt, undefined);
    });
    const owner = await ui(`(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      const original = applicantProfiles.activeProfileId;
      const id = crypto.randomUUID(), now = new Date().toISOString();
      applicantProfiles.profiles.push({ id, name: 'Second library applicant', createdAt: now, updatedAt: now,
        personal: { legalFirstName: 'Second', legalLastName: 'Applicant', email: 'second@example.test' } });
      applicantProfiles.activeProfileId = id;
      await chrome.storage.local.set({ applicantProfiles });
      return original;
    })()`);
    await eventually('active applicant switch prevents cross-profile matches', () => ui(`document.querySelector('h1')?.textContent === 'Autofill' &&
      document.body.innerText.includes('Second library applicant') && !document.body.innerText.includes('Saved answer · Exact match') &&
      !document.body.innerText.includes('Saved answer · Normalized match')`));
    await ui(`(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      applicantProfiles.activeProfileId = ${JSON.stringify(owner)};
      await chrome.storage.local.set({ applicantProfiles });
    })()`);
    await text('Saved answer · Exact match');
    const alternateResume = join(root, 'revised-resume.txt');
    await writeFile(alternateResume, 'Summary\nI maintain browser automation for synthetic fixtures.');
    await click('Resumes');
    const inputSelector = 'input[aria-label="Choose resume or cover letter"]';
    await eventually('resume library for saved answer owner', () => ui(`Boolean(document.querySelector(${JSON.stringify(inputSelector + ':enabled')}))`));
    const { root: { nodeId } } = await send('DOM.getDocument', {}, panel);
    const fileInput = await send('DOM.querySelector', { nodeId, selector: inputSelector }, panel);
    assert.ok(fileInput.nodeId);
    await send('DOM.setFileInputFiles', { files: [alternateResume], nodeId: fileInput.nodeId }, panel);
    await text('Document saved.');
    await click('Autofill');
    await text('Saved answer · Normalized match');
    await eventually('resume change invalidates the saved experience answer', () => ui(`(() => {
      const row = [...document.querySelectorAll('article')].find((item) => item.querySelector('h3')?.textContent.includes('technical challenge'));
      return row?.textContent.includes('The applicant profile or active resume changed.') && !row.querySelector('input[type=checkbox]');
    })()`));
    await closeChrome();
    await launchChrome();
    assert.equal((await send('Extensions.loadUnpacked', { path: extension })).id, id);
    const reopened = await attach();
    await send('Page.navigate', { url: 'chrome-extension://' + id + '/sidepanel.html' }, reopened);
    await eventually('saved answers persisted after Chrome restart', () => evaluate(reopened, `(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      return applicantProfiles?.profiles[0]?.savedAnswers?.length === 4;
    })()`));
    console.log('Chrome saved answer fixture verified AI and manual saves, exact and normalized reuse, similar approval, company and profile isolation, resume invalidation, fallback, usage, Undo and restart.');
    assert.deepEqual(runtimeErrors, []);
    return;
  }
  if (nativePanel) {
    await ui(`(async () => {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id, profiles: [
        { id, name: 'Native panel fixture', createdAt: now, updatedAt: now,
          personal: { legalFirstName: 'Fixture', legalLastName: 'Applicant', email: 'native@example.test' } },
      ] } });
    })()`);
    await send('Page.navigate', { url: greenhouseOrigin + '/fixture/jobs/603' }, host);
    await eventually('three-field fixture', () => page('document.querySelectorAll("form input").length === 3'));
    const hostUrl = await page('document.URL');
    const hostTab = (await send('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos.find(({ url }) => url === hostUrl);
    const panelTarget = (await send('Target.getTargetInfo', {}, panel)).targetInfo.targetId;
    await evaluate(workerSession, `(() => {
      globalThis.nativeRequests = [];
      chrome.runtime.onMessage.addListener((message, sender) => {
        if (message?.type === 'applypilot/execution-request') nativeRequests.push({
          action: message.action, browserDocumentId: typeof sender.documentId === 'string',
        });
      });
    })()`);
    await send('Extensions.triggerAction', { id, targetId: hostTab.targetId });
    const findNative = (previous) => eventually('native side panel', async () =>
      (await send('Target.getTargets', { filter: [{}] })).targetInfos.find(({ targetId, type, url }) =>
        targetId !== panelTarget && targetId !== previous && type === 'page' && url === 'chrome-extension://' + id + '/sidepanel.html'));
    const target = await findNative();
    const attachNative = async (targetId) => {
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Runtime.enable', {}, sessionId);
      return sessionId;
    };
    let sessionId = await attachNative(target.targetId);
    const native = (expression) => evaluate(sessionId, expression);
    const clickNative = (label) => native(`[...document.querySelectorAll('button:enabled')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
    const nativeValues = () => page(`['first_name', 'last_name', 'email'].map(id => document.getElementById(id).value)`);
    const nativeAnswers = ['Fixture', 'Applicant', 'native@example.test'];
    await eventually('native panel automatically proposes all three fields', () =>
      native(`document.querySelector('[aria-label="Autofill application"]:enabled')?.textContent === 'Autofill 3 fields'`));
    assert.equal(await native(`document.querySelector('[aria-label="Advanced diagnostics"]').open`), false);
    for (const width of [320, 360, 400, 480, 600]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 520, deviceScaleFactor: 1, mobile: false }, sessionId);
      const bounds = await native(`(() => {
        const rect = document.querySelector('[aria-label="Autofill actions"]').getBoundingClientRect();
        return { width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth, stickyVisible: rect.top >= 0 && rect.bottom <= innerHeight + 1 };
      })()`);
      assert.deepEqual(bounds, { width, overflow: false, stickyVisible: true });
    }
    const before = await scan();
    await page('document.querySelector("#first_name").classList.add("cosmetic-fixture-style")');
    await delay(450);
    assert.equal((await command('latest')).state.latest.id, before.id);
    await page(`document.querySelector('#application-form').insertAdjacentHTML('beforeend',
      '<label>Conditional fixture question<input name="conditional_fixture" required></label>')`);
    await eventually('new question appears without manual analysis', () =>
      native(`[...document.querySelectorAll("article h3")].some(node => node.textContent === "Conditional fixture question")`));
    assert.notEqual((await command('latest')).state.latest.id, before.id);
    assert.deepEqual(await page(`['first_name', 'last_name', 'email'].map(id => document.getElementById(id).value)`), ['', '', '']);
    if (transportTest === 'timeout' || transportTest === 'timeout-reload') {
      // Simulate exactly one missing content reply. Freezing the active tab through
      // DevTools also changes Chrome visibility, which made this test timing-dependent.
      await evaluate(workerSession, `(() => {
        const original = chrome.tabs.sendMessage;
        chrome.tabs.sendMessage = function (...args) {
          const message = args[1];
          if (message?.type === 'applypilot/execution-command' && message.action === 'begin') {
            chrome.tabs.sendMessage = original;
            return new Promise(() => {});
          }
          return original.apply(this, args);
        };
      })()`);
      await clickNative('Autofill 3 fields');
      await eventually('specific content timeout', () => native(`[...document.querySelectorAll('button:enabled')].some(button => button.textContent === 'Recheck form')`), 100);
      assert.equal(await native(`document.querySelector('[aria-label="Autofill application"]:enabled')`), null);
      await native(`document.querySelector('[aria-label="Advanced diagnostics"]').open = true; true`);
      const diagnostics = await native(`document.querySelector('[aria-labelledby="execution-details"]').innerText`);
      assert.match(diagnostics, /CONTENT_TIMEOUT/);
      assert.match(diagnostics, /CONTENT_DISPATCHED/);
      assert.match(diagnostics, /Content acknowledged\s+Unconfirmed/);
      assert.match(diagnostics, /Handler started\s+Unconfirmed/);
      assert.doesNotMatch(diagnostics, /native@example.test/);
      if (env.APPLYPILOT_TEST_DEV_BUILD === '1') {
        const request = transportTrace.find(({ stage, code }) => stage === 'TRANSPORT_FAILURE' && code === 'CONTENT_TIMEOUT');
        assert.ok(request);
        assert.ok(transportTrace.some(({ requestId, stage }) => requestId === request.requestId && stage === 'WORKER_RECEIVED'));
        assert.ok(!transportTrace.some(({ requestId, stage }) => requestId === request.requestId && stage === 'HANDLER_STARTED'));
      }
      assert.deepEqual(await nativeValues(), ['', '', '']);
      await clickNative('Recheck form');
      await eventually('fresh analysis allows the three remaining writes', () =>
        native(`document.querySelector('[aria-label="Autofill application"]:enabled')?.textContent === 'Autofill 3 fields'`));
    }
    await clickNative('Autofill 3 fields');
    try {
      await eventually('native panel verified autofill', () => native(`document.querySelector('#execution-report')?.textContent === 'Autofill finished'`));
    } catch (error) {
      throw new Error(JSON.stringify({ outcome: await native(`document.querySelector('[aria-label="Autofill actions"]').innerText`),
        visibility: await page('document.visibilityState'), trace: transportTrace.slice(-22) }), { cause: error });
    }
    assert.deepEqual(await nativeValues(), nativeAnswers);
    assert.match(await native(`document.querySelector('[aria-label="Autofill actions"]').innerText`), /3 filled/);
    await native(`[...document.querySelectorAll('button')].find(button => button.textContent === 'Undo Autofill').click()`);
    await eventually('native panel verified undo', () => native(`document.querySelector('#execution-report')?.textContent === 'Undo finished'`));
    assert.deepEqual(await page(`['first_name', 'last_name', 'email'].map(id => document.getElementById(id).value)`), ['', '', '']);
    assert.equal(await page('document.querySelector("button[type=submit]")'), null);
    console.log('Native Chrome panel passed automatic analysis, revision handling, five widths, three verified fills, and undo.',
      await evaluate(workerSession, 'nativeRequests'));
    if (transportTest === 'timeout-reload') {
      await evaluate(workerSession, 'setTimeout(() => chrome.runtime.reload(), 25)');
      await eventually('old extension worker exits', async () =>
        !(await send('Target.getTargets')).targetInfos.some(({ targetId }) => targetId === worker.targetId));
      // Re-register the disposable CDP-loaded build after runtime.reload.
      assert.equal((await send('Extensions.loadUnpacked', { path: extension })).id, id);
      await eventually('toolbar action registered after extension reload', async () => {
        try {
          await send('Extensions.triggerAction', { id, targetId: hostTab.targetId });
          return true;
        } catch (error) {
          if (/No action found/.test(error.message)) return false;
          throw error;
        }
      });
      const reopened = await findNative(target.targetId);
      sessionId = await attachNative(reopened.targetId);
      await eventually('reopened panel reconnects to existing document', () =>
        native(`document.querySelector('[aria-label="Autofill application"]:enabled')?.textContent === 'Autofill 3 fields'`));
      await clickNative('Autofill 3 fields');
      await eventually('verified fill after extension reload', () => native(`document.querySelector('#execution-report')?.textContent === 'Autofill finished'`));
      assert.deepEqual(await nativeValues(), nativeAnswers);
      await send('Page.reload', {}, host);
      await eventually('new document automatically analyzed', () =>
        native(`document.querySelector('[aria-label="Autofill application"]:enabled')?.textContent === 'Autofill 3 fields'`));
      assert.deepEqual(await nativeValues(), ['', '', '']);
      await clickNative('Autofill 3 fields');
      await eventually('verified fill after website reload', () => native(`document.querySelector('#execution-report')?.textContent === 'Autofill finished'`));
      assert.deepEqual(await nativeValues(), nativeAnswers);
      console.log('Native Chrome panel passed timeout recovery, extension reload, panel reopening, and website reload.', nativeAnswers);
    }
    return;
  }
  const snapshot = () => page('[...document.querySelectorAll("input,select,textarea,[contenteditable]")].map(e=>[e.value,e.checked,e.selectedIndex,e.isContentEditable?e.textContent:null])');
  const values = await snapshot();
  await click('Scan Page');
  await text('Application detected');
  await text('Fixture Engineer');
  await text('Contact email');
  assert.equal(await ui('document.querySelector(\'details[aria-label="Advanced diagnostics"]\').open'), false);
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
  const inspected = await ui(`JSON.parse([...document.querySelectorAll("article")].find(item => item.querySelector("h3")?.textContent === "First name").querySelector("pre").textContent)`);
  assert.equal(inspected.tagName, 'input');
  assert.equal(inspected.label, 'First name');
  assert.equal(inspected.locators[0].selector, '#first');
  await ui(`[...document.querySelectorAll("article")].find(item => item.querySelector("h3")?.textContent === "First name").querySelector("button").click()`);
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
  await text('Ready to scan');
  assert.equal((await command('latest')).state.latest, null);

  await fixture('conditional');
  await click('Scan Page');
  await analyzed();
  await page('document.querySelector("#conditions").click()');
  await text('Conditional question');
  await click('Rescan');
  await text('Conditional question');

  for (const name of ['greenhouse', 'lever', 'ashby', 'workday']) {
    await fixture(name, name === 'greenhouse' ? legacyGreenhouseOrigin : fixtureOrigin);
    const result = await scan();
    assert.equal(result.platform.id, name);
    assert.equal(result.application.status, 'detected');
    if (name === 'greenhouse') assert.equal(result.adapter.layout, 'legacy-application');
    if (name === 'workday') assert.equal(result.sections.filter(({ label }) => label === 'Work Experience').length, 2);
  }
  await fixture('custom');
  const custom = await scan();
  assert.equal(custom.fields.find(({ label }) => label === 'Preferred office').optionsStatus, 'deferred');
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
  await fixture('textarea', knownOrigin);
  const phase8 = await eventually('automatic textarea scan', async () => {
    const current = (await command('latest')).state?.latest;
    return current?.fields.some(({ htmlId }) => htmlId === 'phase8-controlled') && current;
  });
  const textareaField = (id) => phase8.fields.find(({ htmlId }) => htmlId === 'phase8-' + id);
  assert.equal(textareaField('native').type, 'textarea');
  assert.equal(textareaField('native').required, true);
  assert.ok(textareaField('native').question.length > 8000 && textareaField('native').question.endsWith('Keep this final instruction.'));
  assert.equal(textareaField('optional').required, false);
  assert.equal(textareaField('offscreen').visibility, 'offscreen');
  assert.equal(textareaField('disabled').interactable, false);
  assert.equal(textareaField('plain').multiline, true);
  assert.equal(textareaField('rich').type, 'unsupported');
  assert.notEqual(textareaField('frame-answer').frameId, 'main');
  assert.equal(textareaField('existing').hasValue, true);
  assert.deepEqual(textareaField('limited').constraints, { minlength: '4', maxlength: '35', maxwords: '5' });
  assert.equal(phase8.jobContext.description.value, 'Build test tools.');
  assert.equal(phase8.job.description, undefined);
  const changeAnswer = (label, answer) => eventually('edit ' + label, () => card(label, `(card) => {
    card.querySelector('details').open = true;
    const text = card.querySelector('textarea');
    if (!text || text.matches(':disabled')) return false;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(text, ${JSON.stringify(answer)});
    text.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }`));
  const answerAction = (label, action) => eventually(action + ' for ' + label, () => card(label, `(card) => {
    const button = [...card.querySelectorAll('button')].find((item) => item.textContent === ${JSON.stringify(action)} && !item.matches(':disabled'));
    if (!button) return false;
    button.click();
    return true;
  }`));
  const technical = 'Describe a technical challenge.';
  const project = 'Project experience';
  const multiline = 'I tested the API — café and 日本語.\n\nI documented https://example.test/a?x=1&b=2.';
  await changeAnswer(technical, 'Draft for review');
  await answerAction(technical, 'Approve answer');
  await changeAnswer(technical, multiline);
  assert.equal(await card(technical, '(card) => !card.textContent.includes("Fill this field")'), true);
  assert.equal(await page('document.querySelector("#phase8-controlled").value'), '');
  await page('document.querySelector("#phase8-rerender").click()');
  await eventually('replacement retains question identity', async () => {
    const current = (await command('latest')).state?.latest;
    return current?.id !== phase8.id && current?.fields.find(({ htmlId }) => htmlId === 'phase8-controlled')?.id === textareaField('controlled').id;
  });
  await send('Page.reload', {}, panel);
  await eventually('draft survives panel reopening', () => card(technical, `(card) => card.querySelector('textarea')?.value === ${JSON.stringify(multiline)}`));
  await answerAction(technical, 'Approve answer');
  await answerAction(technical, 'Fill this field');
  await eventually('individual textarea verified', () => page(`document.querySelector('#phase8-controlled').value === ${JSON.stringify(multiline)}
    && document.querySelector('#phase8-react-state').textContent === ${JSON.stringify(multiline)}`));
  await text('1 filled');
  await page('document.querySelector("#phase8-rerender").click()');
  await eventually('React controls keep their verified answer', () => page(`document.querySelector('#phase8-controlled').value === ${JSON.stringify(multiline)}`));
  await click('Undo Autofill');
  await eventually('individual textarea restored after rerender', () => page('document.querySelector("#phase8-controlled").value === "" && document.querySelector("#phase8-react-state").textContent === ""'));
  await changeAnswer('What motivates you?', 'This has far too many words here');
  await eventually('word limit warning', () => card('What motivates you?', '(card) => card.textContent.includes("Use at most 5 words.")'));
  await changeAnswer('What motivates you?', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJK');
  await eventually('character limit warning', () => card('What motivates you?', '(card) => card.textContent.includes("Use at most 35 characters.")'));
  await changeAnswer(project, multiline);
  assert.equal(await card(project, '(card) => card.textContent.includes("Keep this final instruction.")'), true);
  await answerAction(project, 'Approve answer');
  await changeAnswer('How do you approach planning?', 'I start with a short checklist.');
  await answerAction('How do you approach planning?', 'Approve answer');
  assert.equal(await card('What is your sexual orientation?', '(card) => card.textContent.includes("Manual only") && !card.querySelector("textarea")'), true);
  await changeAnswer('Additional information', 'Deselect this optional answer.');
  await answerAction('Additional information', 'Approve answer');
  await eventually('deselect optional answer', () => card('Additional information', `(card) => {
    const input = card.querySelector('input[type="checkbox"]');
    if (!input?.checked) return false;
    input.click();
    return true;
  }`));
  await click('Autofill application');
  await eventually('mixed profile and textarea execution', () => page(`document.querySelector('#phase8-native').value === ${JSON.stringify(multiline)}
    && document.querySelector('#phase8-method').value === 'I start with a short checklist.'
    && document.querySelector('#phase8-first').value === 'Fixture Alpha'
    && document.querySelector('#phase8-last').value === 'Candidate' && document.querySelector('#phase8-email').value === 'candidate@example.test'`));
  assert.deepEqual(await page(`['optional','existing','disabled','sensitive','limited'].map(key => document.querySelector('#phase8-' + key).value)`),
    ['', 'Entered on the website', '', '', '']);
  await text('Autofill finished');
  await text('0 required remaining');
  await answerAction(project, 'Save answer');
  await text('Answer saved to the active profile.');
  await click('Undo Autofill');
  await eventually('mixed textarea and profile undo', () => page(`['native','method','controlled','first','last','email'].every(key => !document.querySelector('#phase8-' + key).value)`));
  assert.equal(await page('document.querySelector("form").dataset.submissions'), '0');
  await answerAction(project, 'Reset override');
  await eventually('saved answer requires review', () => card(project, '(card) => card.textContent.includes("Saved answer") && card.textContent.includes("Approve answer")'));
  await answerAction(project, 'Approve answer');
  await answerAction(project, 'Fill this field');
  await eventually('saved answer last used', () => ui(`(async () => (await chrome.storage.local.get('applicantProfiles')).applicantProfiles.profiles[0].savedAnswers.some(answer => Boolean(answer.lastUsedAt)))()`));
  await changeAnswer('Plain multiline textbox', multiline);
  await answerAction('Plain multiline textbox', 'Approve answer');
  await answerAction('Plain multiline textbox', 'Fill this field');
  await eventually('plain contenteditable verified', () => page(`document.querySelector('#phase8-plain').innerText === ${JSON.stringify(multiline)}`));
  await click('Undo Autofill');
  await eventually('plain contenteditable restored', () => page('document.querySelector("#phase8-plain").innerText === ""'));
  await changeAnswer('Frame application question', multiline);
  await answerAction('Frame application question', 'Approve answer');
  await answerAction('Frame application question', 'Fill this field');
  const embeddedValue = 'document.querySelector("#phase8-frame").contentDocument.querySelector("textarea").value';
  await eventually('same-origin frame textarea verified', () => page(embeddedValue + ' === ' + JSON.stringify(multiline)));
  await click('Undo Autofill');
  await eventually('same-origin frame textarea restored', () => page(embeddedValue + ' === ""'));
  await eventually('textarea replacement opt-in', () => card('Existing statement', `(card) => {
    const input = card.querySelector('details input[type="checkbox"]');
    if (!input || input.matches(':disabled')) return false;
    input.click();
    return true;
  }`));
  await changeAnswer('Existing statement', multiline);
  await answerAction('Existing statement', 'Approve answer');
  await answerAction('Existing statement', 'Fill this field');
  await eventually('existing textarea replaced after approval', () => page(`document.querySelector('#phase8-existing').value === ${JSON.stringify(multiline)}`));
  await click('Undo Autofill');
  await eventually('existing textarea restored', () => page('document.querySelector("#phase8-existing").value === "Entered on the website"'));
  await answerAction('Existing statement', 'Approve answer');
  await answerAction('Existing statement', 'Fill this field');
  await eventually('existing textarea replaced again', () => page(`document.querySelector('#phase8-existing').value === ${JSON.stringify(multiline)}`));
  await text('Autofill finished');
  await page('document.querySelector("#phase8-existing").value = "Applicant edit after fill"');
  await click('Undo Autofill');
  await eventually('textarea undo reports the edit conflict', () => ui('document.body.textContent.includes("The field changed after autofill")'));
  assert.equal(await page('document.querySelector("#phase8-existing").value'), 'Applicant edit after fill');
  console.log('Chrome textarea fixture passed automatic detection, approval, individual and mixed fills, controlled rerender, limits, save, and undo.');
  const misfiledUrl = 'https://job-boards.greenhouse.io/fixture/jobs/1234';
  await ui(`(async () => {
    const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
    const active = applicantProfiles.profiles.find(profile => profile.id === applicantProfiles.activeProfileId);
    active.professional.linkedInUrl = ${JSON.stringify(misfiledUrl)};
    active.updatedAt = new Date().toISOString();
    await chrome.storage.local.set({ applicantProfiles });
  })()`);
  await fixture('ashby-fields', ashbyOrigin);
  const ashbyScan = await scan();
  assert.equal(ashbyScan.platform.id, 'ashby');
  assert.equal(ashbyScan.adapter.id, 'generic');
  assert.equal(ashbyScan.fields.find(({ type }) => type === 'combobox').label, 'Location');
  assert.equal(ashbyScan.fields.find(({ type }) => type === 'combobox').required, true);
  assert.equal(ashbyScan.fields.find(({ htmlId }) => htmlId === 'registered-agent').constraints.maxsentences, '2');
  await proposal('Name', 'Fixture Alpha Candidate');
  await eventually('invalid LinkedIn proposal', () => card('LinkedIn Profile',
    '(card) => card.textContent.includes("This points to a job application") && !card.textContent.includes("Include in autofill")'));
  await eventually('Ashby autofill count matches selected fields and excludes optional AI drafts', () => ui(`
    document.querySelector('[aria-label="Autofill summary"]')?.textContent === 'Detected6Selected to fill2Filled0Required AI drafts1'
      && document.querySelector('button[aria-label="Autofill application"]')?.textContent === 'Autofill 2 fields'
  `));
  await ui(`chrome.storage.local.set({ 'preferences.ai.v1': { provider: 'CODEX_LOCAL' } })`);
  await text('Pair the Codex bridge in Settings');
  await eventually('optional Ashby question opens the Codex draft controls', () => card('Describe a project you delivered.', `card => {
    const button = [...card.querySelectorAll('button')].find(button => button.textContent === 'Generate AI answer');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  }`));
  await eventually('optional draft waits for Codex pairing', () => ui(`
    [...document.querySelectorAll('button')].some(button => button.textContent === 'Draft this answer for review' && button.disabled)
  `));
  await ui(`chrome.storage.local.set({ 'preferences.ai.v1': { provider: 'CHATGPT_ASSISTED' } })`);
  await eventually('ChatGPT provider restored', () => ui(`
    document.querySelector('[aria-labelledby="ai-answers-heading"] span')?.textContent === 'ChatGPT'
  `));
  await click('Autofill application');
  await text('Waiting for ChatGPT transfer');
  const ashbyPrompt = await eventually('Ashby batch prompt', readPrompt);
  assert.deepEqual(JSON.parse(ashbyPrompt.slice(ashbyPrompt.indexOf('\n\n{') + 2)).questions.map(({ question }) => question),
    ['What is a registered agent and why is it important?']);
  assert.deepEqual(await page(`['#applicant-name','#applicant-email','#applicant-linkedin'].map(id => document.querySelector(id).value)`),
    ['Fixture Alpha Candidate', 'candidate@example.test', '']);
  await click('Undo Autofill');
  await eventually('profile values restored', () => page('!document.querySelector("#applicant-name").value && !document.querySelector("#applicant-email").value'));
  const registeredAgent = 'What is a registered agent and why is it important?';
  const goodAnswer = 'A registered agent receives legal documents. This gives the business a reliable point of contact.';
  await changeAnswer(registeredAgent, 'First sentence. Second sentence. Third sentence.');
  await eventually('explicit sentence limit', () => card(registeredAgent,
    '(card) => card.textContent.includes("Use at most 2 sentences.") && ![...card.querySelectorAll("button")].some(button => button.textContent === "Approve answer")'));
  await changeAnswer(registeredAgent, goodAnswer);
  await answerAction(registeredAgent, 'Approve answer');
  await changeAnswer('Describe a project you delivered.', 'I delivered a synthetic reporting tool.');
  await answerAction('Describe a project you delivered.', 'Approve answer');
  const validLinkedIn = 'https://www.linkedin.com/in/fixture-alpha';
  await changeAnswer('LinkedIn Profile', validLinkedIn);
  await answerAction('LinkedIn Profile', 'Confirm proposal');
  await click('Autofill application');
  await text('Autofill finished');
  assert.deepEqual(await page(`['#applicant-linkedin','#registered-agent','#applicant-project'].map(id => document.querySelector(id).value)`),
    [validLinkedIn, goodAnswer, 'I delivered a synthetic reporting tool.']);
  assert.equal(await page('document.body.dataset.submitted === undefined'), true);
  assert.equal(await ui(`(async () => { const {applicantProfiles} = await chrome.storage.local.get('applicantProfiles');
    return applicantProfiles.profiles.find(profile => profile.id === applicantProfiles.activeProfileId).professional.linkedInUrl; })()`), misfiledUrl);
  await click('Undo Autofill');
  await eventually('Ashby-style controls restored', () => page(`['#applicant-name','#applicant-email','#applicant-linkedin','#registered-agent','#applicant-project']
    .every(id => !document.querySelector(id).value)`));
  await fixture('greenhouse-scan-contract', greenhouseOrigin);
  const automaticContractScan = await eventually('automatic Greenhouse contract scan', async () => {
    const response = await command('latest');
    return response.state?.auto && response.state.latest?.jobContext?.description && response.state.latest;
  });
  assert.equal(automaticContractScan.adapter.id, 'greenhouse');
  assert.equal(automaticContractScan.job.description, undefined);
  assert.equal(automaticContractScan.jobContext.description.value, 'Build and maintain internal tools.');
  assert.equal(automaticContractScan.counts.total, 4);
  await analyzed();
  assert.equal(await card('Describe a project you owned. Include the problem, the decisions you made, and the results.',
    '(card) => Boolean(card.querySelector("textarea"))'), true);
  await click('Scan Page');
  await eventually('manual Greenhouse contract scan', async () => {
    const { state } = await command('latest');
    return state?.latest?.id !== automaticContractScan.id && state?.latest?.jobContext?.description;
  });
  await send('Page.reload', {}, host);
  await eventually('fresh Greenhouse content session after reload', async () => {
    const { state } = await command('latest');
    return state?.auto && state.latest?.jobContext?.description &&
      state.latest.fields[0]?.id !== automaticContractScan.fields[0]?.id;
  });
  await analyzed();
  await fixture('analysis');
  await click('Scan Page');
  await analyzed();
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
    return /\d+% confidence/.test(card.textContent);
  }`), true);
  assert.equal(await card('Notice period', '(card) => card.textContent.includes("Missing answer")'), true);
  assert.equal(await card('What motivates you outside of work?', '(card) => card.textContent.includes("Missing answer") && Boolean(card.querySelector("textarea"))'), true);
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
  assert.equal(await card('Country', '(card) => card.textContent.includes("Web form option · USA")'), true);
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
  await eventually('confirmed eligibility', () => card(eligibility, '(card) => card.textContent.includes("Confirmed")'));
  const displayName = 'Public display name';
  assert.equal(await card(displayName, `(card) => {
    const select = card.querySelector('select');
    select.value = 'PREFERRED_NAME';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }`), true);
  await proposal(displayName, 'Preferred Alpha');
  await click('Save mapping for this site');
  await text('Mapping saved.');
  await send('Page.reload', {}, panel);
  await analyzed();
  await analyzed();
  await proposal(displayName, 'Preferred Alpha');
  assert.equal(await card(displayName, '(card) => card.textContent.includes("Previously confirmed on this site")'), true);
  await ui(`(() => {
    const select = document.querySelector('#active-profile');
    select.value = ${JSON.stringify(profileIds[1])};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await eventually('previous profile proposals invalidated', () => ui('!document.body.textContent.includes("Fixture Alpha")'));
  await analyzed();
  await proposal('First name', 'Fixture Beta');
  await proposal(displayName, 'Preferred Beta');
  await click('Rescan');
  await analyzed();
  await analyzed();
  await proposal('First name', 'Fixture Beta');
  assert.deepEqual(await snapshot(), analysisValues);

  await fixture('execution');
  await ui(`(async () => {
    const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
    const profile = applicantProfiles.profiles.find(({ id }) => id === applicantProfiles.activeProfileId);
    profile.updatedAt = new Date().toISOString();
    Object.assign(profile.personal, { city: 'Oakland', stateOrProvince: 'California', postalCode: '94612', addressLine1: '100 Fixture Road' });
    Object.assign(profile.professional, { yearsOfExperience: 7, summary: 'First line\\nSecond line', linkedInUrl: 'https://www.linkedin.com/in/fixture-profile' });
    profile.skills = { programmingLanguages: ['Python', 'Rust'], spokenLanguages: ['English', 'Spanish'] };
    profile.jobPreferences.willingToRelocate = 'yes';
    profile.education[0].degreeType = 'Bachelor of Science';
    profile.education.push({ id: crypto.randomUUID(), school: 'Second Fixture University', fieldOfStudy: 'Mathematics' });
    await chrome.storage.local.set({ applicantProfiles });
  })()`);
  await click('Scan Page');
  await analyzed();
  await proposal('City', 'Oakland');
  const confirmField = (label) => eventually('confirmation for ' + label, () => card(label, `(card) => {
    const button = [...card.querySelectorAll('button')].find(button => ['Confirm proposal', 'Approve answer'].includes(button.textContent));
    if (!button || button.matches(':disabled')) return false;
    button.click();
    return true;
  }`));
  const includeOnly = async (names) => {
    await eventually('choose enabled fields', () => ui(`(() => {
      const review = document.querySelector('details[aria-label="Needs attention"]');
      if (review) review.open = true;
      const requested = new Set(${JSON.stringify(names)});
      const rows = [...document.querySelectorAll('article')].flatMap((card) => {
        const control = [...card.querySelectorAll('label')].find(label => label.textContent.includes('Include in autofill'))?.control;
        return control ? [{ name: card.querySelector('h3').textContent, control }] : [];
      });
      if (rows.some(({ control }) => control.matches(':disabled')) || ![...requested].every(name => rows.some(row => row.name === name))) return false;
      for (const { name, control } of rows) if (control.checked !== requested.has(name)) control.click();
      return true;
    })()`));
    const readSelected = () => ui(`[...document.querySelectorAll('article')].flatMap((card) => {
      const control = [...card.querySelectorAll('label')].find(label => label.textContent.includes('Include in autofill'))?.control;
      return control?.checked ? [card.querySelector('h3').textContent] : [];
    })`);
    return eventually('approved field selection', async () => {
      const included = await readSelected();
      return included.length === names.length && names.every((name) => included.includes(name)) ? included : null;
    });
  };
  assert.equal(await card(eligibility, '(card) => card.textContent.includes("Needs review") && !card.textContent.includes("Include in autofill")'), true);
  assert.equal(await card('I agree to the terms', '(card) => !card.textContent.includes("Include in autofill")'), true);
  await confirmField('City');
  await confirmField(eligibility);
  // A value entered after scanning must be preserved by the content script.
  await page('document.querySelector("#last").value = "Typed after scan"');
  await click('Autofill application');
  await text('The form changed. Review the refreshed answers before filling.');
  assert.equal(await page('document.querySelector("#first").value'), '');
  await eventually('manual answer preserved in the refreshed plan', () => card('Last name', '(card) => card.textContent.includes("Already populated")'));
  await click('Autofill application');
  await text('Autofill finished').catch(async (error) => {
    throw new Error(error.message + ': ' + await ui(`[...document.querySelectorAll('[role=alert],#execution-report')].map(node => node.textContent).join(' | ')`));
  });
  const filled = await page(`(() => ({
    first: document.querySelector('#first').value, last: document.querySelector('#last').value,
    email: document.querySelector('#email').value, phone: document.querySelector('#phone').value,
    linkedin: document.querySelector('#linkedin').value, summary: document.querySelector('#summary').value,
    number: document.querySelector('#years').value, date: document.querySelector('#start').value, title: document.querySelector('#title').innerText,
    country: document.querySelector('#country').value, city: document.querySelector('#region').value,
    state: document.querySelector('#state')?.value, languages: [...document.querySelector('#languages').selectedOptions].map(option => option.value),
    authorization: document.querySelector('[name=authorized]:checked')?.value,
    programming: [...document.querySelectorAll('[name=programming]:checked')].map(choice => choice.value),
    relocate: document.querySelector('#relocate').checked, terms: document.querySelector('#terms').checked,
    resume: document.querySelector('#resume').files.length, preferred: document.querySelector('#preferred').value,
    notice: document.querySelector('#notice').value, portfolio: document.querySelector('#portfolio').value,
    shadowAddress: document.querySelector('#shadow-contact').shadowRoot.querySelector('input').value,
    framePostal: document.querySelector('iframe').contentDocument.querySelector('input').value,
    submitted: fixtureEvents.submitted,
  }))()`);
  assert.deepEqual(filled, {
    first: 'Fixture Beta', last: 'Typed after scan', email: 'candidate@example.test', phone: '7123 456789',
    linkedin: 'https://www.linkedin.com/in/fixture-profile', summary: 'First line\nSecond line', number: '7', date: '2027-02-03', title: 'Fixture engineer',
    country: 'us', city: 'Oakland', state: '', languages: ['English', 'Spanish'], authorization: 'yes',
    programming: ['python', 'rust'], relocate: true, terms: false, resume: 0, preferred: 'Keep me', notice: '', portfolio: '',
    shadowAddress: '100 Fixture Road', framePostal: '94612', submitted: 0,
  });
  await text('Already populated');
  await text('new fields detected');
  await proposal('State', 'California');
  assert.equal(await ui(`(() => {
    const select = document.querySelector('[aria-labelledby=execution-details] select');
    select.value = 'unsupported';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`), true);
  await eventually('unsupported file in report', () => ui('document.querySelector("[aria-labelledby=execution-details]").textContent.includes("Upload resume")'));
  await ui(`(() => {
    const select = document.querySelector('[aria-labelledby=execution-details] select');
    select.value = 'all';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await page('document.querySelector("#first").value = "User edit after autofill"');
  await click('Undo Autofill');
  await text('Undo partially completed');
  await eventually('undo conflict result', () => ui('document.body.textContent.includes("The field changed after autofill")'));
  assert.equal(await page('document.querySelector("#first").value'), 'User edit after autofill');
  assert.equal(await page('document.querySelector("#email").value'), '');
  assert.equal(await page('document.querySelector("#country").value'), '');
  assert.equal(await page('document.querySelector("#state")'), null);
  assert.equal(await page('document.querySelector("[name=authorized]:checked")'), null);
  assert.equal(await page('document.querySelectorAll("[name=programming]:checked").length'), 0);
  assert.equal(await page('document.querySelector("#relocate").checked'), false);
  assert.equal(await page('document.querySelector("#shadow-contact").shadowRoot.querySelector("input").value'), '');
  assert.equal(await page('document.querySelector("iframe").contentDocument.querySelector("input").value'), '');
  assert.equal(await page('fixtureEvents.submitted'), 0);
  const toggleProposal = (name) => `(card) => {
    const label = [...card.querySelectorAll('label')].find(label => label.textContent.includes(${JSON.stringify(name)}));
    if (!label?.control) return false;
    label.control.click();
    return true;
  }`;
  await eventually('existing value review opt-in', () => card('Preferred name', toggleProposal('Review replacing the existing value')));
  await eventually('explicit clear opt-in', () => card('Preferred name', toggleProposal('Propose clearing this field')));
  await proposal('Preferred name', 'Clear field');
  await confirmField('Preferred name');
  assert.deepEqual(await includeOnly(['Preferred name']), ['Preferred name']);
  await click('Autofill application');
  await eventually('the existing optional field is explicitly cleared', () => page('document.querySelector("#preferred").value === ""'));
  await text('Autofill finished');
  assert.equal(await page('document.querySelector("#email").value'), '');
  await click('Undo Autofill');
  await text('Undo finished');
  assert.equal(await page('document.querySelector("#preferred").value'), 'Keep me');

  await fixture('react');
  await click('Scan Page');
  await analyzed();
  await proposal('Email', 'candidate@example.test');
  await click('Autofill application');
  await text('Autofill finished');
  assert.equal(await page('document.querySelector("#react-state").textContent'), 'candidate@example.test|us');
  await click('Undo Autofill');
  await text('Undo finished');
  assert.equal(await page('document.querySelector("#react-state").textContent'), '|');

  await fixture('recovery');
  await click('Scan Page');
  await analyzed();
  await proposal('Email', 'candidate@example.test');
  await click('Autofill application');
  await text('Autofill finished with issues');
  await openAdvanced();
  await text('Multiple controls could match.');
  await text('The proposed value failed the field');
  assert.equal(await page('window.rejectCount'), 2);
  assert.equal(await page('document.querySelector("#reject").value'), '');
  assert.equal(await page('document.querySelector("#replacement").value'), 'Candidate');
  assert.deepEqual(await page('[...document.querySelectorAll("#ambiguous,#validation")].map(input => input.value)'), ['', '', '']);
  await page('window.rejectFill = false');
  await proposal('Email', 'candidate@example.test');
  await click('Retry failed fields');
  await eventually('retried email', () => page('document.querySelector("#reject").value === "candidate@example.test"'));
  await text('Autofill finished');
  assert.equal(await page('document.querySelector("#reject").value'), 'candidate@example.test');

  await fixture('execution', fixtureOrigin, other);
  const otherValues = () => evaluate(other, '[...document.querySelectorAll("input,select,textarea")].map(field => [field.value,field.checked])');
  const untouched = await otherValues();
  for (const mode of ['stop', 'navigation', 'tab switch']) {
    await fixture('execution');
    await page('history.replaceState({}, "", "?slow=1")');
    await click('Scan Page');
    await analyzed();
    await proposal('City', 'Oakland');
    await confirmField('City');
    await click('Autofill application');
    await eventually('search dropdown opening for ' + mode, () =>
      page('document.querySelector("#region").getAttribute("aria-expanded") === "true"')).catch(async (error) => {
      const status = await ui(`[...document.querySelectorAll('#execution-report,[role=alert]')].map(node => node.textContent).join(' | ')`);
      throw new Error(error.message + ': ' + status);
    });
    await eventually('in-progress operation counts', () => ui(`(() => {
      const progress = document.querySelector('progress[aria-label="Autofill progress"]');
      return document.querySelector('#execution-report')?.textContent === 'Autofill in progress' &&
        progress && progress.value > 0 && progress.value < progress.max;
    })()`));
    if (mode === 'stop') {
      await click('Stop Autofill');
      await text('Autofill stopped');
      assert.equal(await page('document.querySelector("#region").value'), '');
      assert.equal(await page('document.querySelector("#first").value'), 'Fixture Beta');
      await click('Undo Autofill');
      await text('Undo finished');
      assert.equal(await page('document.querySelector("#first").value'), '');
    } else if (mode === 'navigation') {
      const oldPageId = (await command('latest')).state.pageId;
      await page('history.pushState({}, "", "?relocated=1")');
      await eventually('navigation creates a fresh scan and clears the prior panel report', async () => {
        const current = (await command('latest')).state;
        return current?.pageId !== oldPageId && current?.latest && await ui('!document.querySelector("#execution-report")');
      });
      await analyzed();
    } else {
      await send('Page.bringToFront', {}, other);
      await eventually('other tab has its own automatic preview', () =>
        ui('!document.querySelector("#execution-report") && Boolean(document.querySelector(\'[aria-label="Autofill summary"]\'))'));
      assert.deepEqual(await otherValues(), untouched);
      assert.equal(await evaluate(other, 'fixtureEvents.submitted'), 0);
      await send('Page.bringToFront', {}, host);
      await text('Autofill stopped');
    }
    assert.equal(await page('document.querySelector("#region-options [aria-selected=true]")'), null);
    assert.equal(await page('document.querySelector("#languages").selectedOptions.length'), 0);
    assert.equal(await page('fixtureEvents.submitted'), 0);
  }

  await fixture('execution');
  await click('Scan Page');
  await analyzed();
  await proposal('Country', 'United States');
  assert.deepEqual(await includeOnly(['Country']), ['Country']);
  await click('Autofill application');
  await text('Autofill finished');
  await proposal('State', 'California');
  assert.equal(await page('document.querySelector("#state").value'), '');
  assert.deepEqual((await includeOnly(['Last name', 'State'])).sort(), ['Last name', 'State']);
  await click('Autofill application');
  await eventually('second approved batch', () => page('document.querySelector("#state").value === "California"'));
  await text('Autofill finished');
  assert.equal(await page('document.querySelector("#last").value'), 'Candidate');
  assert.equal(await page('document.querySelector("#first").value'), '');
  assert.equal(await page('document.querySelector("[name=authorized]:checked")'), null);
  assert.equal(await page('fixtureEvents.submitted'), 0);

  const benchmarks = [];
  await ui(`(async () => {
    await chrome.storage.local.set({ 'preferences.execution.v1': { retries: 1, operationTimeout: 1500,
      verificationTimeout: 250, highlightFailures: false, rescan: true, detailedReports: true } });
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async (report) => { window.executionReport = report; } });
  })()`);
  for (const count of [10, 25, 50, 100]) {
    await fixture('bench-' + count);
    await click('Scan Page');
    await analyzed();
    await proposal('First name', 'Fixture Beta');
    await click('Autofill application');
    await eventually('autofill benchmark ' + count, () => ui('document.querySelector("#execution-report")?.textContent === "Autofill finished"'), 250);
    assert.equal(await page('[...document.querySelectorAll("input")].filter(input => input.value.length > 0).length'), count);
    await click('Undo Autofill');
    await eventually('undo benchmark ' + count, () => ui('document.querySelector("#execution-report")?.textContent === "Undo finished"'), 250);
    assert.equal(await page('[...document.querySelectorAll("input")].filter(input => input.value.length > 0).length'), 0);
    await click('Copy execution report');
    const serialized = await ui('window.executionReport');
    assert.doesNotMatch(serialized, /Fixture Beta|Candidate|First name|Last name|fixture\.invalid/);
    const report = JSON.parse(serialized);
    assert.equal(report.filled, count);
    assert.equal(report.failed, 0);
    assert.equal(report.restorations.length, count);
    const mean = (key) => Number((report.results.reduce((sum, result) => sum + result[key], 0) / count).toFixed(1));
    benchmarks.push({ count, totalMs: report.durationMs, averageOperationMs: mean('durationMs'),
      averageVerificationMs: mean('verificationMs'), retries: report.results.reduce((sum, result) => sum + Math.max(0, result.attempts - 1), 0),
      successRate: report.filled / count, failureRate: report.failed / count, undoMs: Number(report.undoDurationMs.toFixed(1)) });
  }
  console.log('Chrome autofill benchmark, one local native text batch at each size:', benchmarks);

  const greenhouseBenchmarks = [];
  const chooseAdapterSetting = (label, enabled) => eventually('adapter setting ' + label, () => ui(`(() => {
    const control = [...document.querySelectorAll('label')].find(label => label.textContent.trim() === ${JSON.stringify(label)})?.control;
    if (!control || control.matches(':disabled')) return false;
    if (control.checked === ${enabled}) return true;
    control.click();
    return false;
  })()`));
  await click('Settings');
  await chooseAdapterSetting('Display adapter diagnostics', true);
  await click('Autofill');
  for (const enabled of [false, true]) {
    await click('Settings');
    await chooseAdapterSetting('Enable Greenhouse adapter', enabled);
    await click('Autofill');
    await send('Page.bringToFront', {}, host);
    await send('Page.navigate', { url: greenhouseOrigin + '/fixture/jobs/601?gh_src=PRIVATE_TRACKING' }, host);
    await eventually('modern Greenhouse fixture', () => page('document.readyState === "complete" && Boolean(window.greenhouseFixture)'));
    await click('Scan Page');
    await openAdvanced();
    await text(enabled ? 'Greenhouse adapter 1.0.0' : 'Generic adapter 1.0.0');
    await analyzed();
    await proposal('First name', 'Fixture Beta');
    assert.deepEqual((await includeOnly(['First name', 'Last name', 'Email'])).sort(), ['Email', 'First name', 'Last name']);
    await click('Autofill application');
    await text('Autofill finished');
    assert.equal(await page('document.querySelector("#email").value'), 'candidate@example.test');
    assert.equal(await page('document.querySelector("#outside").value'), '');
    await click('Undo Autofill');
    await text('Undo finished');
    assert.equal(await page('document.querySelector("#email").value'), '');
    const stats = await ui(`JSON.parse(document.querySelector('[aria-label="ATS integration"] pre').textContent)`);
    assert.equal(stats.execution.successful, 3);
    assert.equal(stats.execution.undoSuccessful, 3);
    assert.equal(stats.execution.failures.VERIFICATION_FAILED, undefined);
    greenhouseBenchmarks.push(stats);
  }
  await text('Fixture ATS Engineer');
  await text('Fixture Careers');
  await click('Settings');
  await chooseAdapterSetting('Keep existing dropdown selections', false);
  await click('Autofill');
  await analyzed();
  await proposal('Location (City)', 'Oakland, California, United States');
  await eventually('review replacement calling code', () => card('Country', toggleProposal('Review replacing the existing value')));
  await confirmField('Country');
  await confirmField('Location (City)');
  assert.deepEqual((await includeOnly(['Country', 'Phone', 'Location (City)', 'Email'])).sort(), ['Country', 'Email', 'Location (City)', 'Phone']);
  await page('greenhouseFixture.rejectEmail = true');
  await click('Autofill application');
  await text('Autofill finished with issues');
  await openAdvanced();
  await text('Application readiness');
  const greenhouseStats = await ui(`JSON.parse(document.querySelector('[aria-label="ATS integration"] pre').textContent)`);
  assert.deepEqual(await page(`(() => ({
    values: greenhouseFixture.selected, phone: document.querySelector('#phone').value,
    state: document.querySelector('#state')?.value, resume: document.querySelector('#resume').files.length,
    privacy: document.querySelector('#privacy').checked, demographic: document.querySelector('#demographic').value,
    submitted: greenhouseFixture.submitted,
  }))()`), { values: { country: 'United Kingdom +44', 'candidate-location': 'Oakland, California, United States' },
    phone: '7123 456789', state: '', resume: 0, privacy: false, demographic: '', submitted: 0 }, JSON.stringify(greenhouseStats));
  assert.equal(greenhouseStats.execution.specializedSuccessful, 3);
  assert.equal(greenhouseStats.execution.verificationFailures, 1);
  await page('greenhouseFixture.rejectEmail = false');
  await click('Retry failed fields');
  await eventually('Greenhouse retry completes', () => ui('document.querySelector("#execution-report")?.textContent === "Autofill finished"'));
  assert.equal(await page('document.querySelector("#email").value'), 'candidate@example.test');
  await eventually('readiness shows required empty state', () => ui(`(() => {
    const details = document.querySelector('[aria-label="Application readiness"] details');
    if (!details) return false;
    details.open = true;
    return [...details.querySelectorAll('li')].some(row => row.innerText.includes('State') &&
      row.innerText.includes('Required field is empty') && row.querySelector('button')?.textContent === 'Highlight field');
  })()`));
  await click('Copy diagnostics');
  await text('Sanitized compatibility report copied.');
  assert.doesNotMatch(await ui('window.executionReport'), /PRIVATE_TRACKING|candidate@example.test|Oakland|https:/);
  console.log('Chrome Greenhouse benchmark, matched three native fields per mode and specialized follow-up:', { greenhouseBenchmarks, greenhouseStats });

  await analyzed();
  await bindRecord('Degree', 1);
  await bindRecord('Field of study', 2);
  await proposal('Degree', 'Bachelor of Science');
  await proposal('Field of study', 'Mathematics');
  assert.deepEqual((await includeOnly(['Degree', 'Field of study'])).sort(), ['Degree', 'Field of study']);
  await click('Autofill application');
  await eventually('Greenhouse education values', () => page(`document.querySelector('#degree--0').value === 'Bachelor of Science' &&
    document.querySelector('#discipline--1').value === 'Mathematics'`));
  assert.deepEqual(await page(`['school--0', 'school--1'].map(id => document.getElementById(id).value)`), ['', '']);
  await text('Autofill finished');
  await click('Undo Autofill');
  await text('Undo finished');
  assert.deepEqual(await page(`['degree--0', 'discipline--1'].map(id => document.getElementById(id).value)`), ['', '']);

  await send('Page.navigate', { url: greenhouseOrigin + '/fixture/jobs/601?slow=1' }, host);
  await eventually('slow Greenhouse fixture', () => page('document.readyState === "complete" && location.search === "?slow=1"'));
  await click('Scan Page');
  await analyzed();
  await proposal('Location (City)', 'Oakland, California, United States');
  await confirmField('Location (City)');
  assert.deepEqual(await includeOnly(['Location (City)']), ['Location (City)']);
  await click('Autofill application');
  await eventually('Greenhouse location popup is waiting', () => page('document.querySelector("#candidate-location").getAttribute("aria-expanded") === "true"'));
  await click('Stop Autofill');
  await text('Autofill stopped');
  assert.equal(await page('document.querySelector("#candidate-location").value'), '');
  assert.equal(await page('document.querySelector("#candidate-location").getAttribute("aria-expanded")'), 'false');
  assert.equal(await page('greenhouseFixture.selected["candidate-location"] === undefined'), true);
  await click('Settings');
  await chooseAdapterSetting('Keep existing dropdown selections', true);
  await click('Autofill');

  await fixture('greenhouse-embed', greenhouseOrigin);
  const embedded = await scan();
  assert.equal(embedded.adapter.layout, 'embedded-application');
  assert.ok(embedded.adapter.warnings.some((warning) => warning.includes('Chrome cannot read')));
  assert.ok(embedded.fields.length > 5 && embedded.fields.every(({ frameId }) => frameId !== 'main'));
  await analyzed();
  await proposal('First name', 'Fixture Beta');
  assert.deepEqual(await includeOnly(['First name']), ['First name']);
  await click('Autofill application');
  await text('Autofill finished');
  assert.equal(await page('document.querySelector("iframe").contentDocument.querySelector("#first_name").value'), 'Fixture Beta');
  assert.equal(await page('document.querySelector("#outer_name").value'), '');
  await click('Undo Autofill');
  await text('Undo finished');
  assert.equal(await page('document.querySelector("iframe").contentDocument.querySelector("#first_name").value'), '');

  await fixture('greenhouse-react', greenhouseOrigin);
  await eventually('framework has mounted the Greenhouse form', () => page('Boolean(document.querySelector("#react-state"))'));
  assert.equal((await scan()).adapter.layout, 'modern-application');
  await analyzed();
  await proposal('Email', 'candidate@example.test');
  assert.deepEqual((await includeOnly(['Country', 'Email'])).sort(), ['Country', 'Email']);
  await click('Autofill application');
  await text('Autofill finished');
  assert.equal(await page('document.querySelector("#react-state").textContent'), 'candidate@example.test|us');
  await click('Undo Autofill');
  await text('Undo finished');
  assert.equal(await page('document.querySelector("#react-state").textContent'), '|');

  await ui(`(async () => {
    const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
    const active = applicantProfiles.profiles.find(({ id }) => id === applicantProfiles.activeProfileId);
    active.personal.fullName = '王 Zoë Fixture';
    active.professional.currentCompany = 'Synthetic Employer';
    active.professional.linkedInUrl = 'https://www.linkedin.com/in/fixture?view=public';
    active.professional.gitLabUrl = 'https://example.test/gitlab/fixture';
    const now = new Date().toISOString();
    active.updatedAt = now;
    for (const [question, answer] of [
      ['Which project type do you prefer?', 'Infrastructure'],
      ['Which languages have you used professionally?', 'Rust\\nTypeScript'],
      ['Additional information', 'First line\\nSeconde ligne'],
      ['Cover letter', 'Dear search committee,\\nThank you.'],
    ]) (active.savedAnswers ??= []).push({ id: crypto.randomUUID(), question, answer,
      category: question === 'Cover letter' ? 'company:Fixture Lever Careers' : '', keywords: [], createdAt: now, updatedAt: now });
    await chrome.storage.local.set({ applicantProfiles });
  })()`);
  async function leverPage(origin = knownOrigin, search = '') {
    await send('Page.bringToFront', {}, host);
    const navigation = await send('Page.navigate', { url: origin + leverPosting + '/apply' + search }, host);
    assert.equal(navigation.errorText, undefined);
    await eventually('hosted Lever fixture', () => page('document.readyState === "complete" && Boolean(window.leverFixture)'));
  }
  const leverStats = () => ui(`JSON.parse(document.querySelector('[aria-label="ATS integration"] pre').textContent)`);
  const leverBenchmarks = [];
  for (const enabled of [false, true]) {
    await click('Settings');
    await chooseAdapterSetting('Enable Lever adapter', enabled);
    await click('Autofill');
    await leverPage(knownOrigin, '?source=PRIVATE_TRACKING');
    await click('Scan Page');
    await openAdvanced();
    await text(enabled ? 'Lever adapter 1.0.0' : 'Generic adapter 1.0.0');
    await analyzed();
    await proposal('Full name', '王 Zoë Fixture');
    const names = ['Full name', 'Email', 'Phone', 'Current company', 'LinkedIn URL'];
    assert.deepEqual((await includeOnly(names)).sort(), names.sort());
    await click('Autofill application');
    await text('Autofill finished');
    assert.deepEqual(await page(`['#full-name','#email','#org','#linkedin','#outside'].map(id => document.querySelector(id).value)`),
      ['王 Zoë Fixture', 'candidate@example.test', 'Synthetic Employer', 'https://www.linkedin.com/in/fixture?view=public', '']);
    await click('Undo Autofill');
    await text('Undo finished');
    const report = await leverStats();
    assert.equal(report.execution.successful, 5);
    assert.equal(report.execution.undoSuccessful, 5);
    assert.equal(report.execution.verificationFailures, 0);
    leverBenchmarks.push(report);
  }
  console.log('Chrome Lever benchmark, five matched native fields per mode:', JSON.stringify(leverBenchmarks));

  await leverPage(regionalLeverOrigin);
  const regionalLever = await scan();
  assert.equal(regionalLever.adapter.layout, 'regional-application');
  assert.equal(regionalLever.job.company.value, 'Fixture Lever Careers');
  await text('Fixture Lever Engineer');
  await analyzed();
  await proposal('Current location', 'Oakland, California, United States');
  await proposal('Which project type do you prefer?', 'Infrastructure');
  await proposal('GitLab URL', 'https://example.test/gitlab/fixture');
  await confirmField('Current location');
  await confirmField('Which project type do you prefer?');
  await confirmField('Which languages have you used professionally?');
  await confirmField('Cover letter');
  await confirmField('Additional information');
  const leverFields = ['Current location', 'Which project type do you prefer?', 'Which languages have you used professionally?',
    'Additional information', 'Cover letter', 'GitLab URL', 'Email'];
  assert.deepEqual((await includeOnly(leverFields)).sort(), leverFields.sort());
  await page('leverFixture.rejectEmail = true');
  await click('Autofill application');
  await text('Autofill finished with issues');
  await openAdvanced();
  await text('Application readiness');
  const leverSpecialized = await leverStats();
  assert.equal(leverSpecialized.execution.specializedSuccessful, 1);
  assert.equal(leverSpecialized.execution.verificationFailures, 1);
  assert.equal(await page('leverFixture.location'), 'Oakland, California, United States');
  assert.equal(await page('document.querySelector("#comments").value'), 'First line\nSeconde ligne');
  assert.equal(await page('document.querySelector("#cover-text").value'), 'Dear search committee,\nThank you.');
  assert.equal(await page('document.querySelector("#follow-up-answer").value'), '');
  assert.equal(await page('document.querySelector("#follow-up-answer").required'), true);
  await text('new fields detected');
  assert.equal(await page('document.querySelectorAll("input[type=checkbox]:checked").length'), 2);
  assert.equal(await page('document.querySelector("input[type=radio]:checked")'), null);
  assert.equal(await page('document.querySelector("#privacy").checked'), false);
  assert.equal(await page('document.querySelector("#resume").files.length'), 0);
  assert.equal(await page('document.querySelector("#gender").value'), '');
  assert.equal(await page('leverFixture.submitted'), 0);
  await click('Copy diagnostics');
  await text('Sanitized compatibility report copied.');
  assert.doesNotMatch(await ui('window.executionReport'), /PRIVATE_TRACKING|candidate@example.test|Oakland|王|https:/);
  console.log('Chrome Lever specialized location and failure follow-up:', JSON.stringify(leverSpecialized));
  await page('leverFixture.rejectEmail = false');
  await click('Retry failed fields');
  await eventually('Lever retry commits the email', () => page('document.querySelector("#email").value === "candidate@example.test"'));
  await text('Autofill finished');
  await click('Undo Autofill');
  await text('Undo finished');
  assert.equal(await page('document.querySelector("#email").value'), '');

  await leverPage(knownOrigin, '?slow=1');
  await click('Scan Page');
  await analyzed();
  await proposal('Current location', 'Oakland, California, United States');
  await confirmField('Current location');
  assert.deepEqual(await includeOnly(['Current location']), ['Current location']);
  await click('Autofill application');
  await eventually('Lever location is waiting', () => page('document.querySelector("#location").getAttribute("aria-expanded") === "true"'));
  await click('Stop Autofill');
  await text('Autofill stopped');
  assert.equal(await page('document.querySelector("#location").value'), '');
  assert.equal(await page('document.querySelector("#locations").hidden'), true);

  for (const mode of ['fill', 'cancel', 'no-match']) {
    await fixture('lever-structured', knownOrigin);
    if (mode !== 'fill') await page(`history.replaceState({}, '', ${JSON.stringify(mode === 'cancel' ? '?slow=1' : '?no-match=1')})`);
    const structured = await scan();
    assert.equal(structured.fields.filter(({ name }) => name === 'location').length, 1);
    assert.equal(structured.fields.find(({ name }) => name === 'location').type, 'combobox');
    assert.equal(structured.fields.find(({ name }) => name === 'resume').adapter.document.maxBytes, 100000000);
    assert.equal(structured.fields.find(({ name }) => name === 'resume').required, true);
    assert.equal(structured.fields.find(({ type }) => type === 'radio').label, 'Would you like to interview in Java?');
    await analyzed();
    await proposal('Current location', 'Oakland, California, United States');
    await confirmField('Current location');
    assert.deepEqual(await includeOnly(['Current location']), ['Current location']);
    await click('Autofill application');
    if (mode === 'fill') {
      await text('Autofill finished');
      assert.equal(await page('JSON.parse(document.querySelector("#selected-location").value).name'), 'Oakland, California, United States');
      assert.equal((await leverStats()).execution.specializedSuccessful, 1);
      await click('Undo Autofill');
      await text('Undo finished');
      const metrics = await leverStats();
      assert.equal(metrics.execution.undoSuccessful, 1);
      console.log('Chrome Lever structured location fill and undo:', JSON.stringify(metrics));
    } else if (mode === 'cancel') {
      await eventually('structured location awaits suggestions', () => page('!document.querySelector(".dropdown-container").hidden'));
      await click('Stop Autofill');
      await text('Autofill stopped');
    } else {
      await text('Autofill finished with issues');
      assert.equal((await leverStats()).execution.failures.OPTION_NOT_FOUND, 1);
    }
    assert.equal(await page('document.querySelector("#location-input").value'), '');
    assert.equal(await page('document.querySelector("#selected-location").value'), '');
    assert.equal(await page('document.querySelector(".dropdown-container").hidden'), true);
    assert.equal(await page('structuredFixture.submitted'), 0);
  }

  await fixture('lever-embed', knownOrigin);
  const leverEmbed = await scan();
  assert.equal(leverEmbed.adapter.layout, 'embedded-application');
  assert.ok(leverEmbed.adapter.warnings.some((warning) => warning.includes('Chrome cannot read')));
  assert.ok(leverEmbed.fields.length > 10 && leverEmbed.fields.every(({ frameId }) => frameId !== 'main'));
  await analyzed();
  await proposal('Full name', '王 Zoë Fixture');
  assert.deepEqual(await includeOnly(['Full name']), ['Full name']);
  await click('Autofill application');
  await text('Autofill finished');
  assert.equal(await page('document.querySelector("iframe").contentDocument.querySelector("#full-name").value'), '王 Zoë Fixture');
  assert.equal(await page('document.querySelector("#outer-name").value'), '');
  await click('Undo Autofill');
  await text('Undo finished');
  assert.equal(await page('document.querySelector("iframe").contentDocument.querySelector("#full-name").value'), '');
  await analyzed();
  await proposal('Full name', '王 Zoë Fixture');
  assert.deepEqual(await includeOnly(['Full name']), ['Full name']);
  await page(`new Promise(resolve => {
    const prior = document.querySelector('iframe');
    const replacement = prior.cloneNode();
    replacement.addEventListener('load', () => resolve(true), { once: true });
    prior.replaceWith(replacement);
  })`);
  await click('Autofill application');
  await text('The form changed. Review the refreshed answers before filling.');
  assert.equal(await page('document.querySelector("iframe").contentDocument.querySelector("#full-name").value'), '');

  await fixture('lever-react', knownOrigin);
  await eventually('React Lever form', () => page('Boolean(document.querySelector("#react-state"))'));
  assert.equal((await scan()).adapter.id, 'lever');
  await analyzed();
  await proposal('Email', 'candidate@example.test');
  assert.deepEqual(await includeOnly(['Email']), ['Email']);
  await click('Autofill application');
  await text('Autofill finished');
  assert.equal(await page('document.querySelector("#react-state").textContent'), 'candidate@example.test|');
  await click('Undo Autofill');
  await text('Undo finished');
  assert.equal(await page('document.querySelector("#react-state").textContent'), '|');
  await send('Page.navigate', { url: knownOrigin + leverPosting }, host);
  await eventually('Lever details', () => page('document.readyState === "complete" && location.pathname === ' + JSON.stringify(leverPosting)));
  assert.equal((await scan()).adapter.layout, 'job-detail');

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
  assert.deepEqual(runtimeErrors, []);
  assert.deepEqual(fetchErrors, []);
  const liveSuites = [
    { adapter: 'Greenhouse', enabled: env.APPLYPILOT_TEST_LIVE_GREENHOUSE === '1', postings: [
      'https://job-boards.greenhouse.io/cloudflare/jobs/8163023',
      'https://job-boards.greenhouse.io/climatecabinet/jobs/5303960007',
      'https://job-boards.greenhouse.io/axon/jobs/7902827003',
      'https://job-boards.greenhouse.io/studycontractors/jobs/5247572008',
      'https://job-boards.greenhouse.io/mapprojectoffice/jobs/7372346',
      'https://boards.greenhouse.io/embed/job_app?for=anthropic&token=5466480008',
    ] },
    { adapter: 'Lever', enabled: env.APPLYPILOT_TEST_LIVE_LEVER === '1', postings: [
      'https://jobs.lever.co/wealthfront/f5a0963a-ca1a-4140-b9e6-dbf6072093fe/apply',
      'https://jobs.lever.co/Mediafly/00233828-cc45-49b5-855c-2aba5bc68f37/apply',
      'https://jobs.lever.co/freedompay/353d6dfe-2fda-4d7a-a181-ff554b37e710/apply',
      'https://jobs.lever.co/brightonjones/5ac0cde9-1365-44a9-8fae-c743004b7480/apply',
      'https://jobs.eu.lever.co/opencast/36ea8629-5a37-42ae-aaa6-e55030fcf7af/apply',
    ] },
  ].filter(({ enabled }) => enabled);
  if (liveSuites.length) await send('Fetch.disable', {}, host);
  for (const { adapter, postings } of liveSuites) {
    for (const url of postings) {
      try {
        await send('Page.bringToFront', {}, host);
        const navigation = await send('Page.navigate', { url }, host);
        if (navigation.errorText) throw new Error(navigation.errorText);
        await eventually('public posting document', () => page(`document.readyState !== 'loading' && !location.href.includes('__applypilot')`), 150);
        const result = await eventually('public posting scan', async () => {
          const response = await command('scan');
          if (response.issue && response.issue !== 'tab-changed') throw new Error(response.issue);
          return response.state?.latest;
        }, 150);
        const counts = {};
        for (const field of result.fields) counts[field.type] = (counts[field.type] ?? 0) + 1;
        let analysisCounts = null;
        let analysisIssue = null;
        if (result.application.status === 'detected') {
          try {
            if (result.application.title) await text(result.application.title);
            await eventually('current adapter details', async () => {
              await openAdvanced();
              return ui(`document.querySelector('[aria-label="ATS integration"]')?.innerText.includes(${JSON.stringify(adapter + ' adapter 1.0.0')})`);
            });
            const readAnalysis = () => ui(`(() => {
              const summary = document.querySelector('[aria-labelledby=analysis-heading] fieldset > dl');
              return summary && Object.fromEntries([...summary.querySelectorAll('dt')].map(node => [node.textContent,
                Number(node.nextElementSibling.textContent)]));
            })()`);
            if (!await readAnalysis()) await analyzed();
            analysisCounts = await eventually('public posting analysis', readAnalysis);
          } catch (error) { analysisIssue = error.message; }
        }
        console.log('Public ' + adapter + ' read-only scan', JSON.stringify({ url, layout: result.adapter.layout, status: result.application.status,
          ...result.counts, types: counts, deferredComboboxes: result.fields.filter((field) =>
            field.type === 'combobox' && field.optionsStatus === 'deferred').length, warnings: result.adapter.warnings, analysisCounts, analysisIssue,
          unlabeledFields: result.fields.filter(({ labelSource }) => labelSource === 'unknown' || labelSource === 'attribute').length,
          accessibleFrames: result.frames.filter(({ access, id }) => id !== 'main' && access === 'accessible').length }));
      } catch (error) {
        console.log('Public ' + adapter + ' read-only scan unavailable', url, error.message);
      }
    }
    runtimeErrors.length = 0;
  }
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
  console.log('Chrome scanner and answer review tests passed. Scan timings in ms (7 samples each):', { standard: stats(normalTimes), large: stats(largeTimes) });
}

try { await run(); } finally {
  await closeChrome();
  if (dirname(resolve(root)) === parent) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
