import { browser } from 'wxt/browser';
import { applicationJobKey, pendingApplication, queuePrefix, type ApplicationJob,
  type ApplicationQueueRow, type ApplicationRegistration, type QueueStatus } from '../../core/ai/ApplicationQueue';
import { generationPending, type GenerationSession } from '../../core/ai/GenerationSession';
import { normalizeApplicationUrl } from '../../core/applications/identity';
import { maxFields } from '../../models/scanner';
import { cleanQueueRecords, listQueueRecords, readQueueRecord, writeQueueRecord } from '../storage/application-queue';
import { readGenerationSession, updateGenerationSession } from '../storage/ai';
import { cancelBackgroundAutofill } from '../messaging/background-ai';
import { isSecureApplicationOrigin } from '../messaging/execution';
import { routeExecution } from '../messaging/execution-routing';
import { busySession, createExecutionCoordinator } from '../execution/ExecutionCoordinator';
import { ApplicationPaused, ApplicationRescanFailed, prepareApplication } from './ApplicationPreparation';

const alarm = 'applypilot-application-preparation';
const retentionAlarm = 'applypilot-application-retention';
const failureKey = 'application.queue-registration-failures';
const preparations = new Map<number, AbortController>();
const maximumPreparations = 3;
let discovering = false;
let discoveryRequested = false;

export function isApplicationRegistration(value: unknown): value is ApplicationRegistration {
  if (!value || typeof value !== 'object') return false;
  const job = value as ApplicationRegistration;
  const id = (candidate: unknown) => typeof candidate === 'string' && /^[a-z0-9-]{1,100}$/i.test(candidate);
  return Number.isSafeInteger(job.tabId) && job.tabId >= 0 && Number.isSafeInteger(job.windowId) && job.windowId >= 0 &&
    id(job.requestId) && id(job.pageId) && id(job.applicantProfileId) && typeof job.applicantProfileRevision === 'string' &&
    (job.documentId === undefined || id(job.documentId)) &&
    typeof job.applicationId === 'string' && typeof job.applicationUrl === 'string' &&
    normalizeApplicationUrl(job.applicationUrl) === job.applicationUrl && isSecureApplicationOrigin(new URL(job.applicationUrl).origin) &&
    Array.isArray(job.operations) && job.operations.length <= maxFields;
}

function changeJob(tabId: number, jobId: string, change: (job: ApplicationJob) => Partial<ApplicationJob> | undefined) {
  const key = applicationJobKey(tabId);
  return navigator.locks.request(key, async () => {
    const job = await readQueueRecord<ApplicationJob>(key);
    if (job?.jobId !== jobId) return false;
    const patch = change(job);
    if (!patch) return false;
    await writeQueueRecord(key, { ...job, ...patch, updatedAt: Date.now() });
    return true;
  });
}

export async function registerApplication(input: ApplicationRegistration) {
  const key = applicationJobKey(input.tabId);
  // Schedule recovery before committing the job so termination cannot leave a committed job without a wakeup.
  await browser.alarms.create(alarm, { periodInMinutes: 0.5 });
  const jobId = await navigator.locks.request(key, async () => {
    const existing = await readQueueRecord<ApplicationJob>(key);
    if (existing?.requestId === input.requestId) return existing.jobId;
    if (existing?.pageId === input.pageId && pendingApplication((await queueRow(existing)).status)) {
      if (existing.applicantProfileId !== input.applicantProfileId || existing.applicantProfileRevision !== input.applicantProfileRevision ||
        existing.resumeSelection !== input.resumeSelection || existing.manualJobRevision !== input.manualJobRevision) {
        throw new Error('This tab is already queued with a different applicant or application context. Cancel that job before registering the new one.');
      }
      return existing.jobId;
    }
    const session = await readGenerationSession(input.tabId, input.applicantProfileId);
    if (session && generationPending(session) && session.pageId === input.pageId) return session.request.requestId;
    const now = Date.now();
    const job: ApplicationJob = { ...input, jobId: input.requestId, status: 'REGISTERED',
      createdAt: now, updatedAt: now, preparationAttempts: 0, executionAttempts: 0, profileExecutionId: crypto.randomUUID() };
    await writeQueueRecord(key, job);
    return job.jobId;
  });
  kickPreparation();
  void writeRegistrationFailure(input.tabId).catch(console.error);
  return { jobId };
}

export async function recordRegistrationFailure(input: ApplicationRegistration, issue: string) {
  const { tabId, windowId, pageId, applicationUrl, applicantProfileId, companyName, jobTitle, requestId } = input;
  const row: ApplicationQueueRow = { jobId: requestId, tabId, windowId, pageId, applicationUrl, applicantProfileId,
    companyName, jobTitle, status: 'FAILED', completed: 0, total: 0, issue };
  await writeRegistrationFailure(tabId, row);
}

async function readRegistrationFailures() {
  return (await browser.storage.session.get(failureKey))[failureKey] as Record<number, ApplicationQueueRow> | undefined ?? {};
}

async function writeRegistrationFailure(tabId: number, row?: ApplicationQueueRow) {
  await navigator.locks.request(failureKey, async () => {
    const failures = await readRegistrationFailures();
    if (row) failures[tabId] = row;
    else if (failures[tabId]) delete failures[tabId];
    else return;
    if (Object.keys(failures).length) await browser.storage.session.set({ [failureKey]: failures });
    else await browser.storage.session.remove(failureKey);
  });
}

async function runPreparation(job: ApplicationJob, controller: AbortController) {
  const { tabId, jobId } = job;
  const update = (patch: Partial<ApplicationJob>) => changeJob(tabId, jobId, (current) =>
    pendingApplication(current.status) && current.replacementTabId === undefined ? patch : undefined);
  const assertCheckpoint = async (patch: Partial<ApplicationJob>) => {
    controller.signal.throwIfAborted();
    if (!await update(patch)) throw new Error('The application registration is no longer active.');
  };
  try {
    if (job.confirmAttachment && job.attachmentApproved === undefined && Date.now() - job.createdAt < 60_000) {
      await changeJob(tabId, jobId, (current) => current.attachmentApproved === undefined && pendingApplication(current.status) ?
        { status: 'PAUSED', availableAt: job.createdAt + 60_000,
          issue: 'Waiting for confirmation before attaching a file to the website.' } : undefined);
      return;
    }
    if (job.preparationAttempts >= 5) throw new Error('Application preparation exceeded its recovery limit. Reopen the original tab and retry.');
    await assertCheckpoint({ status: 'PREPARING', issue: undefined, preparationAttempts: job.preparationAttempts + 1, availableAt: undefined });
    const operations = job.attachmentApproved ? job.operations : job.operations.filter(({ operation }) => operation.kind !== 'ATTACH_FILE');
    await prepareApplication({ ...job, operations, profileFillFailed: job.profileFillFailed || operations.length !== job.operations.length },
      controller.signal, assertCheckpoint);
    if (!await update({ status: 'QUEUED', operations: [], execution: undefined, preparedScan: true })) {
      const session = await readGenerationSession(tabId, job.applicantProfileId);
      if (session?.request.requestId === jobId) await cancelBackgroundAutofill(session);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Application preparation failed.';
    const opened = error instanceof ApplicationPaused;
    const transient = error instanceof ApplicationRescanFailed && job.preparationAttempts < 4;
    await update(controller.signal.aborted ? { status: 'CANCELLED', issue: message, operations: [], execution: undefined } :
      opened || transient ? { status: 'PAUSED', issue: message, preparationAttempts: opened ? job.preparationAttempts : job.preparationAttempts + 1,
        availableAt: Date.now() + (opened ? 2500 : 1000 * 2 ** job.preparationAttempts) } :
        { status: 'FAILED', issue: message });
  }
}

export async function authorizeQueueAttachment(tabId: number, jobId: string, approved: boolean) {
  const changed = await changeJob(tabId, jobId, (job) => job.confirmAttachment &&
    job.attachmentApproved === undefined && !job.preparationAttempts && pendingApplication(job.status) ?
    { attachmentApproved: approved, availableAt: undefined, status: 'REGISTERED', issue: undefined } : undefined);
  if (changed) kickPreparation();
  return changed;
}

function kickPreparation() {
  discoveryRequested = true;
  if (discovering) return;
  discovering = true;
  discoveryRequested = false;
  void listQueueRecords<ApplicationJob>(queuePrefix).then((records) => {
    const pending = records.map(({ value }) => value).filter(({ tabId, status, availableAt, replacementTabId }) =>
      !preparations.has(tabId) && ['REGISTERED', 'PREPARING', 'FILLING', 'VERIFYING', 'PAUSED'].includes(status) &&
      replacementTabId === undefined && (availableAt ?? 0) <= Date.now()).sort((a, b) => a.createdAt - b.createdAt);
    for (const job of pending.slice(0, maximumPreparations - preparations.size)) {
      const controller = new AbortController();
      preparations.set(job.tabId, controller);
      // The lock is released by Chrome if the worker dies. The persisted checkpoint can then be reclaimed.
      void navigator.locks.request('applypilot-preparation:' + job.tabId, () => runPreparation(job, controller))
        .catch(console.error).finally(() => { preparations.delete(job.tabId); kickPreparation(); });
    }
    const nextCheck = records.map(({ value }) => value.availableAt).filter((value): value is number => Boolean(value && value > Date.now()));
    if (nextCheck.length) setTimeout(kickPreparation, Math.max(50, Math.min(...nextCheck) - Date.now()));
  }).catch(console.error).finally(() => {
    discovering = false;
    if (discoveryRequested) kickPreparation();
  });
}

export function installApplicationQueue() {
  browser.alarms.onAlarm.addListener(({ name }) => {
    if (name === alarm) kickPreparation();
    if (name === retentionAlarm) void cleanQueueRecords().catch(console.error);
  });
  browser.tabs.onUpdated.addListener((_id, change) => { if (change.discarded === false) kickPreparation(); });
  const recover = () => {
    void browser.alarms.get(retentionAlarm).then((existing) => existing ? undefined :
      browser.alarms.create(retentionAlarm, { periodInMinutes: 60 })).catch(console.error);
    void cleanQueueRecords().catch(console.error).then(kickPreparation);
  };
  browser.runtime.onStartup.addListener(recover);
  recover();
}

function matchesJobSession(job: ApplicationJob, session: GenerationSession | null): session is GenerationSession {
  return Boolean(session && (session.request.requestId === job.jobId || job.preparedScan &&
    session.pageId === job.pageId && session.request.scope.applicationId === job.applicationId &&
    Date.parse(session.createdAt) >= job.createdAt));
}

async function queueRow(job: ApplicationJob): Promise<ApplicationQueueRow> {
  const { jobId, tabId, windowId, pageId, applicationUrl, applicantProfileId, companyName, jobTitle } = job;
  const session = await readGenerationSession(tabId, applicantProfileId);
  const current = matchesJobSession(job, session) ? session : null;
  const stage = current?.processing?.stage;
  let status: QueueStatus = job.status;
  if (current && job.replacementTabId === undefined) {
    switch (current.status) {
      case 'completed': status = current.requiredRemaining ? 'PARTIALLY_COMPLETED' : 'COMPLETED'; break;
      case 'review-required': status = 'PARTIALLY_COMPLETED'; break;
      case 'needs-information': status = 'NEEDS_INFORMATION'; break;
      case 'cancelled': status = 'CANCELLED'; break;
      case 'failed': status = 'FAILED'; break;
      default: status = current.pausedReason ? 'PAUSED' : stage === 'generating' || stage === 'repairing' ? 'GENERATING' :
        stage === 'validating' ? 'VALIDATING' : stage === 'filling' ? 'FILLING' : stage === 'verifying' ? 'VERIFYING' : 'QUEUED';
    }
  }
  return { jobId, tabId, replacementTabId: job.replacementTabId, windowId, pageId, applicationUrl, applicantProfileId, companyName, jobTitle, status,
    completed: current?.request.questions.filter(({ fieldId }) => current.filledValueRevisions?.[fieldId]).length ?? 0,
    total: current?.request.questions.length ?? 0,
    issue: current ? current.pausedReason ?? current.error : job.issue };
}

export async function applicationQueueRows() {
  const [records, failures] = await Promise.all([listQueueRecords<ApplicationJob>(queuePrefix), readRegistrationFailures()]);
  const rows = await Promise.all(records.sort((a, b) => a.value.createdAt - b.value.createdAt).map(({ value }) => queueRow(value)));
  let position = 0;
  for (const row of rows) if (row.status === 'REGISTERED' || row.status === 'QUEUED') row.queuePosition = ++position;
  return [...rows, ...Object.values(failures)];
}

export async function controlApplicationJob(tabId: number, jobId: string, action: 'cancel' | 'retry' | 'undo-preparation') {
  const job = await readQueueRecord<ApplicationJob>(applicationJobKey(tabId));
  if (job?.jobId !== jobId) return false;
  const session = await readGenerationSession(tabId, job.applicantProfileId);
  if (action === 'undo-preparation') {
    return navigator.locks.request('applypilot-preparation-undo:' + jobId, { ifAvailable: true }, async (lock) => {
      const latest = await readQueueRecord<ApplicationJob>(applicationJobKey(tabId));
      const execution = latest?.execution;
      if (!lock || latest?.jobId !== jobId || pendingApplication(latest.status) || !execution || busySession(execution) ||
        matchesJobSession(job, session) && generationPending(session)) return false;
      let journal = Promise.resolve<unknown>(undefined);
      const engine = createExecutionCoordinator((updated) => {
        journal = journal.then(() => changeJob(tabId, jobId, () => ({ execution: updated })));
      }, { initial: execution, deliver: (request) => routeExecution(request, job.requestId, 'profile') });
      const result = await engine.undo();
      await journal;
      return Boolean(result);
    });
  }
  if (action === 'cancel') {
    if (matchesJobSession(job, session) && generationPending(session)) await cancelBackgroundAutofill(session);
    preparations.get(tabId)?.abort();
    return changeJob(tabId, jobId, (current) => ({ status: 'CANCELLED', operations: [],
      execution: current.execution && busySession(current.execution) ? {
        ...current.execution, status: 'CANCELLED', currentField: null, completedAt: Date.now(),
      } : current.execution }));
  }
  if (matchesJobSession(job, session)) {
    const retry = new Set(session.issues.filter(({ questionId, code }) =>
      questionId && ['generation-failed', 'invalid-answer', 'invalid-response', 'execution-failed'].includes(code)).map(({ questionId }) => questionId!));
    if (!retry.size) return false;
    return updateGenerationSession(tabId, job.applicantProfileId, session.request.requestId, (active) => generationPending(active) ? undefined : {
      ...active, status: 'generating', processing: { stage: 'queued', ids: [] }, error: undefined, lastTurnAt: undefined,
      completedQuestions: active.completedQuestions?.filter((id) => !retry.has(id)),
      issues: active.issues.filter(({ questionId }) => !questionId || !retry.has(questionId)),
      dispatchCounts: Object.fromEntries(Object.entries(active.dispatchCounts ?? {}).filter(([id]) => !retry.has(id))),
      transientRetries: Object.fromEntries(Object.entries(active.transientRetries ?? {}).filter(([id]) => !retry.has(id))),
      fillAttempts: Object.fromEntries(Object.entries(active.fillAttempts ?? {}).filter(([id]) => !retry.has(id))),
    });
  }
  const changed = await changeJob(tabId, jobId, (current) => current.status === 'FAILED' ?
    { status: 'REGISTERED', issue: undefined, preparationAttempts: 0, availableAt: undefined } : undefined);
  if (changed) kickPreparation();
  return changed;
}

export function stopApplicationJobForTab(tabId: number, pageId?: string, observedAt = Date.now(), nextPageUrl?: string) {
  void readQueueRecord<ApplicationJob>(applicationJobKey(tabId)).then(async (job) => {
    if (job && (!pageId || pageId === job.pageId) && job.createdAt <= observedAt &&
      (!nextPageUrl || job.applicationUrl !== nextPageUrl) &&
      pendingApplication((await queueRow(job)).status)) await controlApplicationJob(tabId, job.jobId, 'cancel');
  }).catch(console.error);
}

export async function closeApplicationJobForTab(tabId: number) {
  preparations.get(tabId)?.abort();
  void writeRegistrationFailure(tabId).catch(console.error);
  const job = await readQueueRecord<ApplicationJob>(applicationJobKey(tabId));
  if (!job || job.replacementTabId !== undefined) return;
  const row = await queueRow(job);
  if (pendingApplication(row.status)) await controlApplicationJob(tabId, job.jobId, 'cancel');
  else await changeJob(tabId, job.jobId, () => ({ status: row.status, issue: row.issue, operations: [], execution: undefined }));
}

export async function pauseReplacedApplication(tabId: number, addedTabId: number) {
  const job = await readQueueRecord<ApplicationJob>(applicationJobKey(tabId));
  if (!job) return false;
  const row = await queueRow(job);
  const tab = await browser.tabs.get(addedTabId).catch(() => undefined);
  if (!tab || tab.windowId !== job.windowId || tab.url && normalizeApplicationUrl(tab.url) !== job.applicationUrl ||
    !pendingApplication(row.status) && row.status !== 'CANCELLED') return false;
  const changed = await changeJob(tabId, job.jobId, () => ({ status: 'PAUSED', replacementTabId: addedTabId, availableAt: undefined,
    issue: 'Chrome replaced the application document. Open the application and scan it before registering again.' }));
  if (changed) {
    preparations.get(tabId)?.abort();
    const session = await readGenerationSession(tabId, job.applicantProfileId);
    if (matchesJobSession(job, session) && generationPending(session)) await cancelBackgroundAutofill(session);
  }
  return changed;
}
