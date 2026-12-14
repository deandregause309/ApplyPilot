import assert from 'node:assert/strict';
import console from 'node:console';
import { once } from 'node:events';
import { createServer } from 'node:http';

export async function exerciseOllama({ id, panel, host, other, send, page, ui, evaluate, text, click, fixture, eventually }) {
  const model = 'qwen2.5:0.5b';
  const definition = 'What is a registered agent and why is it important?';
  const reactQuestion = 'What is a database view?';
  const project = 'Describe a professional project you delivered.';
  const projectEvidence = 'I delivered an internal reporting dashboard.';
  const responses = new Map([
    [definition, 'Receives official notices.'],
    [reactQuestion, 'A database view presents a saved query — café.\nIt can simplify access to data.'],
    ['What is an index?', 'First sentence. Second sentence.'],
    ['What is a transaction?', 'An atomic unit of work.'],
    [project, projectEvidence],
  ]);
  const requests = [];
  let mode = 'hold';
  const server = createServer(async (incoming, outgoing) => {
    const origin = 'chrome-extension://' + id;
    outgoing.setHeader('Access-Control-Allow-Origin', origin);
    outgoing.setHeader('Access-Control-Allow-Headers', 'content-type');
    outgoing.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    outgoing.setHeader('Content-Type', 'application/json');
    if (incoming.method === 'OPTIONS') { outgoing.writeHead(204).end(); return; }
    if (incoming.url === '/api/tags') { outgoing.end(JSON.stringify({ models: [{ name: model }] })); return; }
    let raw = '';
    for await (const chunk of incoming) raw += chunk;
    if (incoming.url === '/api/show') {
      if (JSON.parse(raw).model !== model) { outgoing.writeHead(404).end(); return; }
      outgoing.end(JSON.stringify({ details: { format: 'gguf' } }));
      return;
    }
    if (incoming.url !== '/api/chat') { outgoing.writeHead(404).end(); return; }
    const body = JSON.parse(raw);
    const input = JSON.parse(body.messages[1].content);
    const request = { body, input, origin: incoming.headers.origin, send: () => outgoing.end(JSON.stringify({
      done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
        answers: input.questions.toReversed().map(({ question, questionId }) => responses.has(question) ?
          { questionId, status: 'ready', answer: responses.get(question), ...(question === project && {
            evidence: [input.applicantSources.find(({ text }) => text === projectEvidence)?.id],
          }) } :
          { questionId, status: 'needs_information', answer: '', missingInformation: ['Provide documented applicant experience.'] }),
      }) },
    })) };
    requests.push(request);
    if (mode === 'fail') outgoing.writeHead(500).end('{}');
    if (mode === 'reply') request.send();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const panelUrl = 'chrome-extension://' + id + '/sidepanel.html';
  const getRun = (target = panel) => evaluate(target, `(async () => Object.values(await chrome.storage.session.get(null))
    .filter(run => run?.request?.preferences.provider === 'OLLAMA_LOCAL')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0])()`);
  const status = (expected, target = panel) => eventually(expected + ' generation', async () => {
    const run = await getRun(target);
    return run?.status === expected && run;
  }, expected === 'failed' ? 210 : 75).catch(async (error) => {
    const run = await getRun(target);
    throw new Error(error.message + ': ' + JSON.stringify({ status: run?.status, error: run?.error,
      execution: run?.execution?.status, results: run?.execution?.results.map(({ status, verification }) => ({ status, verification })) }), { cause: error });
  });
  const submitted = () => page('document.querySelector("form")?.dataset.submissions');
  try {
    const [first, second] = await ui(`(async () => {
      const now = new Date().toISOString();
      const profiles = ['Fixture', 'Different'].map(name => ({ id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
        personal: { legalFirstName: name, legalLastName: 'Applicant', email: 'sample@example.test' },
        professional: { summary: ${JSON.stringify(projectEvidence)} } }));
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: profiles[0].id, profiles },
        'preferences.ai.v1': { provider: 'OLLAMA_LOCAL', endpoint: ${JSON.stringify(endpoint)}, timeoutSeconds: 20, textareaMode: 'REQUIRED_ONLY' } });
      return profiles.map(({ id }) => id);
    })()`);
    await click('Local AI settings');
    await click('Test Connection');
    await text('Selected model unavailable');
    assert.ok(await ui(`(() => {
      const select = [...document.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === ${JSON.stringify(model)}));
      if (!select) return false;
      select.value = ${JSON.stringify(model)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`));
    await text('Connected');
    await click('Autofill');
    await fixture('textarea', 'https://jobs.lever.co');
    await eventually('React textarea', () => page('Boolean(document.getElementById("phase8-controlled"))'));
    await page(`(() => {
      document.getElementById('phase8-full').textContent = ${JSON.stringify(definition)};
      document.querySelector('#phase8-native').setAttribute('aria-label', ${JSON.stringify(definition)});
      document.querySelector('label[for="phase8-controlled"]').textContent = ${JSON.stringify(reactQuestion)};
      document.querySelector('#phase8-method').closest('label').childNodes[0].textContent = 'Describe a past project. ';
      document.querySelector('form').insertAdjacentHTML('beforeend',
        '<label>What is an index?<textarea id="index" required maxlength="15"></textarea></label>' +
        '<label>What is a transaction?<textarea id="transaction" required></textarea></label>');
    })()`);
    await click('Scan Page');
    await eventually('five required AI questions', () => ui('document.querySelector("[aria-label=\\"Autofill summary\\"]")?.textContent.includes("AI questions pending5")'));
    await click('Autofill application');
    const firstRequest = await eventually('/api/chat batch', () => requests[0]);
    await text('Generating AI answers locally');
    assert.equal(firstRequest.body.model, model);
    assert.equal(firstRequest.body.stream, false);
    assert.ok(firstRequest.origin === undefined || firstRequest.origin === 'chrome-extension://' + id);
    assert.equal(await page('document.querySelector("#phase8-first").value'), 'Fixture');
    assert.deepEqual(firstRequest.input.questions.map(({ question }) => question), [definition]);
    await page(`document.querySelector('#transaction').value = 'Hand-written website answer'`);
    await send('Page.navigate', { url: 'about:blank' }, panel);
    await fixture('standard', 'https://jobs.lever.co', other);
    const otherValues = () => evaluate(other, '[...document.querySelectorAll("textarea")].map(field => field.value)');
    const otherBefore = await otherValues();
    mode = 'reply';
    firstRequest.send();
    await eventually('native and React DOM values with the panel closed and another tab active', async () => {
      const values = await page(`['#phase8-native','#phase8-controlled','#phase8-react-state'].map(id =>
        document.querySelector(id).value)`);
      return values[0] === responses.get(definition) && values[1] === responses.get(reactQuestion) && values[2] === values[1];
    }, 180);
    assert.deepEqual(await otherValues(), otherBefore);
    await send('Page.bringToFront', {}, host);
    await send('Page.navigate', { url: panelUrl }, panel);
    const reviewed = await status('review-required');
    assert.deepEqual(requests.flatMap(({ input }) => input.questions.map(({ question }) => question)).sort(),
      [definition, reactQuestion, 'Describe a past project.', 'Describe a past project.', 'What is an index?', 'What is an index?',
        'What is a transaction?'].sort());
    assert.equal(reviewed.execution.results.filter(({ status, verification }) => status === 'FILLED' && verification === 'verified').length, 2);
    assert.ok(reviewed.answers.some(({ status }) => status === 'needs_information'));
    assert.ok(reviewed.issues.some(({ code }) => code === 'invalid-answer'));
    const index = reviewed.request.questions.find(({ originalQuestion }) => originalQuestion === 'What is an index?');
    assert.equal(reviewed.questionAttempts[index.id].attempts, 2);
    assert.ok(reviewed.issues.some(({ code }) => code === 'stale-scope'));
    assert.deepEqual(await page(`['#phase8-optional', '#phase8-method', '#index', '#transaction', '#phase8-existing'].map(id => document.querySelector(id).value)`),
      ['', '', '', 'Hand-written website answer', 'Entered on the website']);
    assert.equal(await submitted(), '0');
    await page('document.querySelector("#phase8-rerender").click()');
    await click('Undo Autofill');
    await eventually('native and replaced React textarea restored', () => page(`['#phase8-native','#phase8-controlled','#phase8-react-state']
      .every(id => !document.querySelector(id).value)`));
    await eventually('initial profile batch restored after panel reopening', () => page('!document.querySelector("#phase8-first").value'));
    assert.equal(await page('document.querySelector("#transaction").value'), 'Hand-written website answer');

    const start = async () => {
      const count = requests.length;
      await fixture('codex-background');
      await click('Scan Page');
      await click('Autofill application');
      return eventually('new generation request', () => requests[count]);
    };
    mode = 'fail';
    await start();
    assert.match((await status('failed')).error, /HTTP 500/);
    assert.equal(await page('document.querySelector("#agent").value'), '');
    mode = 'reply';
    await click('Autofill application');
    await status('completed');
    assert.equal(await page('document.querySelector("#agent").value'), responses.get(definition));

    mode = 'hold';
    await start();
    await click('Stop Autofill');
    await status('cancelled');
    assert.equal(await page('document.querySelector("#agent").value'), '');

    const isolated = await start();
    await ui(`(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      await chrome.storage.local.set({ applicantProfiles: { ...applicantProfiles, activeProfileId: ${JSON.stringify(second)} } });
    })()`);
    isolated.send();
    assert.match((await status('failed')).error, /applicant/);
    assert.equal(await page('document.querySelector("#agent").value'), '');
    await ui(`(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      await chrome.storage.local.set({ applicantProfiles: { ...applicantProfiles, activeProfileId: ${JSON.stringify(first)} } });
    })()`);

    await ui(`(async () => {
      const { 'preferences.ai.v1': settings } = await chrome.storage.local.get('preferences.ai.v1');
      await chrome.storage.local.set({ 'preferences.ai.v1': { ...settings, timeoutSeconds: 5 } });
    })()`);
    await start();
    assert.match((await status('failed')).error, /timed out/);
    await ui(`(async () => {
      const { 'preferences.ai.v1': settings } = await chrome.storage.local.get('preferences.ai.v1');
      await chrome.storage.local.set({ 'preferences.ai.v1': { ...settings, timeoutSeconds: 20 } });
    })()`);
    const interrupted = await start();
    const serviceWorker = async () => (await send('Target.getTargets')).targetInfos.find((target) =>
      target.type === 'service_worker' && target.url === 'chrome-extension://' + id + '/background.js');
    const original = await eventually('worker before interruption', serviceWorker);
    await send('Page.navigate', { url: 'chrome-extension://' + id + '/manifest.json' }, other);
    await send('ServiceWorker.enable', {}, other);
    await send('ServiceWorker.stopAllWorkers', {}, other);
    await eventually('service worker suspended', async () => (await serviceWorker())?.targetId !== original.targetId);
    await ui(`chrome.runtime.sendMessage({ type: 'applypilot/ollama-connection' })`);
    assert.match((await status('failed')).error, /interrupted/);
    assert.equal(requests.filter(({ input }) => input.requestId === interrupted.input.requestId).length, 1);
    mode = 'reply';
    await click('Autofill application');
    await status('completed');
    assert.equal(await page('document.querySelector("#agent").value'), responses.get(definition));
    const requestsBeforeRestriction = requests.length;
    await fixture('codex-background');
    await page(`document.querySelector('label[for="agent"]').append(' (Please do not use AI for any part of your application.)')`);
    await click('Scan Page');
    await text('The employer asks applicants to complete this application without AI.');
    await click('Autofill application');
    await eventually('profile filled with zero AI questions', () => ui(`
      document.querySelector('[aria-label="Autofill summary"]')?.textContent.includes('AI questions pending0') &&
      document.querySelector('#execution-report')?.dataset.executionStatus === 'COMPLETED'`));
    assert.equal(requests.length, requestsBeforeRestriction);
    assert.equal(await page('document.querySelector("#agent").value'), '');

    await fixture('codex-background');
    const experience = 'Please describe your 3+ years of professional experience delivering Go/Golang software to production.';
    await page(`(() => {
      document.querySelector('#agent').value = 'Existing required answer';
      document.querySelector('form').insertAdjacentHTML('beforeend',
        '<label>' + ${JSON.stringify(reactQuestion)} + '<textarea id="optional-definition"></textarea></label>' +
        '<label>' + ${JSON.stringify(project)} + '<textarea id="optional-project"></textarea></label>' +
        '<label>' + ${JSON.stringify(experience)} + '<textarea id="optional-experience"></textarea></label>');
      for (const input of document.querySelectorAll('input')) input.value = 'Already populated';
    })()`);
    const pending = (count) => ui(`document.querySelector('[aria-label="Autofill summary"]')?.textContent.includes('AI questions pending${count}')`);
    await click('Scan Page');
    await eventually('required-only mode has no pending questions', () => pending(0));
    assert.equal(await ui('document.querySelector(\'button[aria-label="Autofill application"]\').disabled'), true);
    await eventually('switch to all textareas', () => ui(`(() => {
      const select = [...document.querySelectorAll('select')].find(item => item.labels[0]?.textContent.startsWith('Textarea autofill mode'));
      if (!select || select.disabled) return false;
      select.value = 'ALL_TEXTAREAS';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`));
    await eventually('only optional questions enable autofill', async () => await pending(4) &&
      ui('!document.querySelector(\'button[aria-label="Autofill application"]\').disabled'));
    const beforeOptional = requests.length;
    await click('Autofill application');
    const optionalRun = await status('review-required');
    const optionalRequests = requests.slice(beforeOptional);
    assert.deepEqual(optionalRequests.map(({ input }) => input.questions.length).sort(), [1, 1, 1, 2]);
    for (const prompt of [project, experience]) {
      assert.ok(optionalRequests.some(({ input }) => input.questions.length === 1 && input.questions[0].question === prompt));
    }
    assert.ok(optionalRun.request.questions.every(({ required }) => !required));
    assert.ok(optionalRun.request.questions.some(({ originalQuestion }) => originalQuestion === experience));
    assert.equal(await page('document.querySelector("#optional-definition").value'), responses.get(reactQuestion));
    assert.equal(await page('document.querySelector("#optional-project").value'), projectEvidence);
    assert.equal(await page('document.querySelector("#optional-experience").value'), '');
    assert.equal(await page('document.querySelector("#agent").value'), 'Existing required answer');
    await eventually('only unresolved optional questions appear in Needs attention', () => ui(`(() => {
      const attention = document.querySelector('details[aria-label="Needs attention"]');
      return attention?.textContent.includes('Go/Golang') && attention.textContent.includes('Add verified experience using the requested technology.') &&
        !attention.textContent.includes(${JSON.stringify(reactQuestion)}) && !attention.textContent.includes(${JSON.stringify(definition)});
    })()`));
    await click('Undo Autofill');
    await eventually('optional answer restored without touching the existing required answer', () => page(`
      document.querySelector('#optional-definition').value === '' && document.querySelector('#optional-project').value === '' &&
        document.querySelector('#agent').value === 'Existing required answer'`));
    console.log('Chrome verified local API discovery, automatic native and React textarea writes, reversed mapping, partial results, tab and profile isolation, closed-panel generation, undo, cancellation, timeout, and safe worker retry.');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
