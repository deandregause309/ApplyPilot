import { readQueueStorage } from './queue-storage.mjs';
import assert from 'node:assert/strict';
import console from 'node:console';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

export async function exerciseOllama({ id, panel, host, other, send, page, ui, evaluate, text, click, fixture, eventually }) {
  const model = 'qwen2.5:0.5b';
  const definition = 'What is a registered agent and why is it important?';
  const reactQuestion = 'What is a database view?';
  const project = 'Describe a professional project you delivered.';
  const partialProject = 'Describe a professional project you delivered and who used it.';
  const projectGap = 'Identify who used the reporting dashboard.';
  const projectEvidence = 'I delivered an internal reporting dashboard.';
  const responses = new Map([
    [definition, 'Receives official notices.'],
    [reactQuestion, 'A database view presents a saved query — café.\nIt can simplify access to data.'],
    ['What is an index?', 'First sentence. Second sentence.'],
    ['What is a transaction?', 'An atomic unit of work.'],
    [project, projectEvidence],
    [partialProject, projectEvidence],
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
          { questionId, status: question === partialProject ? 'partial_evidence' : 'ready', answer: responses.get(question),
            ...(question === partialProject && { missingInformation: [projectGap] }), ...((question === project || question === partialProject) && {
            evidence: [input.applicantSources.find(({ text }) => text === responses.get(question))?.id],
          }) } :
          { questionId, status: 'needs_information', answer: '', missingInformation: ['Provide documented applicant experience.'] }),
      }) },
    })) };
    requests.push(request);
    if (mode === 'fail') outgoing.writeHead(500).end('{}');
    if (mode === 'reply') request.send();
    if (mode === 'isolated-failure') {
      if (input.questions[0]?.question === definition) outgoing.end(JSON.stringify({ done: true, message: { content: 'Malformed model output' } }));
      else request.send();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const panelUrl = 'chrome-extension://' + id + '/sidepanel.html';
  const getRun = (target = panel) => evaluate(target, `(async () => Object.values(await ${readQueueStorage})
    .filter(run => run?.request?.preferences.provider === 'OLLAMA_LOCAL')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0])()`);
  const status = (expected, target = panel, polls = 250) => eventually(expected + ' generation', async () => {
    const run = await getRun(target);
    return run?.status === expected && run;
  }, polls).catch(async (error) => {
    const run = await getRun(target);
    throw new Error(error.message + ': ' + JSON.stringify({ status: run?.status, error: run?.error,
      execution: run?.execution?.status, results: run?.execution?.results.map(({ status, verification }) => ({ status, verification })) }), { cause: error });
  });
  const submitted = () => page('document.querySelector("form")?.dataset.submissions');
  const uploadProjectResume = async (evidence = projectEvidence, filename = 'project.txt') => {
    await eventually('upload control enabled', () => ui(`(() => {
      const input = document.querySelector('input:is([aria-label="Upload Tailored Resume"],[aria-label="Replace tailored resume"]):enabled');
      if (!input) return false;
      const files = new DataTransfer();
      files.items.add(new File([${JSON.stringify(evidence)}], ${JSON.stringify(filename)}, { type: 'text/plain' }));
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`)).catch(async (error) => {
      throw new Error(error.message + ': ' + await ui(`document.body.innerText.slice(0, 1800)`), { cause: error });
    });
    await text(filename + ' · Ready for AI');
  };
  try {
    const [first, second] = await ui(`(async () => {
      const now = new Date().toISOString();
      const profiles = ['Fixture', 'Different'].map(name => ({ id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
        personal: { legalFirstName: name, legalLastName: 'Applicant', email: 'sample@example.test' },
        professional: { summary: ${JSON.stringify(projectEvidence)} } }));
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: profiles[0].id, profiles },
        'preferences.ai.v1': { provider: 'OLLAMA_LOCAL', endpoint: ${JSON.stringify(endpoint)}, timeoutSeconds: 20, textareaMode: 'ALL_TEXTAREAS' } });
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

    const concurrentFixtures = [[host, 'first-application', project, projectEvidence],
      [other, 'second-application', partialProject, 'I delivered a clinical appointment scheduling dashboard.']];
    for (const [target, name, question, evidence] of concurrentFixtures) {
      if (target === other) await ui(`(async () => {
        const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
        await chrome.storage.local.set({ applicantProfiles: { ...applicantProfiles, activeProfileId: ${JSON.stringify(second)} } });
      })()`);
      await fixture('codex-background', target === host ? 'https://jobs.lever.co' : 'https://career.fixture.invalid', target);
      await evaluate(target, `(() => {
        document.querySelector('label[for="agent"]').textContent = ${JSON.stringify(question)};
        document.querySelector('#optional').closest('label').remove();
      })()`);
      await click('Scan Page');
      await uploadProjectResume(evidence, name + '.txt');
      responses.set(question, evidence);
      await click('Autofill application');
      const persisted = await eventually('persisted ' + name, async () => {
        const run = await getRun();
        return run?.status === 'generating' && run.request.questions[0]?.originalQuestion === question && run;
      });
      assert.equal(await ui(`chrome.runtime.sendMessage(${JSON.stringify({ type: 'applypilot/ai-generation', action: 'generate',
        requestId: persisted.request.requestId, tabId: persisted.request.scope.tabId, profileId: persisted.request.scope.profileId,
        windowId: persisted.windowId })})`), true);
      if (target === host) await eventually('first concurrent model request', () => requests[0]).catch(async (error) => {
        const run = await getRun();
        throw new Error(error.message + ': ' + JSON.stringify({
          status: run?.status, error: run?.error, issues: run?.issues, stage: run?.processing?.stage,
        }), { cause: error });
      });
    }
    await send('Page.navigate', { url: 'about:blank' }, panel);
    await delay(1200);
    assert.equal(requests.length, 1, 'Only one application may send a model request at a time');
    mode = 'reply';
    requests[0].send();
    for (const [target, , question] of concurrentFixtures) {
      await eventually('independent textarea write', async () =>
        await evaluate(target, 'document.querySelector("#agent").value') === responses.get(question), 300).catch(async (error) => {
        await send('Page.navigate', { url: panelUrl }, panel);
        const runs = await ui(`(async () => Object.values(await ${readQueueStorage}).filter(row => row?.request).map(row => ({
          status: row.status, issues: row.issues, error: row.error, stage: row.processing?.stage, answers: row.answers
        })))()`);
        throw new Error(error.message + ' ' + JSON.stringify({ question, runs, dispatched: requests.map(({ input }) => input.questions[0]?.question) }));
      });
    }
    assert.equal(requests.length, 2);
    for (const [index, [, , , evidence]] of concurrentFixtures.entries()) {
      const sources = requests[index].input.applicantSources.map(({ text }) => text);
      assert.deepEqual(sources, [evidence]);
    }
    await send('Page.navigate', { url: panelUrl }, panel);
    for (const [target, , , evidence] of concurrentFixtures.toReversed()) {
      await send('Page.bringToFront', {}, target);
      const profileId = target === host ? first : second;
      await ui(`(async () => {
        const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
        await chrome.storage.local.set({ applicantProfiles: { ...applicantProfiles, activeProfileId: ${JSON.stringify(profileId)} } });
      })()`);
      assert.equal(await evaluate(target, 'document.querySelector("#agent").value'), evidence);
      await click('Undo Autofill', undefined, 240);
      await eventually('only the active application was restored', () => evaluate(target, '!document.querySelector("#agent").value'));
    }
    responses.set(partialProject, projectEvidence);
    mode = 'hold';
    requests.length = 0;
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
    await uploadProjectResume();
    await eventually('required and optional AI questions', () => ui(`(() => {
      const pending = [...document.querySelectorAll('[aria-label="Textarea AI diagnostics"] dt')]
        .find(node => node.textContent === 'AI questions pending')?.nextElementSibling?.textContent;
      return Number(pending) >= 5;
    })()`));
    await click('Autofill application');
    const firstRequest = await eventually('/api/chat batch', () => requests[0]);
    await text('Generating answer');
    assert.equal(firstRequest.body.model, model);
    assert.equal(firstRequest.body.stream, true);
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
    assert.equal(reviewed.captureDiagnostics ?? false, false);
    assert.equal(reviewed.draftAttempts, undefined);
    assert.equal(reviewed.lastPrompt, undefined);
    const questionsSent = requests.flatMap(({ input }) => input.questions.map(({ question }) => question));
    for (const expected of [definition, reactQuestion, 'Describe a past project.', 'What is an index?']) {
      assert.ok(questionsSent.includes(expected), JSON.stringify(questionsSent));
    }
    assert.ok(!questionsSent.includes('What is a transaction?'), 'A textarea populated before its turn needs no model request');
    assert.ok(reviewed.request.questions.some(({ required }) => !required));
    assert.equal(reviewed.execution.results.filter(({ status, verification }) => status === 'FILLED' && verification === 'verified').length, 2);
    assert.ok(reviewed.answers.some(({ status }) => status === 'needs_information'));
    assert.ok(reviewed.issues.some(({ code }) => code === 'invalid-answer'));
    const index = reviewed.request.questions.find(({ originalQuestion }) => originalQuestion === 'What is an index?');
    assert.equal(reviewed.questionAttempts[index.id].attempts, 3);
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
      return eventually('new generation request', () => requests[count]).catch(async (error) => {
        const run = await getRun(panel);
        const messages = await ui(`Array.from(document.querySelectorAll('[role="alert"], [role="status"]'), node => node.textContent)`);
        throw new Error(error.message + ': ' + JSON.stringify({ status: run?.status, error: run?.error, messages }), { cause: error });
      });
    };
    mode = 'fail';
    await start();
    assert.match((await status('failed')).error, /HTTP 500/);
    assert.equal(await page('document.querySelector("#agent").value'), '');
    mode = 'reply';
    await click('Autofill application');
    await status('completed');
    assert.equal(await page('document.querySelector("#agent").value'), responses.get(definition));

    await fixture('codex-background');
    await page(`(() => {
      const form = document.querySelector('form');
      form.dataset.submissions = '0';
      form.addEventListener('submit', event => {
        form.dataset.submissions = String(Number(form.dataset.submissions) + 1);
        event.preventDefault();
      });
      form.insertAdjacentHTML('beforeend',
        '<label>What is a database view?<textarea id="refused-draft" required></textarea></label>' +
        '<label>What is a transaction?<textarea id="remaining-draft" required></textarea></label>');
      const refused = document.getElementById('refused-draft');
      refused.addEventListener('input', () => { refused.value = ''; });
    })()`);
    await click('Scan Page');
    mode = 'isolated-failure';
    await click('Autofill application');
    const mixed = await status('review-required');
    const generationFailed = mixed.request.questions.find(({ originalQuestion }) => originalQuestion === definition);
    const fillFailed = mixed.request.questions.find(({ originalQuestion }) => originalQuestion === reactQuestion);
    assert.equal(mixed.questionsProcessed, 4);
    assert.ok(mixed.issues.some(({ code, questionId }) => questionId === generationFailed.id && ['generation-failed', 'invalid-response'].includes(code)));
    assert.ok(mixed.issues.some(({ code, questionId }) => questionId === fillFailed.id && code === 'execution-failed'));
    assert.deepEqual(await page(`['#agent', '#refused-draft', '#remaining-draft'].map(id => document.querySelector(id).value)`),
      ['', '', responses.get('What is a transaction?')]);
    assert.equal(await page('document.querySelector("#optional").value'), responses.get(reactQuestion));
    await click('Undo Autofill');
    await eventually('verified answer restored after the other questions failed', () => page('document.querySelector("#remaining-draft").value === ""'));
    assert.equal(await submitted(), '0');

    await fixture('codex-background');
    const extraQuestions = ['What is a transaction?', 'What is a database index?', 'What is a database trigger?'];
    responses.set(extraQuestions[1], 'An index helps a database locate rows efficiently.');
    responses.set(extraQuestions[2], 'A trigger runs automatically when a specified database event occurs.');
    await page(`(() => {
      const form = document.querySelector('form');
      for (const question of ${JSON.stringify(extraQuestions)}) {
        const label = document.createElement('label');
        label.textContent = question;
        label.append(document.createElement('textarea'));
        form.append(label);
      }
    })()`);
    mode = 'reply';
    await click('Autofill application');
    const five = await eventually('five answers verified after one click', async () => {
      const run = await getRun();
      return run?.status === 'completed' && run.request.questions.length === 5 && run;
    }, 400);
    assert.deepEqual(five.issues, []);
    assert.equal(Object.keys(five.filledValueRevisions).length, 5);
    assert.deepEqual(await page('[...document.querySelectorAll("textarea")].map(field => field.value)'),
      [definition, reactQuestion, ...extraQuestions].map((question) => responses.get(question)));
    await click('Undo Autofill');
    await eventually('all five verified answers restored', () => page('[...document.querySelectorAll("textarea")].every(field => !field.value)'));

    mode = 'hold';
    await start();
    await click('Stop Autofill');
    await status('cancelled');
    assert.equal(await page('document.querySelector("#agent").value'), '');

    const isolated = await start();
    const originalProfiles = await ui(`(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      const now = new Date().toISOString();
      await chrome.storage.local.set({ applicantProfiles: { ...applicantProfiles, profiles: applicantProfiles.profiles.map(profile =>
        profile.id === ${JSON.stringify(first)} ? { ...profile, updatedAt: now, contextUpdatedAt: now,
          professional: { summary: 'Verified profile edit during generation.' } } : profile) } });
      return applicantProfiles;
    })()`);
    isolated.send();
    assert.match((await status('failed')).error, /applicant/);
    assert.equal(await page('document.querySelector("#agent").value'), '');
    await ui(`chrome.storage.local.set({ applicantProfiles: ${JSON.stringify(originalProfiles)} })`);

    await ui(`(async () => {
      const { 'preferences.ai.v1': settings } = await chrome.storage.local.get('preferences.ai.v1');
      await chrome.storage.local.set({ 'preferences.ai.v1': { ...settings, timeoutSeconds: 5 } });
    })()`);
    await start();
    // Both questions can use their full five-second timeout on each attempt.
    assert.match((await status('failed', panel, 450)).error, /timed out/);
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
    mode = 'reply';
    await ui(`chrome.runtime.sendMessage({ type: 'applypilot/ollama-connection' })`);
    const restarted = await status('completed');
    const restartedQuestion = restarted.request.questions.find(({ originalQuestion }) => originalQuestion === definition);
    assert.equal(restarted.dispatchCounts[restartedQuestion.id], 2);
    assert.equal(requests.filter(({ input }) => input.requestId === interrupted.input.requestId).length, 1);
    assert.equal(await page('document.querySelector("#agent").value'), responses.get(definition));
    mode = 'hold';
    await fixture('standard');
    const beforeNavigation = await start();
    const registered = await getRun();
    await fixture('codex-background', 'https://jobs.lever.co');
    beforeNavigation.send();
    const interruptedRun = () => ui(`(async () => Object.values(await ${readQueueStorage})
      .find(row => row?.request?.requestId === ${JSON.stringify(registered.request.requestId)}))()`);
    await eventually('navigation invalidates the pending answer', async () => {
      const run = await interruptedRun();
      return run?.status === 'cancelled' || run?.status === 'failed' && /application (?:URL|document|tab) changed/i.test(run.error ?? '');
    }, 300).catch(async (error) => {
      const run = await interruptedRun();
      const queue = await ui(`chrome.runtime.sendMessage({ type: 'applypilot/application-queue', action: 'list' })`);
      const tabs = await ui(`(async () => (await chrome.tabs.query({})).map(({id, url, status}) => ({id, url, status})))()`);
      throw new Error(error.message + ': ' + JSON.stringify({ status: run?.status, error: run?.error, issues: run?.issues,
        tabId: run?.request.scope.tabId, stage: run?.processing, attempts: run?.dispatchCounts, queue, tabs }));
    });
    assert.equal(await page('document.querySelector("#agent").value'), '');
    mode = 'reply';
    const requestsBeforeRestriction = requests.length;
    await fixture('codex-background');
    await page(`document.querySelector('label[for="agent"]').append(' (Please do not use AI for any part of your application.)')`);
    await click('Scan Page');
    await text('The employer asks applicants to complete this application without AI.');
    await click('Autofill application');
    await eventually('profile filled with zero AI questions', () => ui(`
      document.querySelector('[aria-label="Textarea AI diagnostics"]')?.textContent.includes('AI questions pending0') &&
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
        '<label>' + ${JSON.stringify(partialProject)} + '<textarea id="optional-partial"></textarea></label>' +
        '<label>' + ${JSON.stringify(experience)} + '<textarea id="optional-experience"></textarea></label>');
      for (const input of document.querySelectorAll('input')) input.value = 'Already populated';
    })()`);
    const pending = (count) => ui(`document.querySelector('[aria-label="Textarea AI diagnostics"]')?.textContent.includes('AI questions pending${count}')`);
    await click('Scan Page');
    await text('Upload Tailored Resume');
    await uploadProjectResume();
    await eventually('only optional questions enable autofill', async () => await pending(5) &&
      ui('!document.querySelector(\'button[aria-label="Autofill application"]\').disabled'));
    const beforeOptional = requests.length;
    await click('Autofill application');
    const optionalRun = await eventually('current optional generation completed', async () => {
      const run = await getRun();
      return run?.status === 'review-required' &&
        run.request.questions.some(({ originalQuestion }) => originalQuestion === experience) && run;
    }, 400);
    const optionalRequests = requests.slice(beforeOptional);
    const sentQuestions = optionalRequests.map(({ input }) => {
      assert.equal(input.questions.length, 1);
      return input.questions[0].question;
    });
    assert.ok(sentQuestions.includes(project));
    assert.ok(!sentQuestions.includes(experience));
    assert.ok(optionalRun.request.questions.every(({ required }) => !required));
    assert.ok(optionalRun.request.questions.some(({ originalQuestion }) => originalQuestion === experience));
    assert.equal(await page('document.querySelector("#optional-definition").value'), responses.get(reactQuestion));
    assert.equal(await page('document.querySelector("#optional-project").value'), projectEvidence);
    assert.equal(await page('document.querySelector("#optional-partial").value'), projectEvidence);
    assert.equal(await page('document.querySelector("#optional-experience").value'), '');
    assert.equal(await page('document.querySelector("#agent").value'), 'Existing required answer');
    await eventually('mutually exclusive textarea totals after generation', () => ui(`(() => {
      const summary = new Map([...document.querySelectorAll('[aria-label="Autofill summary"] dt')].map(label =>
        [label.textContent, Number(label.nextElementSibling.textContent)]));
      return summary.get('Detected textareas') === 6 && summary.get('Filled textareas') === 5 &&
        summary.get('Existing or manual answers') === 1 && summary.get('Complete AI answers') === 3 &&
        summary.get('Filled but incomplete') === 1 && summary.get('Unresolved textareas') === 1 &&
        summary.get('Questions needing attention') === 2;
    })()`));
    await eventually('missing facts remain visible in diagnostics', () => ui(`(() => {
      const notes = document.querySelector('[aria-label="Missing information and field issues"]')?.textContent;
      return notes?.includes(${JSON.stringify(projectGap)}) && notes.includes('Add verified experience using the requested technology.');
    })()`));
    const regeneratedStart = requests.length;
    await click('Regenerate AI answers');
    await eventually('explicit regenerate starts a new request', async () => {
      const run = await getRun();
      return run?.request.requestId !== optionalRun.request.requestId && run;
    });
    const regenerated = await status('review-required');
    assert.ok(requests.slice(regeneratedStart).some(({ input }) => input.questions[0].question === partialProject));

    assert.equal(await page('document.querySelector("#optional-partial").value'), projectEvidence);
    assert.equal(await ui(`[...document.querySelectorAll('button')].some(button => ['Approve & Fill', 'Review answers'].includes(button.textContent))`), false);
    await click('Undo Autofill');
    await eventually('optional automatic answers restored without changing the existing answer', () => page(`
      document.querySelector('#optional-definition').value === '' && document.querySelector('#optional-project').value === '' &&
        document.querySelector('#optional-partial').value === '' && document.querySelector('#agent').value === 'Existing required answer'`));

    const legacyNote = 'Legacy pipeline error';
    const staleStart = requests.length;
    assert.ok(await ui(`navigator.locks.request(${JSON.stringify('background-ai-undo:' + regenerated.request.requestId)}, async () => {
      const cache = await ${readQueueStorage};
      const key = Object.keys(cache).find(key => cache[key]?.request?.requestId === ${JSON.stringify(regenerated.request.requestId)});
      if (!key) return false;
      delete cache[key].request.pipelineRevision;
      Object.assign(cache[key], { status: 'prompt-ready', error: ${JSON.stringify(legacyNote)} });
      await new Promise((resolve, reject) => {
        const opening = indexedDB.open('applypilot-documents', 2);
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const db = opening.result;
          const tx = db.transaction('applicationQueue', 'readwrite');
          tx.objectStore('applicationQueue').put({ key, value: cache[key], updatedAt: Date.now(),
            epoch: cache['application.queue.browser-session'] }, key);
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      });
      const channel = new BroadcastChannel('applypilot-application-queue');
      channel.postMessage(key);
      channel.close();
      return true;
    })`));
    await status('cancelled');
    assert.equal(requests.length, staleStart);
    await eventually('prior errors do not appear as current answers', () => ui(`!document.body.textContent.includes(${JSON.stringify(legacyNote)})`));
    console.log('Chrome verified local API discovery, automatic native and React textarea writes, reversed mapping, partial results, tab and profile isolation, closed-panel generation, undo, cancellation, timeout, and safe worker retry.');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
