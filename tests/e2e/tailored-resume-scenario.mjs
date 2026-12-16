import assert from 'node:assert/strict';
import console from 'node:console';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sampleDocx, samplePdf } from '../fixtures/document-bytes.mjs';

const jobs = ['/fixture/ffffffff-0000-4000-8000-000000000001', '/fixture/ffffffff-0000-4000-8000-000000000002'];
const concurrentJobs = Array.from({ length: 5 }, (_, index) => '/fixture/ffffffff-0000-4000-8000-00000000001' + index);
const questions = ['Describe a professional project you delivered.', 'Describe a technical achievement.'];
const facts = ['I built a reporting dashboard using React.', 'I built an inventory portal using React.', 'I built a scheduling console using React.',
  'I built a billing dashboard using React.', 'I built a support portal using React.'];
const existing = 'Applicant wrote this on the website.';
export const tailoredResumeFixtures = Object.fromEntries([...jobs, ...concurrentJobs].flatMap((path, index) => {
  const title = ['Reporting Engineer', 'Inventory Engineer'][index] ?? 'Fixture Engineer ' + index;
  const overview = `<!doctype html><script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting', title, hiringOrganization: { name: 'Fixture Systems' }, description: 'Build internal reporting tools using React.',
  })}</script>`;
  return [[path, overview], [path + '/application', `<!doctype html><meta charset="utf-8">
    <h1 data-testid="job-title">${title}</h1><div data-company-name>Fixture Systems</div><form aria-label="Job application">
    <label>Name<input autocomplete="name" required></label><label>Email<input type="email" required></label>
    ${questions.map((question, index) => `<label>${question}<textarea id="q${index}" ${index === 0 ? 'required' : ''}></textarea></label>`).join('')}
    <label>Additional information<textarea id="manual">${existing}</textarea></label><button>Submit application</button>
    </form>`]];
}));

export async function exerciseTailoredResume({ id, root, panel, host, other, send, page, ui, text, click, eventually, ollamaModel, attachFixture, evaluate }) {
  const chats = [];
  const errors = [];
  let hold = false;
  let sendHeld;
  const server = createServer(async (incoming, outgoing) => {
    outgoing.setHeader('Access-Control-Allow-Origin', incoming.headers.origin ?? '*');
    outgoing.setHeader('Access-Control-Allow-Headers', 'content-type');
    outgoing.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    outgoing.setHeader('Content-Type', 'application/json');
    if (incoming.method === 'OPTIONS') { outgoing.writeHead(204).end(); return; }
    if (incoming.url === '/api/tags') { outgoing.end(JSON.stringify({ models: [{ name: ollamaModel }] })); return; }
    if (incoming.url === '/api/show') { outgoing.end(JSON.stringify({ details: { format: 'gguf' } })); return; }
    if (incoming.url !== '/api/chat') { outgoing.writeHead(404).end(); return; }
    try {
      let body = '';
      for await (const chunk of incoming) body += chunk;
      const request = JSON.parse(body);
      assert.equal(request.model, ollamaModel);
      const input = JSON.parse(request.messages[1].content);
      const matches = facts.filter((fact) => input.applicantSources.some(({ id, text }) => /^R\d+$/.test(id) && text.includes(fact)));
      assert.equal(matches.length, 1, 'Exactly one job resume must supply evidence.');
      assert.match(JSON.stringify(input), /internal reporting tools using React/i);
      const [fact] = matches;
      const source = input.applicantSources.find(({ text }) => text.includes(fact));
      const [{ question, questionId }] = input.questions;
      const answer = { questionId, status: 'ready', answer: fact, evidence: [source.id] };
      chats.push({ question, fact });
      const sendAnswer = () => outgoing.end(JSON.stringify({ done: true, message: { content: JSON.stringify({
        schemaVersion: 1, requestId: input.requestId, answers: [answer],
      }) } }));
      if (hold) sendHeld = sendAnswer;
      else sendAnswer();
    } catch (error) { errors.push(error.message); outgoing.writeHead(400).end(JSON.stringify({ error: error.message })); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const [profile, otherProfile] = await ui(`(async () => {
      const now = new Date().toISOString();
      const profiles = ['Fixture', 'Second'].map(name => ({ id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
        personal: { legalFirstName: name, legalLastName: 'Applicant', email: 'sample@example.test' } }));
      await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: profiles[0].id, profiles },
        'preferences.ai.v1': { provider: 'OLLAMA_LOCAL', model: ${JSON.stringify(ollamaModel)},
          endpoint: 'http://127.0.0.1:${server.address().port}' } });
      return profiles.map(({ id }) => id);
    })()`);
    const openJob = async (index, tracking = '') => {
      const url = 'https://jobs.ashbyhq.com' + jobs[index] + '/application' + tracking;
      await send('Page.bringToFront', {}, host);
      const navigation = await send('Page.navigate', { url }, host);
      assert.equal(navigation.errorText, undefined);
      await eventually('new job application', () => page(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`));
      await click('Scan Page');
      await text(index ? 'Inventory Engineer' : 'Reporting Engineer');
    };
    const fileInput = 'input:is([aria-label="Upload Tailored Resume"],[aria-label="Replace tailored resume"]):enabled';
    const upload = async (filename, contents, drop = false) => {
      await eventually('tailored resume chooser available', () => ui(`Boolean(document.querySelector(${JSON.stringify(fileInput)}))`));
      if (drop) {
        await ui(`(() => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([${JSON.stringify(contents)}], ${JSON.stringify(filename)}, { type: 'text/plain' }));
          document.querySelector(${JSON.stringify(fileInput)}).closest('label').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        })()`);
      } else {
        const path = join(root, filename);
        await writeFile(path, contents);
        const { root: { nodeId } } = await send('DOM.getDocument', {}, panel);
        const input = await send('DOM.querySelector', { nodeId, selector: fileInput }, panel);
        assert.ok(input.nodeId);
        await send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [path] }, panel);
      }
    };
    const associations = () => ui(`(async () => Object.entries(await chrome.storage.local.get(null))
      .filter(([key]) => key.startsWith('application.resume-association.v1.')).map(([, value]) => value.tailored).filter(Boolean))()`);
    const ready = async (filename) => {
      await eventually(`${filename} ready for AI`, () => ui(`document.body.innerText.includes(${JSON.stringify(`${filename} · Ready for AI`)})`), 180)
        .catch(async (error) => { throw new Error(`${error.message}. Resume controls: ${await ui(`Array.from(document.querySelectorAll('fieldset')).find(node => node.querySelector('legend')?.textContent === 'Tailored Resume')?.innerText`)}`); });
      const row = (await associations()).find((item) => item.filename === filename);
      assert.equal(row.profileId, profile);
      assert.equal(row.status, 'ready');
      assert.match(row.checksum, /^[a-f0-9]{64}$/);
      assert.ok(row.documentId && row.applicationId && row.uploadedAt);
      return row;
    };
    const getRun = () => ui(`(async () => Object.values(await chrome.storage.session.get(null))
      .find(value => value?.request?.scope?.profileId === ${JSON.stringify(profile)}))()`);
    const values = () => page(`['#q0','#q1','#manual'].map(id => document.querySelector(id).value)`);
    const fill = async (fact, button = 'Autofill application') => {
      const before = chats.length;
      await click(button);
      await eventually('both verified writes', async () => {
        const run = await getRun();
        if (chats.length > before && run?.status === 'failed') throw new Error(JSON.stringify({ errors, issues: run.issues, error: run.error }));
        return chats.length >= before + 2 && run?.status === 'completed' && run.execution?.results.filter((row) => row.verification === 'verified').length === 2;
      }, 225).catch(async (error) => {
        const run = await getRun();
        throw new Error(`${error.message} ${JSON.stringify({ errors, alerts: await ui(`Array.from(document.querySelectorAll('[role="alert"]'), node => node.textContent)`), status: run?.status, issues: run?.issues })}`);
      });
      assert.deepEqual(chats.slice(before).map(({ question, fact: evidence }) => [question, evidence]), questions.map((question) => [question, fact]));
      assert.deepEqual(await values(), [fact, fact, existing]);
    };

    await openJob(0, '?utm_source=first');
    await text('Upload Tailored Resume');
    await upload('reporting.pdf', samplePdf(facts[0]));
    const first = await ready('reporting.pdf');
    assert.equal(first.canonicalUrl, 'https://jobs.ashbyhq.com' + jobs[0] + '/application');
    await fill(facts[0]);

    await openJob(1);
    await text('Upload Tailored Resume');
    assert.equal(await ui('document.body.innerText.includes("reporting.pdf")'), false);
    await upload('inventory.docx', sampleDocx(facts[1]));
    const second = await ready('inventory.docx');
    assert.notEqual(first.applicationId, second.applicationId);
    await fill(facts[1]);

    await openJob(0, '?utm_campaign=return&gh_src=ignored');
    await ready('reporting.pdf');
    await ui(`(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      await chrome.storage.local.set({ applicantProfiles: { ...applicantProfiles, activeProfileId: ${JSON.stringify(otherProfile)} } });
    })()`);
    await text('Upload Tailored Resume');
    await ui(`(async () => {
      const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
      await chrome.storage.local.set({ applicantProfiles: { ...applicantProfiles, activeProfileId: ${JSON.stringify(profile)} } });
    })()`);
    await ready('reporting.pdf');

    hold = true;
    await click('Scan Page');
    await eventually('both unanswered questions are eligible', () => ui(`document.querySelector('[aria-label="Textarea AI diagnostics"]')
      ?.textContent.includes('AI questions pending2')`));
    await click('Autofill application');
    await eventually('Ollama request held during replacement', () => sendHeld, 180).catch(async (error) => {
      const run = await getRun();
      const alerts = await ui(`Array.from(document.querySelectorAll('[role="alert"]'), node => node.textContent)`);
      throw new Error(`${error.message} ${JSON.stringify({ errors, alerts, status: run?.status, issue: run?.error })}`);
    });
    await upload('scheduling.txt', facts[2], true);
    const updated = await ready('scheduling.txt');
    assert.notEqual(updated.revision, first.revision);
    await eventually('old generation was cancelled', async () => (await getRun())?.status === 'cancelled');
    hold = false;
    sendHeld();
    assert.deepEqual(await values(), ['', '', existing]);
    await fill(facts[2]);
    await upload('reporting-again.txt', facts[0], true);
    const textUpload = await ready('reporting-again.txt');
    await upload('same-reporting-text.txt', facts[0], true);
    assert.equal((await ready('same-reporting-text.txt')).documentId, textUpload.documentId);
    assert.deepEqual(await values(), [facts[2], facts[2], existing]);
    await fill(facts[0], 'Regenerate AI answers');
    await click('Undo Autofill');
    await eventually('undo preserved the applicant’s text', async () => JSON.stringify(await values()) === JSON.stringify(['', '', existing]));

    await upload('invalid.txt', ' ', true);
    await text('The document contains no readable text.');
    await click('Remove tailored resume');
    await text('Upload Tailored Resume');
    assert.equal((await associations()).length, 1);

    // Only the first two textareas exist when Autofill is clicked. The website
    // clears the first verified answer while the second inference is in flight.
    await openJob(0);
    await upload('reconciliation.txt', facts[0], true);
    await ready('reconciliation.txt');
    await page(`(() => {
      document.querySelector('[autocomplete="name"]').value = 'Fixture Applicant';
      document.querySelector('input[type=email]').value = 'sample@example.test';
    })()`);
    await click('Scan Page');
    const before = chats.length;
    hold = true;
    sendHeld = undefined;
    await click('Autofill application');
    const firstAnswer = await eventually('first question dispatched on an AI-only plan', () => sendHeld);
    firstAnswer();
    await eventually('second question dispatched after the first verified write',
      () => sendHeld !== firstAnswer && sendHeld);
    await page(`(() => {
      const first = document.querySelector('#q0');
      const replacement = first.cloneNode();
      replacement.value = '';
      first.replaceWith(replacement);
      const submit = document.querySelector('button[type="submit"],form > button');
      for (let i = 2; i < 6; i++) {
        const label = document.createElement('label');
        label.textContent = 'Describe a professional project you delivered for team ' + i + '.';
        const field = document.createElement(i === 5 ? 'div' : 'textarea');
        field.id = 'q' + i;
        if (i === 5) {
          field.setAttribute('contenteditable', 'plaintext-only');
          field.setAttribute('aria-label', label.textContent);
        }
        label.append(field);
        submit.before(label);
      }
    })()`);
    const serviceWorker = async () => (await send('Target.getTargets')).targetInfos.find((target) =>
      target.type === 'service_worker' && target.url === 'chrome-extension://' + id + '/background.js');
    const originalWorker = await eventually('worker before interruption', serviceWorker);
    await send('Page.navigate', { url: 'chrome-extension://' + id + '/manifest.json' }, other);
    await send('ServiceWorker.enable', {}, other);
    await send('ServiceWorker.stopAllWorkers', {}, other);
    await eventually('the worker stopped with an unfinished question', async () => (await serviceWorker())?.targetId !== originalWorker.targetId);
    hold = false;
    await ui(`chrome.runtime.sendMessage({ type: 'applypilot/ollama-connection' })`);
    const reconciled = await eventually('all six questions reconciled', async () => {
      const run = await getRun();
      if (chats.length >= before + 2 && ['failed', 'review-required'].includes(run?.status)) throw new Error(JSON.stringify(run.issues));
      return run?.status === 'completed' && run.request.questions.length === 6 && run;
    }, 225);
    assert.equal(chats.length - before, 7, 'Only the inference interrupted by worker suspension is repeated.');
    assert.equal(chats.slice(before).filter(({ question }) => question === questions[0]).length, 1,
      'Verified answer recovery reuses the existing draft.');
    assert.equal(Object.values(reconciled.fillAttempts).filter((count) => count === 2).length, 1);
    assert.equal(Object.keys(reconciled.filledValueRevisions).length, 6);
    assert.deepEqual(await page(`[...document.querySelectorAll('[id^="q"]')].map(field => field.value ?? field.innerText)`), Array(6).fill(facts[0]));
    await click('Undo Autofill');
    await eventually('Undo restored the six reconciled controls', () => page(`[...document.querySelectorAll('[id^="q"]')]
      .every(field => !(field.value ?? field.innerText)) && document.querySelector('#manual').value === ${JSON.stringify(existing)}`));

    await openJob(0);
    await ready('reconciliation.txt');
    await ui(`(async () => {
      const key = 'preferences.ai.v1';
      const settings = (await chrome.storage.local.get(key))[key];
      await chrome.storage.local.set({ [key]: { ...settings, textareaMode: 'REQUIRED_ONLY' } });
    })()`);
    await eventually('required-only mode excludes the optional question', () => ui(`document.querySelector('[aria-label="Textarea AI diagnostics"]')
      ?.textContent.includes('AI questions pending1')`));
    await click('Autofill application');
    await eventually('only the required textarea was filled', async () => {
      const run = await getRun();
      return run?.status === 'completed' && run.request.questions.length === 1;
    });
    assert.deepEqual(await values(), [facts[0], '', existing]);

    const beforeConcurrent = chats.length;
    const applications = [];
    hold = true;
    sendHeld = undefined;
    for (const [index, path] of concurrentJobs.entries()) {
      const target = await attachFixture();
      const url = 'https://jobs.ashbyhq.com' + path + '/application';
      await send('Page.navigate', { url }, target);
      await eventually('concurrent application loaded', () => evaluate(target, `location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`));
      await send('Page.bringToFront', {}, target);
      await click('Scan Page');
      await text('Fixture Engineer ' + (index + 2));
      const filename = 'concurrent-' + index + '.txt';
      await upload(filename, facts[index], true);
      await ready(filename);
      await click('Autofill application');
      applications.push({ target, url, answer: facts[index] });
      await eventually('each tab has an independent generation checkpoint', () => ui(`(async () =>
        Object.values(await chrome.storage.session.get(null)).some(run => run?.pageUrl === ${JSON.stringify(url)} &&
          run.status === 'generating'))()`));
    }
    const release = await eventually('first inference is held while four applications are queued', () => sendHeld);
    assert.equal(chats.length - beforeConcurrent, 1, 'Only one application may dispatch while Ollama is busy.');
    hold = false;
    release();
    await eventually('five concurrent runs reached a verified final state', async () => {
      const runs = await ui(`(async () => Object.values(await chrome.storage.session.get(null))
        .filter(run => ${JSON.stringify(applications.map(({ url }) => url))}.includes(run?.pageUrl)))()`);
      if (runs.some(({ status }) => status === 'failed')) throw new Error(JSON.stringify(runs.map(({ issues }) => issues)));
      return runs.length === 5 && runs.every(({ status }) => status === 'completed');
    }, 300);
    for (const { target, answer } of applications) {
      assert.deepEqual(await evaluate(target, `['#q0','#q1','#manual'].map(id => document.querySelector(id).value)`), [answer, '', existing]);
    }
    await click('Undo Autofill');
    const last = applications.at(-1);
    await eventually('Undo targets the active concurrent application', () => evaluate(last.target, `!document.querySelector('#q0').value`));
    assert.equal(await evaluate(applications[0].target, `document.querySelector('#q0').value`), applications[0].answer);
    assert.equal(chats.length - beforeConcurrent, 5);
    assert.deepEqual(errors, []);
    console.log('Chrome verified tailored PDF, DOCX and TXT, cancellation, regeneration, extraction errors, worker restart, six-question reconciliation, required-only mode, five isolated concurrent sessions and Undo.');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
