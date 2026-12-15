import assert from 'node:assert/strict';
import console from 'node:console';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sampleDocx, samplePdf } from '../fixtures/document-bytes.mjs';

const jobs = ['/fixture/ffffffff-0000-4000-8000-000000000001', '/fixture/ffffffff-0000-4000-8000-000000000002'];
const questions = ['Describe a professional project you delivered.', 'Describe a technical achievement.'];
const facts = ['I built a reporting dashboard using React.', 'I built an inventory portal using React.', 'I built a scheduling console using React.'];
const existing = 'Applicant wrote this on the website.';
export const tailoredResumeFixtures = Object.fromEntries(jobs.flatMap((path, index) => {
  const title = ['Reporting Engineer', 'Inventory Engineer'][index];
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

export async function exerciseTailoredResume({ root, panel, host, send, page, ui, text, click, eventually, ollamaModel }) {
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
    assert.deepEqual(errors, []);
    console.log('Chrome verified direct PDF and DOCX upload, TXT drag and drop, checksum reuse, job and profile isolation, restoration, request evidence, cancellation, regeneration, Undo, and extraction errors.');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
