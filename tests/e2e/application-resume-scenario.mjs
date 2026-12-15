import assert from 'node:assert/strict';
import console from 'node:console';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sampleDocx, samplePdf } from '../fixtures/document-bytes.mjs';

export async function exerciseApplicationResumes({ root, panel, host, other, send, evaluate, ui, text, click, fixture,
  eventually, scan, ollamaEndpoint, ollamaModel }) {
  const origin = 'https://jobs.ashbyhq.com';
  const reactFact = 'From 2019 to 2024 I delivered a React and TypeScript reporting dashboard to production.';
  const docxFact = 'From 2020 to 2024 I delivered a React and TypeScript inventory portal to production.';
  const replacementFact = 'From 2020 to 2024 I delivered a React and TypeScript scheduling console to production.';
  const masterFact = 'Master resume project: maintained a legacy payroll catalog.';
  const paths = Object.fromEntries(['tailored.pdf', 'second.docx', 'replacement.txt', 'master.txt'].map((name) => [name, join(root, name)]));
  await Promise.all([writeFile(paths['tailored.pdf'], samplePdf(reactFact)), writeFile(paths['second.docx'], sampleDocx(docxFact)),
    writeFile(paths['replacement.txt'], 'Work Experience\n' + replacementFact), writeFile(paths['master.txt'], 'Projects\n' + masterFact)]);
  const [firstProfile, secondProfile] = await ui(`(async () => {
    const now = new Date().toISOString();
    const profiles = ['Fixture first', 'Fixture second'].map(name => ({ id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
      professional: { summary: 'Conflicting profile placeholder experience.', currentCompany: 'Another Employer' } }));
    await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: profiles[0].id, profiles },
      'preferences.documents.v1': { resumeContext: true, attachedResumeContext: true },
      'preferences.ai.v1': { provider: 'OLLAMA_LOCAL', model: ${JSON.stringify(ollamaModel)}, endpoint: ${JSON.stringify(ollamaEndpoint)} } });
    return profiles.map(({ id }) => id);
  })()`);
  const setFile = async (session, selector, name) => {
    const { root: { nodeId } } = await send('DOM.getDocument', {}, session);
    const target = await send('DOM.querySelector', { nodeId, selector }, session);
    assert.ok(target.nodeId, selector);
    await send('DOM.setFileInputFiles', { nodeId: target.nodeId, files: [paths[name]] }, session);
  };
  const records = () => ui(`(async () => Object.entries(await chrome.storage.session.get(null))
    .filter(([key]) => key.startsWith('application.resume.v1.')).map(([, record]) => record))()`);
  const resume = (name) => eventually(name + ' local extraction', async () => {
    const record = (await records()).find(({ attachment }) => attachment?.filename === name)?.attachment;
    if (record?.status === 'failed') throw new Error(record.message);
    return record?.status === 'ready' && record;
  }, 360);
  const enable = (id) => ui(`(async () => {
    const { applicantProfiles } = await chrome.storage.local.get('applicantProfiles');
    await chrome.storage.local.set({ applicantProfiles: { ...applicantProfiles, activeProfileId: ${JSON.stringify(id)} } });
  })()`);
  const form = (session) => evaluate(session, `(() => {
    const form = document.querySelector('form');
    form.addEventListener('submit', event => { event.preventDefault(); form.dataset.submissions = '1'; });
    form.insertAdjacentHTML('beforeend',
      '<label>Resume<input id="resume" type="file"></label><label>Cover letter<input id="cover" type="file"></label>' +
      '<label>Please describe your 3+ years of professional experience delivering React/TypeScript software to production.<textarea id="react"></textarea></label>' +
      '<label>Please describe your 3+ years of professional experience delivering Go/Golang software to production.<textarea id="go"></textarea></label>');
  })()`);
  const runFor = (tabId) => ui(`(async () => (await chrome.storage.session.get('application.ai-session.${tabId}.${firstProfile}'))
    ['application.ai-session.${tabId}.${firstProfile}'])()`);
  const finished = (tabId, previous) => eventually('AI run ended', async () => {
    const run = await runFor(tabId);
    return run && run.request.requestId !== previous && ['completed', 'failed', 'review-required', 'needs-information', 'cancelled'].includes(run.status) && run;
  }, 2600);

  await click('Resumes');
  await eventually('master resume uploader', () => ui('Boolean(document.querySelector(\'input[aria-label="Choose resume or cover letter"]:enabled\'))'));
  await setFile(panel, 'input[aria-label="Choose resume or cover letter"]', 'master.txt');
  await text('Document saved.');
  await click('Autofill');

  await fixture('codex-background', origin);
  await form(host);
  await setFile(host, '#cover', 'master.txt');
  await scan();
  assert.ok((await records()).every(({ attachment }) => attachment?.filename !== 'master.txt'));
  await text('No accessible application resume.');
  await evaluate(host, `document.querySelector('#resume').addEventListener('change', event => { event.target.value = ''; }, { once: true })`);
  await setFile(host, '#resume', 'tailored.pdf');
  const first = await resume('tailored.pdf');
  assert.equal(first.scope.profileId, firstProfile);
  assert.ok(first.document.extraction.originalText.includes(reactFact));
  assert.match(first.document.checksum, /^[a-f0-9]{64}$/);
  assert.equal(await evaluate(host, 'document.querySelector("#resume").files.length'), 0);
  await text('Using attached resume');

  await fixture('codex-background', origin, other);
  await form(other);
  await evaluate(other, `(() => {
    const control = document.querySelector('#resume'), transfer = new DataTransfer();
    transfer.items.add(new File(['Pre-existing upload text'], 'existing.txt', { type: 'text/plain' }));
    control.files = transfer.files;
  })()`);
  await scan();
  const existing = await resume('existing.txt');
  assert.equal(existing.document.extraction.originalText, 'Pre-existing upload text');
  await setFile(other, '#resume', 'second.docx');
  const second = await resume('second.docx');
  assert.ok(second.document.extraction.originalText.includes(docxFact));
  assert.notEqual(second.scope.tabId, first.scope.tabId);
  assert.notEqual(second.scope.applicationId, first.scope.applicationId);
  await enable(secondProfile);
  await text('Resume detected, but file content is unavailable.');
  await scan();
  assert.equal((await resume('second.docx')).scope.profileId, firstProfile);
  await enable(firstProfile);
  await text('Using attached resume');
  const connection = await ui(`chrome.runtime.sendMessage({ type: 'applypilot/ollama-connection' })`);
  assert.equal(connection.state, 'connected', connection.message);

  await click('Autofill application');
  const secondRun = await finished(second.scope.tabId);
  assert.ok(secondRun.request.applicant.documentContext.sections.some(({ text }) => text.includes(docxFact)));
  assert.match(await evaluate(other, 'document.querySelector("#react").value'), /inventory/i,
    JSON.stringify({ issues: secondRun.issues, execution: secondRun.execution, answers: secondRun.answers }));
  await click('Undo Autofill');
  await eventually('second tab undo', () => evaluate(other, 'document.querySelector("#react").value === ""'));

  await send('Page.bringToFront', {}, host);
  await scan();
  await click('Autofill application');
  const firstRun = await finished(first.scope.tabId);
  const context = JSON.stringify(firstRun.request.applicant);
  assert.ok(context.includes(reactFact));
  for (const unwanted of [masterFact, docxFact, 'Conflicting profile placeholder experience.']) assert.ok(!context.includes(unwanted));
  assert.match(await evaluate(host, 'document.querySelector("#agent").value'), /agent|legal/i, JSON.stringify(firstRun.issues));
  const earlier = await evaluate(host, 'document.querySelector("#react").value');
  assert.match(earlier, /reporting/i, JSON.stringify(firstRun.issues));
  assert.equal(await evaluate(host, 'document.querySelector("#go").value'), '');
  assert.ok(firstRun.answers.some(({ status, questionId }) => status === 'needs_information' &&
    firstRun.request.questions.some(({ id, originalQuestion }) => id === questionId && originalQuestion.includes('Go/Golang'))),
  JSON.stringify({ answers: firstRun.answers, issues: firstRun.issues, attempts: firstRun.questionAttempts }));
  assert.ok(firstRun.execution.results.filter(({ status, verification }) => status === 'FILLED' && verification === 'verified').length >= 2);

  await evaluate(host, `(() => {
    const field = document.querySelector('#optional');
    field.value = 'Manually revised answer.';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await setFile(host, '#resume', 'replacement.txt');
  const replacement = await resume('replacement.txt');
  assert.notEqual(replacement.revision, first.revision);
  assert.equal(await evaluate(host, 'document.querySelector("#react").value'), earlier);
  await text('The application resume changed.');
  await click('Regenerate AI answers');
  const regenerated = await finished(first.scope.tabId, firstRun.request.requestId);
  assert.ok(Object.values(regenerated.requestEvidence).some(({ completeResume }) => completeResume));
  assert.match(await evaluate(host, 'document.querySelector("#react").value'), /scheduling/i, JSON.stringify(regenerated.issues));
  assert.equal(await evaluate(host, 'document.querySelector("#optional").value'), 'Manually revised answer.');
  assert.notEqual(regenerated.request.scope.documentRevision, firstRun.request.scope.documentRevision);
  await click('Undo Autofill');
  await eventually('regenerated answers undone', () => evaluate(host, 'document.querySelector("#react").value === ""'));
  await click('Autofill application');
  const pending = await eventually('AI request dispatched with previous resume', async () => {
    const run = await runFor(first.scope.tabId);
    return run && run.request.requestId !== regenerated.request.requestId && run.status === 'generating' && run.apiDispatched && run;
  }, 400);
  await setFile(host, '#resume', 'tailored.pdf');
  await resume('tailored.pdf');
  const invalidated = await finished(first.scope.tabId, regenerated.request.requestId);
  assert.equal(invalidated.request.requestId, pending.request.requestId);
  assert.ok(['cancelled', 'failed'].includes(invalidated.status));
  assert.equal(await evaluate(host, 'document.querySelector("#react").value'), '');
  assert.equal(await evaluate(host, 'document.querySelector("form").dataset.submissions'), undefined);
  assert.equal(await evaluate(other, 'document.querySelector("form").dataset.submissions'), undefined);

  await fixture('codex-background', origin, other);
  await form(other);
  await evaluate(other, `(() => {
    const label = document.querySelector('#resume').closest('label');
    label.setAttribute('data-upload-widget', '');
    label.insertAdjacentHTML('beforeend', '<span data-upload-status="uploaded" data-uploaded-filename="already-uploaded.pdf"></span>');
  })()`);
  await scan();
  await text('Resume detected, but file content is unavailable.');
  await eventually('manual resume fallback picker', () => ui(`(() => {
    const input = [...document.querySelectorAll('input[type=file]')].find(node => node.getAttribute('aria-label')?.includes('job'));
    if (!input || input.matches(':disabled')) return false;
    input.closest('details').open = true;
    return true;
  })()`));
  await setFile(panel, 'input[aria-label="Select this job’s resume"]', 'second.docx');
  await text('Using selected resume');
  assert.ok((await records()).some(({ fallback }) => fallback?.source === 'SELECTED' && fallback.document.extraction.originalText.includes(docxFact)));
  const dropPoint = await evaluate(other, `(() => {
    const label = document.querySelector('#resume').closest('label');
    label.addEventListener('dragover', event => event.preventDefault());
    label.addEventListener('drop', event => {
      event.preventDefault();
      label.dataset.dropFiles = event.dataTransfer.files.length;
      label.querySelector('[data-upload-status]').dataset.uploadedFilename = event.dataTransfer.files[0].name;
    });
    label.scrollIntoView({ block: 'center' });
    const rect = label.getClientRects()[0];
    return { x: rect.left + 8, y: rect.top + rect.height / 2 };
  })()`);
  const data = { items: [], files: [paths['tailored.pdf']], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, ...dropPoint, data }, other);
  await eventually('trusted drag delivered the file', () => evaluate(other, 'document.querySelector("#resume").closest("label").dataset.dropFiles === "1"'));
  const dropped = await eventually('dropped resume context', async () => {
    const row = (await records()).find(({ attachment }) => attachment?.scope.tabId === second.scope.tabId)?.attachment;
    return row?.filename === 'tailored.pdf' && row.status === 'ready' && row;
  }, 360);
  assert.equal(dropped.document.extraction.originalText.includes(reactFact), true);
  await text('Using selected resume');
  await evaluate(other, `(() => {
    const resume = document.querySelector('#resume');
    resume.value = '';
    resume.closest('label').querySelector('[data-upload-status]').dataset.uploadedFilename = 'replaced-on-site.pdf';
  })()`);
  await scan();
  await text('Resume detected, but file content is unavailable.');
  await text('Using selected resume');
  assert.ok((await records()).some(({ attachment }) => attachment?.filename === 'replaced-on-site.pdf' &&
    attachment.status === 'unavailable' && attachment.revision !== dropped.revision));
  await click('Resumes');
  await text('master.txt');
  assert.ok(!await ui('document.body.innerText.includes("tailored.pdf")'));
  console.log('Chrome verified PDF, DOCX and TXT website resume capture, attachment and job-specific selection, two-tab and profile isolation, local grounded autofill, replacement, regeneration and Undo.');
}
