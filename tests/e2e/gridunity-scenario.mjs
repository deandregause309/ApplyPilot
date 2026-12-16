import { readQueueStorage } from './queue-storage.mjs';
import assert from 'node:assert/strict';
import console from 'node:console';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { URL } from 'node:url';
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
  'At Harborline Systems, I implemented security and compliance guardrails for the cloud platform with policy checks in CI and least-privilege IAM roles. The checks blocked public storage and required encryption before deployment. I segmented networks with virtual private clouds and managed application secrets with Vault. Compliant changes could deploy without manual approval.',
  'At Harborline Systems, I facilitated the operational debrief after queue service degradation. I isolated an unbounded retry loop as the cause. I changed the queue policy to enforce a permanent retry limit and route failed messages to a dead-letter queue. A replay test verified that malformed events no longer blocked the queue.',
];
const relatedIncidentWork = 'At Harborline Systems, I monitored production failures and investigated defects in the queue service.';
const missingIncidentFacts = ['Identify the incident.', 'State its verified root cause.', 'Describe the systemic fix.'];
const resumeExperience = (partial) => partial ? [
  resumeFacts[0].replace(' The portal reduced sandbox provisioning time from 40 minutes to 10 minutes.', ''),
  resumeFacts[1], relatedIncidentWork,
] : resumeFacts;
export const gridUnityForm = `<!doctype html><meta charset="utf-8"><h1>Senior Cloud Engineer</h1>
  <form aria-label="Job application">
    <label>Name<input name="name" autocomplete="name" required></label><label>Email<input name="email" type="email" required></label>
    ${questions.map((question, index) => `<label for="q${index}">${question}</label><textarea id="q${index}" ${index !== 2 ? "required" : ""}></textarea>`).join('')}
    <label for="attached-resume">Resume</label><input id="attached-resume" type="file" accept=".pdf">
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
  if (options.fixtureOllama) return withGridUnityOllamaFixture({ ...options, chats });
  await withLocalOllama(options.ollamaEndpoint, (ollamaEndpoint) => runGridUnity({ ...options, chats, ollamaEndpoint }),
    (chat) => chats.push(chat));
}

async function withGridUnityOllamaFixture(options) {
  const { ollamaModel: model, partial, chats } = options;
  const server = createServer(async (incoming, outgoing) => {
    outgoing.setHeader('Access-Control-Allow-Origin', incoming.headers.origin ?? '*');
    outgoing.setHeader('Access-Control-Allow-Headers', 'content-type');
    outgoing.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    outgoing.setHeader('Content-Type', 'application/json');
    if (incoming.method === 'OPTIONS') { outgoing.writeHead(204).end(); return; }
    if (incoming.url === '/api/tags') { outgoing.end(JSON.stringify({ models: [{ name: model }] })); return; }
    if (incoming.url === '/api/show') { outgoing.end(JSON.stringify({ details: { format: 'gguf' } })); return; }
    if (incoming.url !== '/api/chat') { outgoing.writeHead(404).end(); return; }
    try {
      let body = '';
      for await (const chunk of incoming) body += chunk;
      const request = JSON.parse(body);
      const input = JSON.parse(request.messages[1].content);
      const index = questions.indexOf(input.questions?.[0]?.question);
      assert.ok(index >= 0 && input.questions.length === 1, 'Only one known GridUnity question may be sent per request.');
      assert.equal(request.model, model);
      if (index === 1) assert.equal(await options.page('Boolean(document.querySelector("#q0").value)'), true,
        'The first answer must be written before the second Ollama request starts.');
      const incomplete = partial && index === 2;
      const resumeSentence = resumeExperience(partial)[index];
      const search = ['self-service sandbox portal', 'least-privilege IAM roles', incomplete ? 'investigated defects' : 'operational debrief'][index];
      const source = input.applicantSources.find(({ id, text }) => /^R\d+$/.test(id) && text.replace(/\s+/g, ' ').includes(search));
      assert.ok(source, 'The request must contain the corresponding selected-résumé evidence.');
      const correction = request.messages[0].content.includes('This is a correction attempt.');
      const answer = index === 1 && !correction ? `${resumeSentence} I earned an ISO 27001 certification.` :
        incomplete && !correction ? 'I led a postmortem after a production outage. The root cause was a broken load balancer. The systemic fix was to replace the load balancer.' :
          resumeSentence;
      const output = { done: true, done_reason: 'stop', prompt_eval_count: 900, message: { content: JSON.stringify({
        status: incomplete || partial && index === 0 ? 'partial_evidence' : 'ready', answer, evidence: [source.id],
        missingInformation: incomplete ? missingIncidentFacts : partial && index === 0 ? ['Exact metrics for the impact'] : [],
      }) } };
      chats.push({ input, options: request.options, output });
      outgoing.end(JSON.stringify(output));
    } catch (error) { outgoing.writeHead(400).end(JSON.stringify({ error: error.message })); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { return await runGridUnity({ ...options, ollamaEndpoint: `http://127.0.0.1:${server.address().port}` }); }
  finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function runGridUnity({ root, panel, host, send, page, ui, text, click, eventually, scan, fixture,
  ollamaEndpoint, ollamaModel, live, missing, partial, selectedResumePath, reportPath, chats, fixtureOllama }) {
  const selectedPath = selectedResumePath ? resolve(selectedResumePath) : join(root, 'testing.pdf');
  const directUpload = live || !fixtureOllama && !missing;
  const resumeName = basename(selectedPath);
  const masterPath = join(root, 'unrelated-master.txt');
  await writeFile(masterPath, 'Unrelated master resume. Managed textile purchases for Example Technologies.');
  if (!selectedResumePath) {
    const experience = missing ? resumeFacts.slice(0, 2) : resumeExperience(partial);
    const lines = experience.map((fact) => fact.match(/.{1,80}(?:\s|$)/g).map((line) => line.trim()).join('\n'));
    await writeFile(selectedPath, samplePdf(lines.join('\n\n')));
  }
  const profileId = await ui(`(async () => {
    const id = crypto.randomUUID(), now = new Date().toISOString();
    await chrome.storage.local.set({ applicantProfiles: { schemaVersion: 1, activeProfileId: id, profiles: [{
      id, name: 'GridUnity verification profile', createdAt: now, updatedAt: now,
      personal: { legalFirstName: 'Fixture', legalLastName: 'Applicant', email: 'gridunity@example.test' },
      professional: { currentCompany: 'Example Technologies', summary: 'Unrelated profile history.' },
    }] }, 'preferences.ai.v1': { provider: 'OLLAMA_LOCAL', endpoint: ${JSON.stringify(ollamaEndpoint)},
      model: ${JSON.stringify(ollamaModel)}, timeoutSeconds: 150 } });
    return id;
  })()`);
  await click('Resumes');
  const uploader = 'input[aria-label="Choose resume or cover letter"]';
  await eventually('library upload available', () => ui(`Boolean(document.querySelector(${JSON.stringify(uploader + ':enabled')}))`));
  const { root: { nodeId } } = await send('DOM.getDocument', {}, panel);
  const input = await send('DOM.querySelector', { nodeId, selector: uploader }, panel);
  await send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [masterPath] }, panel);
  await text('Document saved.');
  await click('Autofill');
  if (live) await send('Fetch.disable', {}, host);
  await send('Page.bringToFront', {}, host);
  const url = 'https://jobs.ashbyhq.com' + gridUnityPosting + '/application';
  const navigation = await send('Page.navigate', { url }, host);
  assert.equal(navigation.errorText, undefined);
  await eventually('GridUnity application form', () => page(`document.querySelectorAll('textarea').length >= 3`), 200);
  await eventually('GridUnity tab loaded', () => ui(`(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.status === 'complete')()`), 200);
  await page(`(() => {
    document.documentElement.dataset.applicationSubmissions = '0';
    document.addEventListener('submit', event => {
      document.documentElement.dataset.applicationSubmissions = String(Number(document.documentElement.dataset.applicationSubmissions) + 1);
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  })()`);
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
  assert.ok(fields.every((field) => field?.type === 'textarea'), JSON.stringify(scanned.fields.filter(({ type }) => type === 'textarea')));
  assert.ok(scanned.jobContext?.description?.value, 'The job description is sourced from the separate overview page.');
  assert.match(scanned.jobContext.description.value, /platform|self-service/i);
  if (!live) assert.match(scanned.jobContext.requiredQualifications.value, /Terraform/);
  await text('No accessible application resume.');
  await text('Job description available.');
  if (directUpload) {
    const { root: { nodeId } } = await send('DOM.getDocument', {}, panel);
    const input = await send('DOM.querySelector', { nodeId, selector: 'input[aria-label="Upload Tailored Resume"]' }, panel);
    await send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [selectedPath] }, panel);
    await text(`${resumeName} · Ready for AI`);
  } else {
    const { root: { nodeId } } = await send('DOM.getDocument', {}, host);
    const input = await send('DOM.querySelector', { nodeId, selector: '#attached-resume' }, host);
    await send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: [selectedPath] }, host);
    await text('Using attached resume');
    await click('Scan Page');
  }
  await text(resumeName);
  const connection = await ui(`chrome.runtime.sendMessage({ type: 'applypilot/ollama-connection' })`);
  assert.equal(connection.state, 'connected', connection.message);
  const values = () => page(`(() => ${JSON.stringify(fields.map(({ htmlId, name }) => ({ htmlId, name })))}.map(field =>
    [...document.querySelectorAll('textarea')].find(node => field.htmlId && node.id === field.htmlId || field.name && node.name === field.name)?.value))()`);
  await eventually('enable detailed diagnostics for this run', () => ui(`(() => {
    const diagnostics = document.querySelector('[aria-label="Resume Context Diagnostics"]');
    if (!diagnostics) return false;
    diagnostics.closest('[aria-label="Advanced diagnostics"]').open = true;
    diagnostics.open = true;
    const box = [...diagnostics.querySelectorAll('label')].find(label =>
      label.textContent.trim() === 'Capture detailed Ollama diagnostics')?.querySelector('input');
    if (!box || box.disabled) return false;
    if (!box.checked) box.click();
    return box.checked;
  })()`));
  if (live) {
    // The public form is loaded for the DOM test. Block its network requests before inserting values.
    await send('Network.enable', {}, host);
    await send('Network.setBlockedURLs', { urls: ['*'] }, host);
  }
  await click('Autofill application');
  const readRun = () => ui(`(async () => Object.entries(await ${readQueueStorage}).find(([key]) => key.startsWith('application.ai-session.'))?.[1])()`);
  const generationPolls = fixtureOllama ? 300 : 12_000;
  const run = await eventually('GridUnity AI completed', async () => {
    const state = await readRun();
    return state && ['completed', 'review-required', 'needs-information', 'failed', 'cancelled'].includes(state.status) && state;
  }, generationPolls).catch(async (error) => {
    const state = await readRun();
    const alerts = await ui(`[...document.querySelectorAll('[role="alert"]')].map(node => node.textContent)`);
    throw new Error(JSON.stringify({ error: error.message, status: state?.status, phase: state?.processing?.stage,
      processed: state?.questionsProcessed, requests: chats.length, alerts }), { cause: error });
  });
  assert.equal(run.request.questions.length, 3, JSON.stringify(run.request.questions.map(({ originalQuestion }) => originalQuestion)));
  const diagnostic = JSON.stringify({ status: run.status, attempts: run.questionAttempts,
    ...(selectedResumePath ? {} : { error: run.error, issues: run.issues }) });
  assert.equal(run.questionsProcessed, 3, diagnostic);
  assert.equal(Object.values(run.questionAttempts ?? {}).filter(({ sent }) => sent).length, 3, diagnostic);
  assert.match(run.request.job.description, /platform|self-service/i);
  const containsUnrelated = /Example Technologies|Unrelated profile history|textile purchases/i;
  assert.equal(containsUnrelated.test(JSON.stringify(run.request.applicant)), false);
  assert.equal(run.request.resume?.filename, resumeName);
  assert.equal(run.request.resume?.source, directUpload ? 'TAILORED' : 'ATTACHED');
  assert.equal(run.request.scope.profileId, profileId);
  const selection = directUpload ? await ui(`(async () => {
    const entries = Object.entries(await chrome.storage.local.get(null));
    const row = entries.find(([key, value]) => key.startsWith('application.resume-association.v1.') &&
      value.tailored?.profileId === ${JSON.stringify(profileId)})?.[1].tailored;
    if (!row) return;
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('applypilot-documents');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const document = await new Promise((resolve, reject) => {
        const request = database.transaction('documents').objectStore('documents').get(row.documentId);
        request.onsuccess = () => resolve(request.result?.metadata);
        request.onerror = () => reject(request.error);
      });
      return { scope: { profileId: row.profileId, applicationId: row.applicationId, pageUrl: row.canonicalUrl },
        filename: row.filename, source: 'TAILORED', extractedCharacters: document?.extraction.originalText.length,
        pages: document?.extraction.pageCount };
    } finally { database.close(); }
  })()`) : await ui(`(async () => {
    const key = ${JSON.stringify('application.resume.v1.' + run.request.scope.tabId)};
    const { attachment: selected } = (await chrome.storage.session.get(key))[key] ?? {};
    return selected && { scope: selected.scope, filename: selected.document?.filename, source: selected.source,
      extractedCharacters: selected.document?.extraction.originalText.length, pages: selected.document?.extraction.pageCount };
  })()`);
  assert.equal(selection.scope.profileId, profileId);
  assert.equal(selection.scope.applicationId, directUpload ? JSON.stringify(['ashby', 'jobs.ashbyhq.com', 'gridunity', gridUnityPosting.split('/').at(-1)]) :
    run.request.scope.applicationId);
  assert.equal(new URL(selection.scope.pageUrl).pathname, gridUnityPosting + '/application');
  assert.equal(selection.extractedCharacters, run.request.resume.extractedCharacters);
  assert.ok(chats?.length >= 3);
  assert.ok(chats.every(({ input }) => input.questions?.length === 1));
  assert.equal(await ui(`Boolean(document.querySelector('details[aria-label="Resume Context Diagnostics"]'))`), true);
  for (const field of fields) {
    const attempts = run.draftAttempts[field.id];
    assert.ok(attempts.length >= 1 && attempts.length <= 3);
    const requests = chats.filter(({ input }) => input.questions?.[0]?.questionId === field.id);
    for (const attempt of attempts.filter(({ rawResponse }) => rawResponse !== undefined)) {
      assert.ok(requests.some(({ input, output }) =>
        input.requestId === attempt.requestId && output.message?.content === attempt.rawResponse));
    }
    if (!selectedResumePath && attempts[0].parsedAnswer !== undefined) {
      assert.equal(JSON.parse(attempts[0].rawResponse).answer, attempts[0].parsedAnswer);
    }
    assert.ok(run.requestEvidence[field.id].resumeIncluded);
    assert.ok(run.requestEvidence[field.id].jobDescriptionIncluded);
    assert.ok(run.requestEvidence[field.id].completeResume);
    assert.equal(run.requestEvidence[field.id].contextLimited, false);
    assert.ok(requests.every(({ input }) => !containsUnrelated.test(JSON.stringify(input))));
  }
  assert.equal(await ui(`document.querySelector('[aria-label="Resume Context Diagnostics"]').textContent.includes('Raw Ollama response')`), false);
  await eventually('local question inspector', () => ui(`(() => {
    const diagnostics = document.querySelector('[aria-label="Resume Context Diagnostics"]');
    diagnostics.open = true;
    diagnostics.closest('[aria-label="Advanced diagnostics"]').open = true;
    const question = [...diagnostics.querySelectorAll('details')].find(element =>
      element.querySelector('summary')?.textContent.includes('self-service tool'));
    if (!question) return false;
    question.open = true;
    const attempt = [...question.querySelectorAll('details')].find(element =>
      [...element.querySelectorAll('p')].some(node => node.textContent === 'Raw Ollama response' &&
        node.nextElementSibling?.textContent.includes('"answer"')));
    if (!attempt) return false;
    attempt.open = true;
    const rawLabel = [...attempt.querySelectorAll('p')].find(node => node.textContent === 'Raw Ollama response');
    return Boolean(rawLabel?.nextElementSibling?.textContent.includes('"answer"'));
  })()`));
  const actual = await values();
  assert.equal(await page('document.documentElement.dataset.applicationSubmissions'), '0');
  if (live) console.log('Live GridUnity outcomes:', JSON.stringify(fields.map((field, index) => {
    const { status, domResult } = describeQuestion(run, chats, field, actual[index]);
    return { question: field.question ?? field.label, status, attempts: run.questionAttempts[field.id]?.attempts,
      issue: run.issues.find(({ questionId }) => questionId === field.id)?.message, verification: domResult?.verification };
  })));
  if (selectedResumePath) {
    const reports = fields.map((field, index) => describeQuestion(run, chats, field, actual[index]));
    const written = reports.filter(({ domValue }) => domValue);
    if (written.length || await ui(`[...document.querySelectorAll('button')].some(button =>
        button.textContent.trim() === 'Undo Autofill' && !button.disabled)`)) {
      await click('Undo Autofill');
      await eventually('all actually filled GridUnity textareas restored', async () => (await values()).every((value) => value === ''));
    }
    await writeFile(resolve(reportPath), JSON.stringify({ model: ollamaModel, publicForm: live, selection,
      requestId: run.request.requestId, pipelineRevision: run.request.pipelineRevision, includeResume: run.request.preferences.includeResume,
      resume: run.request.resume, scope: run.request.scope, submissions: 0, undoVerified: true, questions: reports }, null, 2),
    { encoding: 'utf8', flag: 'wx' });
    for (const report of reports) {
      assert.equal(report.domValue ? report.domValue === report.finalAnswer && report.domResult?.verification === 'verified' :
        !['READY', 'PARTIAL_EVIDENCE'].includes(report.status), true, report.status);
    }
    console.log('GridUnity selected resume verification:', JSON.stringify(reports.map(({ status, domValue }) => ({ status, filled: Boolean(domValue) }))));
    return;
  }
  if (fixtureOllama) {
    assert.equal(run.status, partial ? 'review-required' : 'completed', diagnostic);
    assert.deepEqual(fields.map(({ id }) => run.questionAttempts[id].attempts), [1, 2, partial ? 2 : 1]);
    assert.equal(run.draftAttempts[fields[1].id][0].issue?.code, 'invalid-answer');
    assert.match(run.draftAttempts[fields[1].id][0].parsedAnswer, /ISO 27001/);
    assert.doesNotMatch(actual[1], /ISO 27001/);
    assert.match(actual[1], /IAM.*segmented networks.*Vault/is);
    assert.deepEqual(actual.slice(0, 2), resumeExperience(partial).slice(0, 2));
    if (!partial) assert.equal(actual[2], resumeFacts[2]);
    if (partial) {
      assert.deepEqual(run.answers.find(({ questionId }) => questionId === fields[0].id)?.optionalOmissions, ['Exact metrics for the impact']);
      assert.equal(run.draftAttempts[fields[2].id][0].issue?.code, 'invalid-answer');
      assert.match(run.draftAttempts[fields[2].id][0].parsedAnswer, /broken load balancer/);
    }
  }
  for (const [index, expected] of [partial ? /creating a sandbox without help/i : /40 minutes to 10 minutes/i,
    /least-privilege IAM/i, /operational debrief/i].entries()) {
    const observed = chats.find(({ input }) => input.questions?.[0]?.questionId === fields[index].id)?.input;
    assert.match(observed?.job?.description ?? '', /platform|self-service/i);
    if (!(missing || partial) || index !== 2) assert.ok(observed.applicantSources?.some(({ text: passage }) => expected.test(passage)));
  }
  const groundingDiagnostic = JSON.stringify({ answers: run.answers, issues: run.issues, chats: chats.map(({ input, output }) =>
    ({ sources: input.applicantSources, output: output.message?.content })) });
  const infrastructure = run.answers.find(({ questionId }) => questionId === fields[0].id);
  assert.equal(infrastructure?.status, 'ready', groundingDiagnostic);
  assert.match(infrastructure.answer, partial ? /sandbox/i : /40 minutes.*10 minutes/is, groundingDiagnostic);
  for (const [index, fact] of [/Terraform|sandbox/i, /IAM|encryption|policy/i, /retry|dead-letter/i].entries()) {
    if (index === 2 && (missing || partial)) {
      const incident = run.answers.find(({ questionId }) => questionId === fields[index].id);
      assert.equal(incident?.status, partial ? 'partial_evidence' : 'needs_information', diagnostic);
      assert.equal(actual[index], partial ? incident.answer : '');
      assert.match(incident.missingInformation.join(' '), /incident|root cause|systemic fix/i);
      if (partial) {
        assert.match(incident.answer, /production failures|queue service|investigated defects/i);
        assert.doesNotMatch(incident.answer, /I led|dead-letter|retry loop/i);
      }
      if (missing) await text('Unresolved textareas');
      continue;
    }
    assert.match(actual[index] ?? '', fact, groundingDiagnostic);
    assert.doesNotMatch(actual[index], /Example Technologies/i);
    assert.ok(run.execution?.results.some(({ fieldId, status, verification }) =>
      fieldId === fields[index].id && status === 'FILLED' && verification === 'verified'));
  }
  const verified = actual.filter(Boolean).length;
  await text(`Verified AI fills: ${verified} of 3`);
  const pending = await ui(`[...document.querySelectorAll('[aria-label="Textarea AI diagnostics"] dt')]
    .find(node => node.textContent === 'AI questions pending')?.nextElementSibling?.textContent`);
  assert.equal(pending, '0');
  const preview = `[...document.querySelectorAll('summary')]
    .find(node => node.textContent === 'Preview last Ollama prompt')?.parentElement`;
  await ui(`(${preview}).open = true`);
  const promptPreview = await eventually('request preview expanded', () => ui(`(${preview}).querySelector('pre') && (${preview}).textContent`));
  assert.ok(run.lastPrompt?.length && promptPreview, 'The latest request is available in local diagnostics.');
  for (const { content } of run.lastPrompt) assert.ok(promptPreview.includes(content));
  if (missing || partial) await text('Unresolved AI questions');
  console.log('GridUnity synthetic resume metadata:', JSON.stringify({ filename: resumeName,
    extractedCharacters: selection.extractedCharacters, pages: selection.pages }), 'request limits:',
    JSON.stringify(Object.values(run.requestEvidence).map(({ resumeIncluded, jobDescriptionIncluded, contextLimited, contextTokens, promptTokens, completeResume, resumeCharacters, responseStatus }) =>
      ({ resumeIncluded, jobDescriptionIncluded, contextLimited, contextTokens, promptTokens, completeResume, resumeCharacters, responseStatus }))));
  if (!live) {
    assert.equal(await page('document.querySelector("#existing").value'), 'Existing applicant response.');
    assert.equal(await page('document.querySelector("input[name=email]").value'), 'gridunity@example.test');
  }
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
    const getTargeted = () => ui(`(async () => Object.entries(await ${readQueueStorage}).find(([key]) => key.startsWith('application.ai-session.'))?.[1])()`);
    await eventually('only incident answer filled', async () => {
      if (/retry|dead-letter/i.test((await values())[2] ?? '')) return true;
      const latest = await getTargeted();
      if (latest?.request.requestId !== run.request.requestId && ['failed', 'cancelled', 'review-required', 'needs-information', 'completed'].includes(latest?.status)) {
        throw new Error(JSON.stringify({ status: latest.status, issues: latest.issues, answers: latest.answers, error: latest.error }));
      }
      return false;
    }, 3300);
    const targeted = await getTargeted();
    assert.ok(targeted.requestEvidence[fields[2].id].completeResume);
    assert.deepEqual(targeted.request.questions.map(({ id }) => id), [fields[2].id]);
    assert.deepEqual((await values()).slice(0, 2), actual.slice(0, 2));
  }
  assert.equal(await ui(`[...document.querySelectorAll('button')].some(button => ['Review answers', 'Approve & Fill'].includes(button.textContent))`), false);
  if (partial) {
    assert.ok(run.execution.results.some(({ fieldId, verification }) => fieldId === fields[2].id && verification === 'verified'));
    assert.equal(await ui(`document.querySelector('[aria-label="Autofill application"]').disabled`), true);
  }
  await click('Undo Autofill');
  await eventually('all automatic AI answers undone', async () => (await values()).every((value) => value === ''));
  if (!live) {
    assert.equal(await page('document.querySelector("#existing").value'), 'Existing applicant response.');
    await eventually('profile write undone', () => page('document.querySelector("input[name=email]").value === ""'));
  }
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
  else if (partial) console.log('GridUnity fixture automatically inserted the supported partial incident answer and verified all three textarea writes and Undo.');
  else console.log('GridUnity %s verified %d textarea fills from the selected PDF and %s, with one supported result per question and verified Undo.',
    live ? 'live form' : 'fixture', verified, fixtureOllama ? 'deterministic Ollama responses' : ollamaModel);
}

function describeQuestion(run, chats, field, domValue) {
  const answer = run.answers.find(({ questionId }) => questionId === field.id);
  const issues = run.issues.filter(({ questionId }) => questionId === field.id);
  const domResult = run.execution?.results.find(({ fieldId }) => fieldId === field.id);
  const attempts = run.draftAttempts[field.id];
  const requests = chats.filter(({ input }) => input.questions?.[0]?.questionId === field.id);
  const evidenceIds = new Set(answer?.evidence ?? []);
  const status = issues.some(({ code }) => code === 'execution-failed') ? 'FILL_ERROR' :
    answer?.status.toUpperCase() ?? (issues.some(({ code }) => code === 'invalid-answer') ? 'VALIDATION_ERROR' : 'GENERATION_ERROR');
  const missingInformation = answer?.missingInformation ?? [];
  return { questionId: field.id, question: field.question ?? field.label, status, context: run.requestEvidence[field.id],
    citedEvidence: requests.at(-1)?.input.applicantSources?.filter(({ id }) => evidenceIds.has(id)) ?? [],
    attempts, firstRawOllamaResponse: attempts[0]?.rawResponse, parsedAnswer: attempts[0]?.parsedAnswer,
    firstRawAnswer: attempts[0]?.parsedAnswer, correctedRawOllamaResponse: attempts[1]?.rawResponse, correctedAnswer: attempts[1]?.parsedAnswer,
    finalAnswer: answer?.answer, missingInformation, domValue, domResult,
    noFillReason: domValue ? undefined : issues[0]?.message ?? (status === 'PARTIAL_EVIDENCE' ?
      'The supported answer was not written to the field.' : missingInformation.join(' ')) };
}
