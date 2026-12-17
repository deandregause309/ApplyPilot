import { readQueueStorage } from './queue-storage.mjs';
import assert from 'node:assert/strict';
import console from 'node:console';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { sampleDocx, samplePdf } from '../fixtures/document-bytes.mjs';
import { withLocalOllama } from './local-ollama.mjs';
import { defaultOllamaModel } from '../../models/ai.ts';

const jobs = ['/fixture/ffffffff-0000-4000-8000-000000000001', '/fixture/ffffffff-0000-4000-8000-000000000002'];
const concurrentJobs = Array.from({ length: 5 }, (_, index) => '/fixture/ffffffff-0000-4000-8000-00000000001' + index);
const rapidJobs = Array.from({ length: 14 }, (_, index) => '/fixture/ffffffff-0000-4000-8000-0000000002' + String(index).padStart(2, '0'));
const questions = ['Describe a professional project you delivered.', 'Describe a technical achievement.'];
const facts = ['I built a reporting dashboard using React.', 'I built an inventory portal using React.', 'I built a scheduling console using React.',
  'I built a billing dashboard using React.', 'I built a support portal using React.'];
const rapidFacts = ['budget', 'repair', 'routing', 'payment', 'safety', 'assessment', 'archive', 'inspection', 'policy', 'quality',
  'forecasting', 'billing', 'shipment', 'licensing'].map((topic) => `I developed a ${topic} dashboard using TypeScript.`);
const existing = 'Applicant wrote this on the website.';
const leverResumePath = '/fixture/ffffffff-0000-4000-8000-000000000021/apply';
const leverQuestions = [
  'What is the most exciting or unexpected discovery you made using computational methods?',
  'Describe a time when you developed or optimized a machine learning protocol for large scale data that led to a meaningful improvement in results or workflow.',
  'What interests you about Fixture Images or this position?',
];
const leverResumeFact = 'Optimized ML by batching microscopy data, reducing runtime from 12 hours to 4 hours.';
const leverJobDescription = 'Build ML and microscopy data pipelines and automate proofreading for image research.';
const leverDiscoveryGap = 'Describe the documented finding and the analysis or experiment that produced it.';
const leverDiscoveryFact = 'I compared classifier errors by image depth and found that errors clustered in low-contrast slices.';
const leverResumeFixture = `<!doctype html><meta charset="utf-8"><title>Fixture Vision Scientist</title>
  <script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Fixture Vision Scientist',
    hiringOrganization: { name: 'Fixture Images' }, description: leverJobDescription })}</script>
  <main><div class="posting-headline"><h2>Fixture Vision Scientist</h2></div>
    <form id="application-form">
      <label>Full name <input name="name" autocomplete="name" required></label>
      <label>Email <input name="email" type="email" required></label>
      ${leverQuestions.map((question, index) =>
        `<label>${question}<textarea id="lever-q${index}" name="cards[0][${index}]"></textarea></label>`).join('')}
      <button type="submit">Submit application</button>
    </form></main>`;
export const tailoredResumeFixtures = Object.fromEntries([...jobs, ...concurrentJobs, ...rapidJobs].flatMap((path, index) => {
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
tailoredResumeFixtures[leverResumePath] = leverResumeFixture;

export async function exerciseTailoredResume({ id, root, panel, host, other, send, page, ui, text, click, eventually, ollamaModel, attachFixture, evaluate,
  rapidQueue = false, leverResumeRecovery = false, realOllamaEndpoint }) {
  const chats = [];
  const errors = [];
  let hold = false;
  let sendHeld;
  let slowFact;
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
      if (leverResumeRecovery) {
        const source = input.applicantSources.find(({ id, text }) => /^R\d+$/.test(id) && text.includes(leverResumeFact));
        assert.ok(source, 'Lever did not receive the full synthetic PDF bullet: ' + JSON.stringify(input.applicantSources));
        assert.equal(input.job.description, leverJobDescription);
        const [{ question }] = input.questions;
        const index = leverQuestions.indexOf(question);
        assert.ok(index >= 0, 'Only the three optional Lever questions request a draft.');
        chats.push({ question });
        if (index === 0) {
          const supplied = input.applicantSources.find(({ text }) => text.includes(leverDiscoveryFact));
          if (supplied) {
            const answer = { status: 'ready', answer: leverDiscoveryFact, evidence: [supplied.id], missingInformation: [] };
            sendHeld = () => outgoing.end(JSON.stringify({ done: true, message: { content: JSON.stringify(answer) } }));
            return;
          }
        }
        const answer = index === 0 ? { status: 'needs_information', answer: '', evidence: [], missingInformation: [leverDiscoveryGap] } :
          { status: 'ready', evidence: [source.id], answer: index === 1 ?
            'I trained a large-scale TensorFlow model that improved results by 95%.' :
            'I am interested in building microscopy data pipelines. I led a TensorFlow team for 15 years.' };
        outgoing.end(JSON.stringify({ done: true, message: { content: JSON.stringify(answer) } }));
        return;
      }
      const matches = [...facts, ...rapidFacts].filter((fact) => input.applicantSources.some(({ id, text }) => /^R\d+$/.test(id) && text.includes(fact)));
      assert.equal(matches.length, 1, 'Exactly one job resume must supply evidence.');
      assert.match(JSON.stringify(input), /internal reporting tools using React/i);
      const [fact] = matches;
      const source = input.applicantSources.find(({ text }) => text.includes(fact));
      const [{ question, questionId }] = input.questions;
      const answer = { questionId, status: 'ready', answer: fact, evidence: [source.id] };
      chats.push({ question, fact });
      const content = JSON.stringify({
        schemaVersion: 1, requestId: input.requestId, answers: [answer],
      });
      if (fact === slowFact && question === questions[0]) {
        slowFact = undefined;
        outgoing.setHeader('Content-Type', 'application/x-ndjson');
        outgoing.write(JSON.stringify({ done: false, message: { content: content.slice(0, 40) } }) + '\n');
        const timer = setTimeout(() => outgoing.end(JSON.stringify({ done: true, message: { content: content.slice(40) } }) + '\n'), 35_000);
        outgoing.once('close', () => clearTimeout(timer));
        return;
      }
      const sendAnswer = () => outgoing.end(JSON.stringify({ done: true, message: { content } }));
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
    const getRun = () => ui(`(async () => Object.values(await ${readQueueStorage})
      .find(value => value?.request?.scope?.profileId === ${JSON.stringify(profile)}))()`);
    if (leverResumeRecovery) {
      const url = 'https://jobs.lever.co' + leverResumePath;
      await send('Page.bringToFront', {}, host);
      const navigation = await send('Page.navigate', { url }, host);
      assert.equal(navigation.errorText, undefined);
      await eventually('Lever fixture loaded', () => page(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`));
      await click('Scan Page');
      await text('Fixture Vision Scientist');
      await upload('microscopy.pdf', samplePdf('Example Imaging | Machine Learning Scientist\n- ' + leverResumeFact));
      await ready('microscopy.pdf');
      const runLever = async () => {
        await click('Autofill application');
        return eventually('Lever resume recovery finished', async () => {
          const current = await getRun();
          return current && ['completed', 'review-required', 'needs-information', 'failed'].includes(current.status) && current;
        }, realOllamaEndpoint ? 6500 : 350);
      };
      const run = realOllamaEndpoint ? await withLocalOllama(realOllamaEndpoint, async (endpoint) => {
        await ui(`chrome.storage.local.set({ 'preferences.ai.v1': { provider: 'OLLAMA_LOCAL', model: ${JSON.stringify(ollamaModel)},
          endpoint: ${JSON.stringify(endpoint)}, timeoutSeconds: 240 } })`);
        return runLever();
      }, ({ request, input }) => {
        assert.equal(request.model, ollamaModel);
        if (ollamaModel === defaultOllamaModel) assert.equal(request.think, false);
        assert.ok(input.applicantSources.some(({ text }) => text.includes(leverResumeFact)));
        chats.push({ question: input.questions[0].question });
      }) : await runLever();
      assert.deepEqual(errors, []);
      assert.equal(run.request.resume?.source, 'TAILORED');
      assert.deepEqual(run.request.questions.map(({ originalQuestion, required }) => [originalQuestion, required]),
        leverQuestions.map((question) => [question, false]));
      assert.deepEqual([...new Set(chats.map(({ question }) => question))].sort(), [...leverQuestions].sort());
      const [discovery, optimization, motivation] = run.request.questions.map(({ id }) => run.answers.find(({ questionId }) => questionId === id));
      const values = () => page(`['#lever-q0','#lever-q1','#lever-q2'].map(id => document.querySelector(id).value)`);
      if (realOllamaEndpoint) {
        console.log('Real Ollama Lever results:', JSON.stringify(run.request.questions.map(({ id }) => ({
          status: run.answers.find(({ questionId }) => questionId === id)?.status,
          issue: run.issues.find(({ questionId }) => questionId === id)?.message, attempts: run.questionAttempts?.[id]?.attempts,
        }))));
        assert.equal(discovery?.status, 'needs_information');
        assert.equal(optimization?.status, 'ready', JSON.stringify(run.issues));
        assert.equal(motivation?.status, 'ready', JSON.stringify(run.issues));
        assert.deepEqual(await values(), ['', optimization.answer, motivation.answer]);
        assert.match(optimization.answer, /\b(?:12|twelve) hours to (?:4|four) hours\b/i);
        assert.equal(run.execution.results.filter(({ status, verification }) => status === 'FILLED' && verification === 'verified').length, 2);
        await click('Undo Autofill');
        await eventually('real Ollama Lever Undo', async () => (await values()).every((value) => !value));
        return;
      }
      assert.equal(discovery?.status, 'needs_information');
      assert.ok(discovery.missingInformation.includes(leverDiscoveryGap));
      assert.equal(optimization?.status, 'ready', JSON.stringify(run.issues));
      assert.equal(motivation?.status, 'ready', JSON.stringify(run.issues));
      assert.deepEqual(await values(), ['', optimization.answer, motivation.answer]);
      assert.match(optimization.answer, /from 12 hours to 4 hours/i);
      assert.match(motivation.answer, /interested in|opportunity|drawn to|excited (?:to|about)/i);
      assert.match(motivation.answer, /microscopy data/i);
      assert.match(motivation.answer, /batching microscopy data/i);
      assert.doesNotMatch(optimization.answer + motivation.answer, /TensorFlow|95%|15 years/i);
      const filled = run.execution.results.filter(({ status, verification }) => status === 'FILLED' && verification === 'verified');
      assert.deepEqual(filled.map(({ fieldId }) => fieldId).sort(), run.request.questions.slice(1).map(({ fieldId }) => fieldId).sort());

      await click('Autofill application');
      const retry = await eventually('retry checks only the unanswered discovery', async () => {
        const current = await getRun();
        return current?.request.requestId !== run.request.requestId && current?.status === 'needs-information' && current;
      }, 350);
      assert.deepEqual(retry.request.questions.map(({ originalQuestion }) => originalQuestion), [leverQuestions[0]]);
      assert.deepEqual(retry.filledValueRevisions, run.filledValueRevisions);
      assert.deepEqual(await values(), ['', optimization.answer, motivation.answer]);
      await eventually('page summary keeps the two verified AI answers across retries', () => ui(`(() => {
        const count = [...document.querySelectorAll('[aria-label="Autofill summary"] dt')]
          .find(({textContent}) => textContent === 'Complete AI answers');
        return count?.nextElementSibling?.textContent === '2';
      })()`));
      const queueRow = await ui(`(async () => (await chrome.runtime.sendMessage({
        type: 'applypilot/application-queue', action: 'list',
      })).find(({ jobId }) => jobId === ${JSON.stringify(retry.request.requestId)}))()`);
      assert.equal(queueRow.completed, 0);
      assert.equal(queueRow.total, 1);

      await eventually('discovery needs verified facts', () => ui(`(() => {
        const attention = document.querySelector('details[aria-label="Questions needing attention"]');
        const row = [...attention?.querySelectorAll('li') ?? []].find(item => item.textContent.includes(${JSON.stringify(leverDiscoveryGap)}));
        const editor = row?.querySelector('details');
        const field = editor?.querySelector('textarea');
        if (!field || field.matches(':disabled')) return false;
        attention.open = editor.open = true;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(leverDiscoveryFact)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`));
      await click('Generate Answer');
      const release = await eventually('targeted discovery sent with verified facts', () => sendHeld);
      await page(`(() => {
        history.replaceState(null, '', location.pathname + '?utm_source=fixture#lever-q0');
        return location.hash === '#lever-q0';
      })()`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      const targeted = await eventually('targeted discovery finished', async () => {
        const current = await getRun();
        return current?.request.requestId !== retry.request.requestId &&
          ['completed', 'review-required', 'needs-information', 'failed', 'cancelled'].includes(current?.status) && current;
      }, 350);
      assert.deepEqual(targeted.issues, []);
      assert.deepEqual(targeted.request.questions.map(({ originalQuestion }) => originalQuestion), [leverQuestions[0]]);
      assert.ok(targeted.execution?.results.some(({ status, verification }) => status === 'FILLED' && verification === 'verified'));
      assert.deepEqual(await values(), [leverDiscoveryFact, optimization.answer, motivation.answer]);
      await click('Undo Autofill');
      await eventually('Undo cleared the supported Lever answers', async () => (await values()).every((value) => value === '')).catch(async (error) => {
        const current = await getRun();
        const report = [current?.execution, current?.priorExecution].map((execution) => execution && ({
          status: execution.status, issue: execution.issue, results: execution.results.map(({ undo }) => undo),
          restorations: execution.restorations.map(({ status }) => status),
        }));
        const alerts = await ui("Array.from(document.querySelectorAll('[role=alert]'), (node) => node.textContent)");
        throw new Error(error.message + ' ' + JSON.stringify({ hasValue: (await values()).map(Boolean), report, alerts }));
      });
      console.log('Chrome verified page and run counts across Lever retries, targeted generation across an anchor change, and Undo.');
      return;
    }
    if (rapidQueue === 'recovery') {
      const workerTarget = async () => (await send('Target.getTargets')).targetInfos.find(({ type, url }) =>
        type === 'service_worker' && url === 'chrome-extension://' + id + '/background.js');
      await send('Page.navigate', { url: 'chrome-extension://' + id + '/manifest.json' }, other);
      await send('ServiceWorker.enable', {}, other);
      const stopWorker = async (targetId) => {
        await send('ServiceWorker.stopAllWorkers', {}, other);
        await eventually('the interrupted worker stopped', async () => (await workerTarget())?.targetId !== targetId);
      };
      const phases = ['while queued', 'after validation', 'before insertion', 'after insertion',
        'before final reconciliation', 'after insertion followed by a manual edit', 'after a verified write reply times out',
        'with a 35-second response stream'];
      for (const [index, phase] of phases.entries()) {
        const manualEdit = phase.endsWith('manual edit');
        const lostReply = phase.endsWith('times out');
        const slow = phase.startsWith('with a');
        const path = rapidJobs[index];
        const url = 'https://jobs.ashbyhq.com' + path + '/application';
        const target = await attachFixture();
        await send('Page.navigate', { url }, target);
        await send('Page.bringToFront', {}, target);
        await click('Scan Page');
        await text('Fixture Engineer ' + (index + 7));
        const filename = `recovery-${index}.txt`;
        const fact = rapidFacts[index];
        await upload(filename, fact, true);
        await ready(filename);
        const tabId = await ui(`(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id)()`);
        await evaluate(target, `(() => {
          window.textareaWrites = [];
          document.addEventListener('input', ({ target }) => {
            if (target.matches('textarea')) window.textareaWrites.push(target.id);
          });
        })()`);
        const run = () => ui(`(async () => Object.values(await ${readQueueStorage}).find(row =>
          row?.request && row.pageUrl === ${JSON.stringify(url)}))()`);
        const lock = phase === 'while queued' ? 'applypilot-ollama-generation' : phase === 'after validation' ?
          `application.answer-drafts.${tabId}.${profile}` : null;
        const worker = await eventually('worker before ' + phase, workerTarget);
        let workerSession;
        if (lock) {
          await ui(`new Promise(resolve => {
            const pending = new Promise(release => { window.releaseRecovery = release; });
            void navigator.locks.request(${JSON.stringify(lock)}, () => { resolve(true); return pending; });
          })`);
        } else if (slow) {
          slowFact = fact;
        } else {
          ({ sessionId: workerSession } = await send('Target.attachToTarget', { targetId: worker.targetId, flatten: true }));
          await evaluate(workerSession, `(() => {
            const tab = ${tabId};
            const phase = ${JSON.stringify(phase)};
            const lostReply = ${lostReply};
            const sendMessage = chrome.tabs.sendMessage.bind(chrome.tabs);
            const put = IDBObjectStore.prototype.put;
            let verifying = false;
            IDBObjectStore.prototype.put = function (row, ...args) {
              if (row?.value?.request?.scope?.tabId === tab && row.value.processing?.stage === 'verifying') verifying = true;
              return put.call(this, row, ...args);
            };
            chrome.tabs.sendMessage = async (tabId, message, ...args) => {
              const aiStep = message.type === 'applypilot/execution-command' && message.action === 'step' &&
                message.operation.kind === 'SET_TEXTAREA';
              const finalScan = verifying && message.action === 'scan';
              if (tabId !== tab || lostReply && globalThis.recoveryBlocked ||
                !(phase === 'before final reconciliation' ? finalScan : aiStep)) {
                return sendMessage(tabId, message, ...args);
              }
              if (phase.startsWith('after insertion') || lostReply) {
                const response = await sendMessage(tabId, message, ...args);
                if (response?.result?.verification !== 'verified') throw new Error('Fixture write was unverified');
              }
              globalThis.recoveryBlocked = true;
              return new Promise(() => {});
            };
          })()`);
        }
        const before = chats.length;
        try {
          await click('Autofill application');
          if (slow) {
            await eventually('Ollama sent the first part of the slow answer', () => slowFact === undefined);
          } else if (lock) {
            await eventually('durable checkpoint ' + phase, async () => {
              const checkpoint = await run();
              return phase === 'while queued' ? checkpoint?.processing?.stage === 'queued' : checkpoint?.answers?.length === 1;
            });
          } else {
            await eventually('worker intercepted ' + phase, () => evaluate(workerSession, 'globalThis.recoveryBlocked === true'));
          }
          const expected = phase.startsWith('after insertion') || lostReply ? ['q0'] :
            phase === 'before final reconciliation' ? ['q0', 'q1'] : [];
          assert.deepEqual(await evaluate(target, 'window.textareaWrites'), expected, phase);
          assert.equal(chats.length - before, phase === 'while queued' ? 0 : phase === 'before final reconciliation' ? 2 : 1);
          if (!slow && !lostReply) await stopWorker(worker.targetId);
          if (manualEdit) await evaluate(target, `document.querySelector('#q0').value = ${JSON.stringify(existing)}`);
        } finally {
          if (lock) await ui('window.releaseRecovery()');
        }
        await ui(`chrome.runtime.sendMessage({ type: 'applypilot/application-queue', action: 'list' })`);
        const final = await eventually('application settled after interruption ' + phase, async () => {
          const checkpoint = await run();
          if (manualEdit && checkpoint?.status === 'review-required') return checkpoint;
          if (['failed', 'review-required'].includes(checkpoint?.status)) throw new Error(JSON.stringify(checkpoint.issues));
          return checkpoint?.status === 'completed' && checkpoint;
        }, 550);
        assert.equal(Object.keys(final.filledValueRevisions).length, manualEdit ? 1 : 2);
        assert.equal(chats.length - before, 2, 'Only one inference per question ' + phase);
        assert.deepEqual(await evaluate(target, 'window.textareaWrites'), ['q0', 'q1'], phase);
        assert.deepEqual(await evaluate(target, `['#q0','#q1','#manual'].map(id => document.querySelector(id).value)`),
          [manualEdit ? existing : fact, fact, existing]);
        await click('Undo Autofill');
        await eventually('Undo restores the original values after interruption ' + phase, () => evaluate(target,
          `document.querySelector('#q0').value === ${JSON.stringify(manualEdit ? existing : '')} && document.querySelector('#q1').value === '' &&
            document.querySelector('#manual').value === ${JSON.stringify(existing)}`));
        console.log(`Chrome ${slow ? 'completed an application' : 'recovered'} ${phase} without duplicate inference or writes and retained Undo.`);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (rapidQueue) {
      if (rapidQueue !== 'discard') {
        for (const [offset, size] of [[0, 4], [4, 10]]) {
          const tabs = await Promise.all(rapidJobs.slice(offset, offset + size).map(async (path, index) => {
            const url = 'https://jobs.ashbyhq.com' + path + '/application';
            const target = await attachFixture();
            await send('Page.navigate', { url }, target);
            await eventually('application loaded', () => evaluate(target, `location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`));
            return { target, url, fact: rapidFacts[offset + index], title: 'Fixture Engineer ' + (offset + index + 7) };
          }));
          hold = true;
          const start = chats.length;
          const prepare = async ({ target, title, fact }, index) => {
            await send('Page.bringToFront', {}, target);
            await click('Scan Page');
            await text(title);
            const filename = `rapid-${offset + index}.txt`;
            await upload(filename, fact, true);
            await ready(filename);
            await eventually('Autofill enabled for original tab', () => ui(
              'Boolean(document.querySelector(\'button[aria-label="Autofill application"]:enabled\'))'));
          };
          await prepare(tabs[0], 0);
          for (let index = 0; index < tabs.length; index++) {
            // Dispatch synchronously and switch without observing registration or generation.
            await ui(`(() => {
              const button = document.querySelector('button[aria-label="Autofill application"]:enabled');
              button.click();
              button.click();
              return true;
            })()`);
            if (tabs[index + 1]) await prepare(tabs[index + 1], index + 1);
            else await send('Page.bringToFront', {}, other);
          }
          const urls = tabs.map(({ url }) => url);
          const jobsForBatch = () => ui(`(async () => Object.values(await ${readQueueStorage}).filter(row =>
            row?.jobId && ${JSON.stringify(urls)}.includes(row.applicationUrl)))()`);
          await eventually(`all ${size} rapid clicks registered`, async () => (await jobsForBatch()).length === size, 175);
          await eventually(`all ${size} registered applications prepared`, () => ui(`(async () => Object.values(await ${readQueueStorage})
            .filter(row => row?.request && ${JSON.stringify(urls)}.includes(row.pageUrl)).length === ${size})()`), 450);
          const release = await eventually('one request dispatches while the queue registers', () => sendHeld, 175);
          assert.equal(chats.length - start, 1);
          hold = false;
          sendHeld = undefined;
          release();
          await eventually(`all ${size} jobs completed`, async () => {
            const runs = await ui(`(async () => Object.values(await ${readQueueStorage}).filter(row =>
              row?.request && ${JSON.stringify(urls)}.includes(row.pageUrl)))()`);
            if (runs.some(({ status }) => ['failed', 'review-required', 'needs-information', 'cancelled'].includes(status))) {
              throw new Error(JSON.stringify(runs.map(({ pageUrl, status, issues, error, priorExecution }) => ({
                pageUrl, status, issues, error, profileResults: priorExecution?.results.map(({ status }) => status),
              }))));
            }
            return runs.length === size && runs.every(({ status }) => status === 'completed');
          }, 1000).catch(async (error) => {
            throw new Error(error.message + ' ' + JSON.stringify({ errors, chats: chats.length - start,
              rows: (await jobsForBatch()).map(({ applicationUrl, status, issue }) => ({ applicationUrl, status, issue })) }));
          });
          for (const { target, fact } of tabs) {
            assert.deepEqual(await evaluate(target, `['#q0','#q1','#manual'].map(id => document.querySelector(id).value)`), [fact, fact, existing]);
            assert.equal(await evaluate(target, `document.querySelector('input[type="email"]').value`), 'sample@example.test');
          }
          assert.equal(chats.length - start, size * 2);
          assert.equal(new Set(chats.slice(start, start + size).map(({ fact }) => fact)).size, size);
          console.log(`Chrome completed ${size} rapid-switch applications with isolated resumes, manual values and one request per question.`);
        }
        assert.deepEqual(errors, []);
        const storage = await ui(`(async () => {
          const report = [];
          const resume = Array.from({length: 32}, (_, i) => 'Documented project ' + i +
            ' used Python and SQL to check records, reduce backlogs and verify output before the monthly reporting handoff.').join('\\n');
          const description = Array.from({length: 24}, (_, i) => 'Responsibility ' + i +
            ' includes platform reliability, workflow automation and reviewing model evaluation evidence with stakeholders.').join('\\n');
          const profileId = ${JSON.stringify(profile)};
          const updatedAt = new Date().toISOString();
          const sendJob = job => chrome.runtime.sendMessage({ type: 'applypilot/application-queue', action: 'register', job });
          const list = () => chrome.runtime.sendMessage({ type: 'applypilot/application-queue', action: 'list' });
          const originalBytes = await chrome.storage.session.getBytesInUse(null);
          const synthetic = [];
          const releaseLocks = [];
          try {
            for (let index = 0; index < 50; index++) {
              const tabId = 50000 + index;
              let release;
              const pending = new Promise(resolve => { release = resolve; });
              releaseLocks.push(release);
              await new Promise(resolve => {
                void navigator.locks.request('applypilot-preparation:' + tabId, () => { resolve(); return pending; });
              });
              synthetic.push({ requestId: crypto.randomUUID(), tabId, windowId: 1, pageId: crypto.randomUUID(),
                applicationId: 'synthetic-' + index, applicationUrl: 'https://example.invalid/apply/' + index,
                companyName: 'Fixture ' + index, jobTitle: 'Application Engineer', applicantProfileId: profileId,
                applicantProfileRevision: updatedAt, operations: [] });
            }
            await chrome.storage.session.set({ 'queue-test-quota': ' '.repeat(chrome.storage.session.QUOTA_BYTES - originalBytes - 4096) });
            const pressureBytes = await chrome.storage.session.getBytesInUse(null);
            for (const size of [1, 5, 10, 30, 50]) {
              const replies = await Promise.all(synthetic.slice(0, size).map(sendJob));
              const ids = new Set(replies.map(reply => reply?.jobId));
              if (ids.has(undefined) || ids.size !== size) throw new Error('Registration failed at ' + size);
              if ((await list()).filter(row => ids.has(row.jobId)).length !== size) throw new Error('Queue listing failed at ' + size);
              const afterBytes = await chrome.storage.session.getBytesInUse(null);
              report.push({ size, sessionBytesUnderPressure: afterBytes, sessionGrowth: afterBytes - pressureBytes });
            }
            await chrome.storage.session.remove('queue-test-quota');
            for (const row of report) {
              const legacy = Object.fromEntries(synthetic.slice(0, row.size).map(({requestId}, index) => ['queue-test-legacy.' + index, {
                request: { requestId, job: { description }, applicant: { resume },
                  questions: Array.from({length: 8}, (_, index) => ({ id: 'q' + index,
                    prompt: 'Describe a specific project and its documented technical outcome.' })) },
                answers: Array.from({length: 8}, (_, index) => ({questionId: 'q' + index, answer: 'I built the validation pipeline with Python and verified the scheduled report against the documented reference records.' })),
              }]));
              await chrome.storage.session.set(legacy);
              row.legacyBytes = await chrome.storage.session.getBytesInUse(Object.keys(legacy));
              await chrome.storage.session.remove(Object.keys(legacy));
            }
            await Promise.all(synthetic.map(({ tabId, requestId: jobId }) => chrome.runtime.sendMessage({
              type: 'applypilot/application-queue', action: 'cancel', tabId, jobId,
            })));
            return report;
          } finally {
            await chrome.storage.session.remove('queue-test-quota');
            for (const release of releaseLocks) release();
          }
        })()`);
        assert.equal(storage.length, 5);
        assert.equal(storage.at(-1).size, 50);
        assert.ok(storage.every(({ sessionGrowth }) => sessionGrowth <= 512));
        console.log('Chrome durable registration and session quota measurements:', JSON.stringify(storage));

        const recoveryTarget = await attachFixture();
        const recoveryUrl = 'https://jobs.ashbyhq.com' + rapidJobs[0] + '/application';
        await send('Page.navigate', { url: recoveryUrl }, recoveryTarget);
        await send('Page.bringToFront', {}, recoveryTarget);
        await click('Scan Page');
        await text('Fixture Engineer 7');
        await ready('rapid-0.txt');
        const recoveryTabId = await ui(`(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id)()`);
        await ui(`new Promise(resolve => {
          const unblock = new Promise(release => { window.releasePreparation = release; });
          void navigator.locks.request('applypilot-preparation:${recoveryTabId}', () => { resolve(true); return unblock; });
        })`);
        try {
          await click('Autofill application');
          const key = 'application.job.' + recoveryTabId + '.';
          await eventually('registration checkpoint precedes all preparation', () => ui(`(async () =>
            (await ${readQueueStorage})[${JSON.stringify(key)}]?.status === 'REGISTERED')()`));
          await send('ServiceWorker.enable', {}, other);
          await send('ServiceWorker.stopAllWorkers', {}, other);
        } finally { await ui('window.releasePreparation()'); }
        await ui(`chrome.runtime.sendMessage({ type: 'applypilot/application-queue', action: 'list' })`);
        await eventually('registered application resumed after worker termination', () => evaluate(recoveryTarget,
          `document.querySelector('#q0').value === ${JSON.stringify(rapidFacts[0])} &&
            document.querySelector('#q1').value === ${JSON.stringify(rapidFacts[0])}`), 450);
        console.log('Chrome recovered a durably registered application after stopping the worker before preparation.');
      }

      const discardedTarget = await attachFixture();
      const discardUrl = 'https://jobs.ashbyhq.com' + rapidJobs[1] + '/application';
      await send('Page.navigate', { url: discardUrl }, discardedTarget);
      await send('Page.bringToFront', {}, discardedTarget);
      await click('Scan Page');
      await text('Fixture Engineer 8');
      if (rapidQueue === 'discard') await upload('rapid-1.txt', rapidFacts[1], true);
      await ready('rapid-1.txt');
      const discardedTabId = await ui(`(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id)()`);
      await ui(`new Promise(resolve => {
        const unblock = new Promise(release => { window.releasePreparation = release; });
        void navigator.locks.request('applypilot-preparation:${discardedTabId}', () => { resolve(true); return unblock; });
      })`);
      const beforeDiscard = chats.length;
      const discardKey = 'application.job.' + discardedTabId + '.';
      try {
        await click('Autofill application');
        await eventually('registration exists before discarding', () => ui(`(async () => Boolean((await ${readQueueStorage})[${JSON.stringify(discardKey)}]))()`));
        await send('Page.bringToFront', {}, other);
        const discarded = await ui(`chrome.tabs.discard(${discardedTabId})`);
        assert.equal(discarded?.discarded, true);
      } finally { await ui('window.releasePreparation()'); }
      await eventually('discarded application is paused', () => ui(`(async () =>
        (await ${readQueueStorage})[${JSON.stringify(discardKey)}]?.status === 'PAUSED')()`), 350).catch(async (error) => {
        const state = await ui(`(async () => {
          const job = (await ${readQueueStorage})[${JSON.stringify(discardKey)}];
          const tab = await chrome.tabs.get(${discardedTabId}).catch(() => null);
          return { status: job?.status, issue: job?.issue, tab: tab && { discarded: tab.discarded, status: tab.status, url: tab.url } };
        })()`);
        throw new Error(error.message + ' ' + JSON.stringify(state));
      });
      assert.equal(chats.length, beforeDiscard);
      console.log('Chrome retained a discarded application in the queue without sending its evidence to Ollama.');
      return;
    }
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
        Object.values(await ${readQueueStorage}).some(run => run?.pageUrl === ${JSON.stringify(url)} &&
          run.status === 'generating'))()`));
    }
    const release = await eventually('first inference is held while four applications are queued', () => sendHeld);
    assert.equal(chats.length - beforeConcurrent, 1, 'Only one application may dispatch while Ollama is busy.');
    hold = false;
    release();
    await eventually('five concurrent runs reached a verified final state', async () => {
      const runs = await ui(`(async () => Object.values(await ${readQueueStorage})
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
