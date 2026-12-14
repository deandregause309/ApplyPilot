import assert from 'node:assert/strict';
import console from 'node:console';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { samplePdf } from '../fixtures/document-bytes.mjs';
import { withLocalOllama } from './local-ollama.mjs';

export const gridUnityPosting = '/gridunity/f9e550c5-3cc3-4fa5-898b-fc029127eaa4';
const questions = [
  'Describe a time you built a self-service tool, platform capability, or piece of automation that let another team operate independently of you. What was the problem, what did you build, and how did you know it succeeded?',
  "Walk us through how you've built security and compliance into a platform as guardrails rather than manual approval gates. What specific controls did you implement?",
  'Tell us about an incident you led the review for. What was the root cause, and what systemic fix came out of it?',
];
const resumeFacts = [
  'At Harborline Systems (2020 to 2025), I built a Terraform self-service sandbox portal for the analytics team because it depended on platform staff for setup. The portal reduced sandbox provisioning time from 40 minutes to 10 minutes. The team verified the handoff by creating a sandbox without help.',
  'I implemented security and compliance guardrails for the cloud platform with policy checks in CI and least-privilege IAM roles. The checks blocked public storage and required encryption before deployment. Compliant changes could deploy without manual approval.',
  'I facilitated the operational debrief after queue service degradation. I isolated an unbounded retry loop as the cause. I changed the queue policy to enforce a permanent retry limit and route failed messages to a dead-letter queue. A replay test verified that malformed events no longer blocked the queue.',
];
export const gridUnityForm = `<!doctype html><meta charset="utf-8"><h1>Senior Cloud Engineer</h1>
  <form aria-label="Job application">
    <label>Name<input name="name" autocomplete="name" required></label><label>Email<input name="email" type="email" required></label>
    ${questions.map((question, index) => `<label for="q${index}">${question}</label><textarea id="q${index}" required></textarea>`).join('')}
    <label for="existing">Optional applicant note</label><textarea id="existing">Existing applicant response.</textarea>
    <button type="submit">Submit application</button>
  </form>`;
export const gridUnityOverview = `<!doctype html><script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', title: 'Senior Cloud Engineer', hiringOrganization: { name: 'GridUnity' },
  description: '<h2>Responsibilities</h2><ul><li>Enable platform self-service for product teams.</li></ul>' +
    '<h2>Required qualifications</h2><ul><li>Production cloud engineering and Terraform.</li></ul>' +
    '<h2>Preferred qualifications</h2><ul><li>Experience with developer portals.</li></ul>',
})}</script>`;

export async function exerciseGridUnity(options) {
  const chats = [];
  await withLocalOllama(options.ollamaEndpoint, (ollamaEndpoint) => runGridUnity({ ...options, chats, ollamaEndpoint }),
    (chat) => chats.push(chat));
}

async function runGridUnity({ root, panel, host, send, page, ui, text, click, eventually, scan, fixture,
  ollamaEndpoint, ollamaModel, live, missing, partial, chats }) {
  const pdf = join(root, 'testing.pdf');
  const experience = missing ? resumeFacts.slice(0, 2) : partial ? [...resumeFacts.slice(0, 2),
    'I monitored production failures and investigated defects in the queue service.'] : resumeFacts;
  const lines = experience
    .map((fact) => fact.match(/.{1,80}(?:\s|$)/g).map((line) => line.trim()).join('\n'));
  await writeFile(pdf, samplePdf(lines.join('\n\n')));
  await ui(`(async () => {
    const id = crypto.randomUUID(), now = new Date().toISOString();
    await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id, profiles: [{
      id, name: 'Synthetic GridUnity applicant', createdAt: now, updatedAt: now,
      professional: { currentCompany: 'Example Technologies', summary: 'Unrelated profile history.' },
    }] }, 'preferences.ai.v1': { provider: 'OLLAMA_LOCAL', endpoint: ${JSON.stringify(ollamaEndpoint)},
      model: ${JSON.stringify(ollamaModel)}, timeoutSeconds: 150 } });
  })()`);
  await click('Resumes');
  const uploader = 'input[aria-label="Choose resume or cover letter"]';
  await eventually('library upload available', () => ui(`Boolean(document.querySelector(${JSON.stringify(uploader + ':enabled')}))`));
  const { root: { nodeId } } = await send('DOM.getDocument', {}, panel);
  const input = await send('DOM.querySelector', { nodeId, selector: uploader }, panel);
  await send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [pdf] }, panel);
  await text('Document saved.');
  await click('Autofill');
  if (live) await send('Fetch.disable', {}, host);
  await send('Page.bringToFront', {}, host);
  const url = 'https://jobs.ashbyhq.com' + gridUnityPosting + '/application';
  const navigation = await send('Page.navigate', { url }, host);
  assert.equal(navigation.errorText, undefined);
  await eventually('GridUnity application form', () => page(`document.querySelectorAll('textarea').length >= 3`), 200);
  await eventually('GridUnity tab loaded', () => ui(`(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.status === 'complete')()`), 200);
  await click('Scan Page');
  const scanned = await scan();
  if (live) {
    const certification = scanned.fields.find((field) => /cloud.*certification|certification.*cloud/i.test(field.question ?? field.label ?? ''));
    assert.ok(certification, 'Expected the cloud certification control on the live application.');
    assert.equal(certification.type, 'text');
    assert.equal(certification.tagName.toLowerCase(), 'input');
    console.log('Live GridUnity cloud certification field: %s (%s).', certification.type, certification.tagName);
  }
  const labels = ['self-service tool', 'manual approval gates', 'systemic fix'];
  const fields = labels.map((label) => scanned.fields.find((field) => field.type === 'textarea' && (field.question ?? field.label)?.includes(label)));
  assert.ok(fields.every((field) => field?.required), JSON.stringify(scanned.fields.filter(({ type }) => type === 'textarea')));
  assert.ok(scanned.jobContext?.description?.value, 'The job description is sourced from the separate overview page.');
  assert.match(scanned.jobContext.description.value, /platform|self-service/i);
  if (!live) assert.match(scanned.jobContext.requiredQualifications.value, /Terraform/);
  await text('testing.pdf');
  await text('Resume context is off.');
  await text('Job description available.');
  await eventually('enable library resume for AI', () => ui(`(() => {
    const box = [...document.querySelectorAll('label')].find(label => label.textContent.trim() === 'Use resume text for AI')?.querySelector('input');
    if (!box || box.matches(':disabled')) return false;
    if (box.checked) return true;
    box.click();
    return false;
  })()`));
  await text('Using active resume');
  const connection = await ui(`chrome.runtime.sendMessage({ type: 'applypilot/ollama-connection' })`);
  assert.equal(connection.state, 'connected', connection.message);
  const values = () => page(`(() => ${JSON.stringify(fields.map(({ htmlId, name }) => ({ htmlId, name })))}.map(field =>
    [...document.querySelectorAll('textarea')].find(node => field.htmlId && node.id === field.htmlId || field.name && node.name === field.name)?.value))()`);
  await click('Autofill application');
  const run = await eventually('GridUnity AI completed', async () => {
    const state = await ui(`(async () => Object.entries(await chrome.storage.session.get(null)).find(([key]) => key.startsWith('application.ai-session.'))?.[1])()`);
    return state && ['completed', 'review-required', 'needs-information', 'failed', 'cancelled'].includes(state.status) && state;
  }, 3300);
  assert.equal(run.request.questions.length, 3, JSON.stringify(run.request.questions.map(({ originalQuestion }) => originalQuestion)));
  const diagnostic = JSON.stringify({ status: run.status, error: run.error, issues: run.issues, attempts: run.questionAttempts });
  assert.equal(run.questionsProcessed, 3, diagnostic);
  assert.equal(Object.values(run.questionAttempts ?? {}).filter(({ sent }) => sent).length, 3, diagnostic);
  assert.match(run.request.job.description, /platform|self-service/i);
  assert.match(JSON.stringify(run.request.applicant.documentContext), /Harborline Systems/);
  assert.doesNotMatch(JSON.stringify(run.request.applicant), /Example Technologies|Unrelated profile history/);
  assert.ok(chats?.length >= 3);
  assert.ok(chats.some(({ input }) => input.resumePassages?.some(({ text: passage }) => /Harborline Systems/.test(passage))));
  assert.ok(run.resumeAnalysis?.chunks > 0, JSON.stringify(run.resumeAnalysis));
  assert.ok(run.requestEvidence[fields[2].id].resumeIncluded);
  assert.ok(run.requestEvidence[fields[2].id].jobDescriptionIncluded);
  assert.equal(run.requestEvidence[fields[2].id].contextTokens, 8192);
  assert.equal(await ui(`Boolean(document.querySelector('details[aria-label="Resume Context Diagnostics"]'))`), true);
  for (const [index, expected] of [/40 minutes to 10 minutes/i, /least-privilege IAM/i, /operational debrief/i].entries()) {
    const observed = chats.find(({ input }) => input.questions?.[0]?.questionId === fields[index].id)?.input;
    assert.match(observed?.job?.description ?? '', /platform|self-service/i);
    if (!(missing || partial) || index !== 2) assert.ok(observed.applicantSources?.some(({ text: passage }) => expected.test(passage)));
  }
  const actual = await values();
  const groundingDiagnostic = JSON.stringify({ answers: run.answers, issues: run.issues, chats: chats.map(({ input, output }) =>
    ({ sources: input.applicantSources, output: output.message?.content })) });
  assert.match(actual[0] ?? '', /40 minutes.*10 minutes/is, groundingDiagnostic);
  for (const [index, fact] of [/Terraform|sandbox/i, /IAM|encryption|policy/i, /retry|dead-letter/i].entries()) {
    if (index === 2 && (missing || partial)) {
      assert.equal(actual[index], '');
      const incident = run.answers.find(({ questionId }) => questionId === fields[index].id);
      assert.equal(incident?.status, partial ? 'partial_evidence' : 'needs_information', diagnostic);
      assert.match(incident.missingInformation.join(' '), /incident|root cause|systemic fix/i);
      if (partial) {
        assert.match(incident.answer, /production failures|queue service|investigated defects/i);
        assert.doesNotMatch(incident.answer, /I led|dead-letter|retry loop/i);
      }
      await text(partial ? 'Partial evidence.' : 'Missing applicant information.');
      continue;
    }
    assert.match(actual[index] ?? '', fact, groundingDiagnostic);
    assert.doesNotMatch(actual[index], /Example Technologies/i);
    assert.ok(run.execution?.results.some(({ fieldId, status, verification }) =>
      fieldId === fields[index].id && status === 'FILLED' && verification === 'verified'));
  }
  await text(`Verified AI fills: ${missing || partial ? 2 : 3} of 3`);
  const pending = await ui(`[...document.querySelectorAll('[aria-label="Autofill summary"] dt')]
    .find(node => node.textContent === 'AI questions pending')?.nextElementSibling?.textContent`);
  assert.equal(pending, '0');
  const promptPreview = await ui(`[...document.querySelectorAll('summary')]
    .find(node => node.textContent === 'Preview last Ollama prompt')?.parentElement.textContent`);
  assert.ok(run.lastPrompt?.length && promptPreview, 'The latest request is available in local diagnostics.');
  for (const { content } of run.lastPrompt) assert.ok(promptPreview.includes(content));
  if (missing || partial) await text('Unresolved AI questions');
  const resume = await ui(`(async () => {
    const request = indexedDB.open('applypilot-documents');
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = db.transaction('documents').objectStore('documents').getAll();
    const rows = await new Promise((resolve, reject) => {
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    return rows.map(({ metadata }) => ({ filename: metadata.filename, id: metadata.id,
      length: metadata.extraction.originalText.length, pages: metadata.extraction.pageCount }));
  })()`);
  console.log('GridUnity synthetic resume metadata:', JSON.stringify(resume), 'request limits:',
    JSON.stringify(Object.values(run.requestEvidence).map(({ resumeIncluded, jobDescriptionIncluded, contextLimited, contextTokens, promptTokens, secondPass }) =>
      ({ resumeIncluded, jobDescriptionIncluded, contextLimited, contextTokens, promptTokens, secondPass }))));
  if (!live) assert.equal(await page('document.querySelector("#existing").value'), 'Existing applicant response.');
  if (missing) {
    await eventually('targeted facts input', () => ui(`(() => {
      const field = [...document.querySelectorAll('label')].find(label => label.textContent.trim() === 'Verified facts for this question')?.querySelector('textarea');
      if (!field || field.matches(':disabled')) return false;
      field.closest('details').open = true;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(resumeFacts[2])});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`));
    await click('Generate Answer');
    const getTargeted = () => ui(`(async () => Object.entries(await chrome.storage.session.get(null)).find(([key]) => key.startsWith('application.ai-session.'))?.[1])()`);
    await eventually('only incident answer filled', async () => {
      if (/retry|dead-letter/i.test((await values())[2] ?? '')) return true;
      const latest = await getTargeted();
      if (latest?.request.requestId !== run.request.requestId && ['failed', 'cancelled', 'review-required', 'needs-information', 'completed'].includes(latest?.status)) {
        throw new Error(JSON.stringify({ status: latest.status, issues: latest.issues, answers: latest.answers, error: latest.error }));
      }
      return false;
    }, 3300);
    const targeted = await getTargeted();
    assert.equal(targeted.resumeAnalysis?.cached, true);
    assert.deepEqual(targeted.request.questions.map(({ id }) => id), [fields[2].id]);
    assert.deepEqual((await values()).slice(0, 2), actual.slice(0, 2));
  }
  await click('Undo Autofill');
  await eventually('all three AI answers undone', async () => (await values()).every((value) => value === ''));
  if (!live) assert.equal(await page('document.querySelector("#existing").value'), 'Existing applicant response.');
  if (missing) {
    await fixture('codex-background', 'https://jobs.ashbyhq.com');
    await click('Scan Page');
    await text('Job description unavailable.');
    await eventually('manual description input', () => ui(`(() => {
      const controls = [...document.querySelectorAll('details')].find(node => node.querySelector('summary')?.textContent === 'Add job description');
      const field = controls?.querySelector('textarea');
      if (!field || field.matches(':disabled')) return false;
      controls.open = true;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'Maintain deployment tooling for the runtime team.');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`));
    await click('Save job description');
    await text('Job description added manually.');
    await fixture('standard', 'https://jobs.lever.co');
    await click('Scan Page');
    await text('Job description unavailable.');
    console.log('GridUnity fixture filled two supported answers, explained the missing incident information, counted zero pending, and isolated manual job context.');
  }
  else if (partial) console.log('GridUnity fixture kept the supported partial draft for review and verified the other two textarea fills and Undo.');
  else console.log('GridUnity %s verified all three required questions with the active PDF, overview job description, %s, DOM verification and Undo.', live ? 'live form' : 'fixture', ollamaModel);
}
