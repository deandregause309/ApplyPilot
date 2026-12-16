import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { assessReadiness } from '../../core/ats/Readiness';
import { orderOperations, preflight, type PreparedOperation } from '../../core/execution/Preflight';
import { sanitizedScanJson } from '../../core/scanner/ScanResultNormalizer';
import { busySession, createExecutionCoordinator, failedOperation } from '../../lib/execution/ExecutionCoordinator';
import type { ScanIssue } from '../../lib/messaging/scanner';
import { isSecureApplicationOrigin } from '../../lib/messaging/execution';
import { traceAutofill } from '../../lib/messaging/AutofillTrace';
import { readExecutionSettings, watchExecutionSettings } from '../../lib/storage/execution';
import type { AutofillPlan } from '../../models/classification';
import { defaultExecutionSettings, executionRecovery, issueText, type DeferredField, type ExecutionSession } from '../../models/execution';
import type { ApplicantProfile } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import { AnalysisPanel, type AnalysisRevision } from '../classification/AnalysisPanel';
import { ApplicationQueuePanel, queueAction, useApplicationQueue } from './ApplicationQueuePanel';
import { applicationJobKey, pendingApplication, type ApplicationJob } from '../../core/ai/ApplicationQueue';
import { readQueueRecord, watchQueueRecords } from '../../lib/storage/application-queue';
import type { AnalysisStorageState } from '../classification/use-analysis-storage';
import { secondaryButton, type Confirm } from '../profiles/controls';
import { ApplicationResume, useApplicationResumes } from '../resumes/ApplicationResume';
import { applicationResumeIdentity } from '../../core/documents/ApplicationResumeIdentity';
import { ActiveDocumentSelector } from '../resumes/ActiveDocumentSelector';
import type { DocumentsState } from '../resumes/use-documents';
import { ApplicationStatus } from './ApplicationStatus';
import { AutofillActions } from './AutofillActions';
import { useScanner } from './use-scanner';
import { ExecutionReport } from './ExecutionReport';
import { AdapterStatus, ApplicationReadiness } from './AdapterStatus';
import { applicationId } from '../../core/classification/ApplicationQuestions';
import { profileRepository } from '../../lib/storage/profiles';
import { trackedJob } from '../../core/applications/identity';
import { transition } from '../../core/applications/status';
import { preparationTracker, recordExecution } from '../../lib/applications/preparation';
import { activeDocument } from '../../models/document';
import { CurrentApplication } from '../history/CurrentApplication';
import { browser } from 'wxt/browser';
import { readGenerationPreferences, readGenerationSession, watchGenerationPreferences, watchGenerationSession } from '../../lib/storage/ai';
import { generationPending, type GenerationSession } from '../../core/ai/GenerationSession';
import { localAIConnection } from '../../lib/messaging/ollama-connection';
import { defaultOllamaModel, type GenerationPreferences } from '../../models/ai';
import type { OllamaConnection } from '../../core/ai/Ollama';

const issues: Record<ScanIssue, string> = {
  restricted: 'Chrome does not allow access to this page.',
  'insecure-page': issueText.INSECURE_PAGE,
  permission: 'Page access is unavailable. On a website, open ApplyPilot using its toolbar icon and try Scan Page.',
  'tab-changed': 'The active tab changed or is loading. Try again when it is ready.',
  timeout: 'The page did not respond in time. Try scanning again.',
  reconnect: 'Refresh the application page, then reopen ApplyPilot from its toolbar icon.',
  'content-unavailable': 'ApplyPilot’s scanner is unavailable on this tab. Refresh the page and try again.',
  'invalid-response': 'ApplyPilot received an incompatible scan result. Refresh the page and try again.',
  'scan-execution': 'ApplyPilot reached the page but could not read the form. Rescan after the application finishes loading.',
  stale: 'That field changed after the last scan. Rescan to find its current location.',
  'not-visible': 'This field has no visible location to highlight.',
  failed: 'The scanner could not complete the request. Try again.',
};
function newVisibleFields(scan: ScanResult | null | undefined, baseline: ReadonlyMap<string, boolean>) {
  return scan?.fields.filter(({ visible, id, required }) =>
    visible && (!baseline.has(id) || required && baseline.get(id) === false)) ?? [];
}

function canUndo(session: ExecutionSession | null | undefined) {
  return Boolean(session?.results.some(({ id, undo }) => undo && !session.restorations.some((item) => item.id === id)));
}

export function ScanInspector({ refreshConnection, profile, analysis, profileControl, documents, confirm, openHistory, openAISettings }: {
  refreshConnection: () => void; profile: ApplicantProfile | null; analysis: AnalysisStorageState; profileControl: ReactNode;
  documents: DocumentsState; confirm: Confirm; openHistory: (id?: string) => void;
  openAISettings: () => void;
}) {
  const { state, ready, busy, issue, dispatch, accessRequested, requestAccess, connectionTrace } = useScanner();
  const [copyMessage, setCopyMessage] = useState('');
  const [executionMessage, setExecutionMessage] = useState('');
  const [autofillAfterScan, setAutofillAfterScan] = useState<string>();
  const [executionSettings, setExecutionSettings] = useState(defaultExecutionSettings);
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const attempt = ++revision;
      void readExecutionSettings().then((settings) => {
        if (attempt === revision) setExecutionSettings(settings);
      }).catch(() => {});
    };
    const stop = watchExecutionSettings(refresh);
    refresh();
    return () => { revision++; stop(); };
  }, []);
  const [session, setSession] = useState<ExecutionSession | null>(null);
  const [localHistory, setLocalHistory] = useState<ExecutionSession[]>([]);
  const [undoing, setUndoing] = useState(false);
  const [engine] = useState(() => createExecutionCoordinator(setSession));
  const [baseline, setBaseline] = useState<{ sessionId: string; visible: ReadonlyMap<string, boolean> } | null>(null);
  const [analysisRevision, setAnalysisRevision] = useState<AnalysisRevision | null>(null);
  const result = state?.latest;
  const trackingUrl = state?.pageUrl ?? result?.application.url;
  const job = useMemo(() => result && trackingUrl ? trackedJob(result, trackingUrl, true) : undefined, [result, trackingUrl]);
  const profileId = profile?.id;
  const track = useMemo(() => job && profileId ? preparationTracker(job, profileId) : undefined, [job, profileId]);
  const [background, setBackground] = useState<GenerationSession | null>(null);
  const [preparation, setPreparation] = useState<ApplicationJob>();
  const applicationQueue = useApplicationQueue();
  const targetTab = state?.tabId;
  const targetPage = state?.pageId;
  const targetUrl = state?.pageUrl;
  const appIdentity = result && state ? applicationId(result, state.pageId) : undefined;
  const resumeIdentity = result && trackingUrl ? applicationResumeIdentity(result, trackingUrl) : undefined;
  const resumeKey = resumeIdentity?.key;
  const canonicalUrl = resumeIdentity?.canonicalUrl;
  const resumeScope = useMemo(() => state?.pageUrl && appIdentity && profileId ? {
    tabId: state.tabId, pageId: state.pageId, pageUrl: state.pageUrl, applicationId: appIdentity, profileId,
    identity: resumeKey && canonicalUrl ? { key: resumeKey, canonicalUrl } : undefined,
  } : undefined, [state?.tabId, state?.pageId, state?.pageUrl, appIdentity, profileId, resumeKey, canonicalUrl]);
  const applicationResumes = useApplicationResumes(resumeScope);
  useEffect(() => {
    if (targetTab === undefined || !profileId || !appIdentity) return;
    let mounted = true;
    let revision = 0;
    let previouslyCompleted: number | null | undefined;
    let previouslyReconciled: string | undefined;
    function refresh() {
      const attempt = ++revision;
      void readGenerationSession(targetTab!, profileId!).then((active) => {
        if (!mounted || attempt !== revision) return;
        setBackground(active?.request.preferences.provider === 'OLLAMA_LOCAL' ? active : null);
        const completion = active?.execution?.completedAt;
        const reconciled = active?.reconciledScanId;
        if (completion && completion !== previouslyCompleted || reconciled && reconciled !== previouslyReconciled) {
          void dispatch({ action: 'latest' });
        }
        previouslyCompleted = completion;
        previouslyReconciled = reconciled;
      }).catch(() => {});
    }
    const unsubscribe = watchGenerationSession(targetTab, profileId, refresh);
    refresh();
    return () => { mounted = false; unsubscribe(); };
  }, [targetTab, profileId, appIdentity, dispatch]);
  const localSession = session && session.profileId === profileId && session.tabId === state?.tabId && session.scope.pageId === state.pageId ? session : null;
  const generation = background && background.request.scope.profileId === profileId && background.request.scope.tabId === targetTab &&
    (background.pageId ? background.pageId === targetPage && background.pageUrl === targetUrl : background.request.scope.applicationId === appIdentity) ? background : null;
  const queueJob = applicationQueue.rows.find((row) =>
    row.tabId === targetTab && row.pageId === targetPage && row.applicantProfileId === profileId);
  useEffect(() => {
    if (targetTab === undefined || !targetPage || !profileId) return;
    const key = applicationJobKey(targetTab);
    let revision = 0;
    const refresh = () => {
      const attempt = ++revision;
      void readQueueRecord<ApplicationJob>(key).then((job) => {
        if (attempt === revision) setPreparation(job?.pageId === targetPage && job.applicantProfileId === profileId ? job : undefined);
      }).catch(() => {});
    };
    const stop = watchQueueRecords(key, refresh);
    refresh();
    return () => { revision++; stop(); };
  }, [targetTab, targetPage, profileId]);
  const currentPreparation = preparation?.tabId === targetTab && preparation?.pageId === targetPage &&
    preparation?.applicantProfileId === profileId ? preparation : undefined;
  const preparationExecution = currentPreparation?.jobId !== generation?.request.requestId ? currentPreparation?.execution : undefined;
  const preparing = currentPreparation && currentPreparation.jobId !== generation?.request.requestId &&
    currentPreparation.status !== 'QUEUED' && pendingApplication(currentPreparation.status);
  const queueControl = preparing ? currentPreparation : queueJob ?? currentPreparation;
  const generationBusy = Boolean(preparing || generation && generationPending(generation) || queueJob && pendingApplication(queueJob.status));
  const backgroundExecution = generation?.execution;
  const priorExecution = generation?.priorExecution;
  const localExecutions = localHistory.filter((item) => item.profileId === profileId && item.tabId === state?.tabId &&
    item.scope.pageId === state?.pageId);
  const profileExecution = [priorExecution, preparationExecution, localSession].flatMap((item) => item ? [item] : [])
    .sort((a, b) => b.startedAt - a.startedAt)[0] ?? null;
  const currentSession = backgroundExecution && (!profileExecution || backgroundExecution.startedAt >= profileExecution.startedAt) ?
    backgroundExecution : profileExecution;
  const generationUndo = [backgroundExecution, priorExecution].find(canUndo);
  const localUndo = localExecutions.find((item) => canUndo(item) && item.scope.sessionId !== priorExecution?.scope.sessionId);
  const preparationUndo = canUndo(preparationExecution) ? preparationExecution : undefined;
  const generationOwnsUndo = generationUndo && generationUndo.startedAt >= Math.max(localUndo?.startedAt ?? 0, preparationUndo?.startedAt ?? 0);
  const preparationOwnsUndo = preparationUndo && (!localUndo || preparationUndo.startedAt >= localUndo.startedAt);
  const priorUndo = Boolean(localUndo || generationUndo || preparationUndo);
  const recovery = executionRecovery((currentSession === backgroundExecution ? null : currentSession?.issue) ?? null);
  const recoveryRequired = recovery === 'reopen-panel' || recovery === 'rescan' && currentSession?.scope.scanId === result?.id;
  const executing = undoing || busySession(localSession) || busySession(preparationExecution ?? null) || generationBusy;
  const [preferences, setPreferences] = useState<GenerationPreferences>();
  const [preferencesError, setPreferencesError] = useState('');
  const [connection, setConnection] = useState<{ model: string; message: string; state?: OllamaConnection['state'] }>(
    { model: defaultOllamaModel, message: 'Checking Ollama…' });
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const attempt = ++revision;
      void readGenerationPreferences().then((saved) => {
        if (attempt === revision) { setPreferences(saved); setPreferencesError(''); }
      }).catch(() => {
        if (attempt === revision) setPreferencesError('Local AI settings could not be loaded. Reopen the panel to retry.');
      });
    };
    const unsubscribe = watchGenerationPreferences(refresh);
    refresh();
    return () => { revision++; unsubscribe(); };
  }, []);
  useEffect(() => {
    let mounted = true;
    let checking = false;
    async function refresh() {
      if (checking) return;
      checking = true;
      try {
        const reply = await localAIConnection();
        if (mounted) setConnection(reply);
      } catch {
        if (mounted) setConnection((previous) => ({ ...previous, state: 'error', message: 'Ollama connection unavailable' }));
      } finally { checking = false; }
    }
    void refresh();
    const interval = setInterval(() => void refresh(), 20_000);
    return () => { mounted = false; clearInterval(interval); };
  }, [preferences?.model, preferences?.endpoint]);
  const pageId = state?.pageId;
  useEffect(() => { if (pageId) refreshConnection(); }, [pageId, refreshConnection]);
  const newFields = new Set(currentSession && baseline?.sessionId === currentSession.scope.sessionId && result?.id !== currentSession.scope.scanId ?
    newVisibleFields(result, baseline.visible).map(({ id }) => id) :
    generation?.newFieldIds?.filter((id) => result?.fields.some(({ id: fieldId, visible }) => visible && fieldId === id)) ?? []);
  useEffect(() => () => engine.stop(), [engine]);
  const reportTab = session?.tabId;
  const reportPage = session?.scope.pageId;
  useEffect(() => {
    if (reportTab !== undefined && (reportTab !== state?.tabId || reportPage !== state.pageId)) engine.stop();
  }, [engine, reportTab, reportPage, state?.tabId, state?.pageId]);
  async function copy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify({ ...JSON.parse(sanitizedScanJson(result)), connection: connectionTrace }, null, 2));
      setCopyMessage('Sanitized scan JSON copied.');
    } catch {
      setCopyMessage('Could not copy scan JSON. Try again.');
    }
  }
  const scan = async () => {
    setCopyMessage('');
    setExecutionMessage('');
    await dispatch({ action: 'scan' });
    refreshConnection();
  };
  const highlight = (fieldId: string) => {
    if (result) void dispatch({ action: 'highlight', scanId: result.id, fieldId, scroll: true });
  };
  async function authorizeAttachments(attachments: PreparedOperation[], origin: string) {
    const filenames = attachments.map(({ operation }) => documents.snapshot.documents.find(({ id }) => id === operation.attachment?.documentId)?.filename)
      .filter(Boolean).join(', ');
    const replaces = attachments.some(({ operation }) => operation.overwrite);
    const approved = await confirm({
      title: replaces ? 'Replace and attach documents?' : 'Attach documents to this application?',
      detail: `${filenames} — ${origin}. The website may upload these files as soon as they are selected.${replaces ?
        ' Existing selections will be replaced and cannot be restored using Undo.' : ''}`,
      action: replaces ? 'Replace and autofill' : 'Attach and autofill',
    });
    if (approved && (await profileRepository.read()).activeProfileId !== profile?.id) {
      setExecutionMessage(issueText.PROFILE_CHANGED);
      return 'stale' as const;
    }
    return approved;
  }
  async function execute(plan: AutofillPlan, operations: PreparedOperation[], verifying?: () => void, executionScan = result) {
    setExecutionMessage('');
    if (!state || !executionScan || !profile || engine.busy || recoveryRequired) return;
    const origin = preflight(plan, executionScan, state.tabId, state.pageId, profile);
    if (!origin) {
      await dispatch({ action: 'scan' });
      setExecutionMessage(issueText.STALE_SCAN);
      return undefined;
    }
    if (!isSecureApplicationOrigin(origin)) {
      setExecutionMessage(issueText.INSECURE_PAGE);
      return;
    }
    const attachments = operations.filter(({ operation }) => operation.kind === 'ATTACH_FILE');
    if (attachments.length) {
      const authorized = await authorizeAttachments(attachments, origin);
      if (authorized !== true || engine.busy) return;
    }
    let settings;
    try { settings = await readExecutionSettings(); }
    catch { setExecutionMessage('Could not load autofill preferences. Try again.'); return; }
    if (engine.busy) return;
    setExecutionSettings(settings);
    const scope = { sessionId: crypto.randomUUID(), planId: plan.id, pageId: state.pageId, scanId: executionScan.id, origin };
    const visible = new Map(executionScan.fields.filter((field) => field.visible).map(({ id, required }) => [id, required]));
    const byField = new Map(executionScan.fields.map((field) => [field.id, field]));
    const deferred = plan.entries.flatMap(({ status, fieldId }): DeferredField[] => {
      if (!['NEEDS_REVIEW', 'AMBIGUOUS', 'UNSUPPORTED_FIELD'].includes(status)) return [];
      return [{ id: fieldId, label: byField.get(fieldId)?.label ?? 'Unlabelled field',
        reason: status === 'UNSUPPORTED_FIELD' ? 'unsupported' : 'review' }];
    });
    setBaseline({ sessionId: scope.sessionId, visible });
    const aiFields = new Map(plan.entries.filter(({ source }) => source === 'ai-generated')
      .map(({ fieldId, proposal }) => [fieldId, proposal?.requestId]));
    const aiTextareas = operations.filter(({ operation }) => operation.kind === 'SET_TEXTAREA' && aiFields.has(operation.fieldId));
    const fieldIds = aiTextareas.map(({ operation }) => operation.fieldId);
    const generationRequestIds = [...new Set(fieldIds.flatMap((id) => aiFields.get(id) ?? []))];
    const aiTrace = { tabId: state.tabId, requestId: scope.sessionId, fieldIds, generationRequestIds, count: fieldIds.length };
    if (aiTextareas.length) traceAutofill('AI_TEXTAREA_FILL_STARTED', aiTrace);
    const pending = engine.start({ scope, tabId: state.tabId, windowId: state.windowId,
      profileId: profile.id, profileUpdatedAt: profile.updatedAt, deferred }, orderOperations(operations), settings);
    track?.('AUTOFILL_STARTED', `start:${scope.sessionId}`);
    const completed = await pending;
    if (!completed) return;
    setLocalHistory((previous) => [completed, ...previous].slice(0, 13));
    if (track) recordExecution(track, completed, plan, operations, documents.snapshot.documents);
    const verified = new Map(completed.results.filter(({ status, verification }) => status === 'FILLED' && verification === 'verified')
      .map(({ fieldId, id }) => [fieldId, id]));
    if (aiTextareas.length) {
      const fieldIds = aiTrace.fieldIds.filter((id) => verified.has(id));
      traceAutofill('AI_TEXTAREA_VERIFIED', { ...aiTrace, fieldIds, count: fieldIds.length });
      const success = !completed.issue && fieldIds.length === aiTextareas.length;
      traceAutofill(success ? 'AUTOFILL_COMPLETED' : 'AUTOFILL_FAILED', { ...aiTrace, reason: completed.issue ?? completed.status });
    }
    const countedByWorker = new Set(operations.flatMap(({ operation }) =>
      operation.value.type === 'text' && operation.value.savedAnswer ? [operation.fieldId] : []));
    const reuseEvents = plan.entries.flatMap(({ fieldId, savedAnswerId, savedAnswerRevision }) => {
      const id = verified.get(fieldId);
      return savedAnswerId && savedAnswerRevision && id && !countedByWorker.has(fieldId) ? [{
        answerId: savedAnswerId, answerRevision: savedAnswerRevision, eventId: `${scope.sessionId}.${id}`,
      }] : [];
    });
    if (reuseEvents.length) await profileRepository.markAnswersUsed(profile.id, reuseEvents).catch(() => {});
    if (completed.issue) {
      if (completed.issue === 'PROFILE_CHANGED') setExecutionMessage(issueText.PROFILE_CHANGED);
      if (['STALE_SCAN', 'STALE_PLAN', 'FIELD_UNAVAILABLE', 'FRAME_UNAVAILABLE'].includes(completed.issue)) await dispatch({ action: 'scan' });
      return completed;
    }
    verifying?.();
    const refreshed = await dispatch({ action: 'latest' });
    const refreshedScan = refreshed?.pageId === scope.pageId ? refreshed.latest : null;
    if (refreshedScan && completed.status === 'COMPLETED') {
      const checks = assessReadiness(refreshedScan, completed, new Set(newVisibleFields(refreshedScan, visible).map(({ id }) => id)));
      if (checks.required > 0 && checks.allDetectedComplete && !checks.issues.length &&
        refreshedScan.frames.every(({ access }) => access === 'accessible')) {
        track?.('SCAN_COMPLETED', `readiness:${scope.sessionId}`, (record, events) => {
          transition(record, 'READY_TO_SUBMIT', 'autofill', Date.now(), events);
        });
      }
    }
    if (refreshedScan?.id !== scope.scanId) engine.setNewFields(newVisibleFields(refreshedScan, visible).length);
    if (settings.highlightFailures && refreshedScan) {
      const failedIds = new Set(completed.results.filter(failedOperation).map(({ fieldId }) => fieldId));
      const field = refreshedScan.fields.find((item) => item.visible && (failedIds.has(item.id) || item.required && item.hasValue === false));
      if (field) void dispatch({ action: 'highlight', scanId: refreshedScan.id, fieldId: field.id, scroll: false });
    }
    return completed;
  }

  async function undoAutofill() {
    if (executing || !state || !profileId) return;
    setUndoing(true);
    setExecutionMessage('');
    try {
      if (generationOwnsUndo && generation) {
        const undone = await browser.runtime.sendMessage({ type: 'applypilot/ai-generation', action: 'undo',
          requestId: generation.request.requestId, tabId: state.tabId, windowId: state.windowId, profileId });
        if (undone !== true) {
          setExecutionMessage(typeof undone?.error === 'string' ? undone.error : 'Could not undo the generated answers. Review the application.');
          return;
        }
      } else if (preparationOwnsUndo && queueControl) {
        await queueAction('undo-preparation', queueControl);
      } else if (localUndo) {
        const undone = await engine.undo(localUndo);
        if (undone) setLocalHistory((previous) => previous.map((item) => item.scope.sessionId === undone.scope.sessionId ? undone : item));
        if (undone && undone.restorations.length > localUndo.restorations.length) {
          track?.('AUTOFILL_UNDONE', 'undo:' + undone.scope.sessionId + ':' + undone.restorations.length, (record, events) => {
            const execution = record.executions.find(({ id }) => id === undone.scope.sessionId);
            if (execution) execution.undone = undone.status === 'UNDONE';
            transition(record, 'IN_PROGRESS', 'autofill', Date.now(), events);
          });
        }
      }
      await scan();
    } catch {
      setExecutionMessage('Could not finish Undo Autofill. Review the application.');
    } finally {
      setUndoing(false);
    }
  }

  const readiness = result ? assessReadiness(result, currentSession, newFields) : null;
  const embeds = [...new Set(result?.frames.flatMap(({ applicationUrl }) => {
    try {
      const url = new URL(applicationUrl ?? '');
      return url.protocol === 'https:' && !url.username && !url.password ? [url.href] : [];
    } catch { return []; }
  }))];
  const insecure = Boolean(state?.pageUrl && !isSecureApplicationOrigin(new URL(state.pageUrl).origin));
  const restricted = issue === 'restricted' || issue === 'insecure-page';
  const scanButton = { run: () => void scan(), disabled: !ready || busy || restricted || executing, busy, scanned: Boolean(result) };
  const autofillScanKey = (tabId: number, pageId: string, scan: ScanResult) => JSON.stringify([tabId, applicationId(scan, pageId), profileId]);
  return <section aria-labelledby="application-detection">
    <ApplicationStatus result={result} restricted={restricted} busy={busy} ready={ready && !executing} profileControl={profileControl}
      resumeControl={profile && resumeScope && <ApplicationResume key={resumeScope.applicationId + profile.id} scope={resumeScope} profile={profile}
        documents={documents} resumes={applicationResumes} disabled={executing} includeResume={preferences?.includeResume}
        jobDescription={result?.jobContext?.description?.value ?? result?.job?.description?.value ?? null}
        includeJob={preferences?.includeJobDescription === true} rescan={() => void scan()} />} />
    {job && profile && pageId && <details className="mb-2 text-xs" aria-label="Application tracking controls">
      <summary className="cursor-pointer font-medium">Application tracking</summary>
      <CurrentApplication key={JSON.stringify([job.identity.key, profile.id, state?.tabId])}
      job={job} pageId={pageId} profileId={profile.id} openHistory={openHistory} confirm={confirm}
      resume={activeDocument(documents.snapshot, profile.id, 'RESUME')} />
    </details>}
    <p role="status" className="mb-2 text-xs text-slate-700"><span className="font-semibold">Ollama · {connection.model}</span> · {connection.message}</p>
    <details className="mb-2 text-xs text-slate-700">
      <summary className="cursor-pointer font-medium">Advanced AI settings</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
      <button className={secondaryButton} type="button" onClick={openAISettings}>Local AI settings</button>
      </div>
    </details>
    {preferencesError && <p role="alert" className="mb-2 text-xs text-rose-800">{preferencesError}</p>}
    {issue && <div className="mb-2 space-y-1 text-xs text-amber-950">
      <p role="alert">{accessRequested && issue === 'permission' ?
        'Allow ApplyPilot access from Chrome’s Extensions menu to scan this site.' : issues[issue]}</p>
      {issue === 'permission' && requestAccess && !accessRequested &&
        <button type="button" className={secondaryButton} onClick={() => void requestAccess()}>Grant Page Access</button>}
      {connectionTrace && !result && <details>
        <summary className="cursor-pointer">Page connection details</summary>
        <p>Tab {connectionTrace.tabId} · Receiver {connectionTrace.receiver} · Injection {connectionTrace.injectionAttempted ? 'attempted' : 'pending'}</p>
      </details>}
    </div>}
    {result?.warnings.map((warning) => <p key={warning} className="mb-2 text-xs text-amber-950">{warning}</p>)}
    {embeds.map((url) => <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="block text-xs underline">
      Open embedded application ({new URL(url).hostname})
    </a>)}
    {executionMessage && <p role="alert" className="mb-2 text-xs text-rose-800">{executionMessage}</p>}
    <ApplicationQueuePanel {...applicationQueue} />
    {insecure && <p role="status" className="mb-2 text-xs text-amber-950">{issueText.INSECURE_PAGE}</p>}
    {newFields.size > 0 && <p className="mb-2 text-xs font-medium text-sky-800">{newFields.size} new fields detected or newly required.</p>}
    {result && state ? <AnalysisPanel key={JSON.stringify([state.tabId, applicationId(result, state.pageId), profile?.id, result.adapter?.id])}
      scan={result} page={{ tabId: state.tabId, windowId: state.windowId, documentId: state.pageId,
        browserDocumentId: state.browserDocumentId, url: state.pageUrl }}
      autoStart={autofillAfterScan === autofillScanKey(state.tabId, state.pageId, result)}
      clearAutoStart={() => setAutofillAfterScan(undefined)}
      profile={profile} storage={analysis} documents={documents} applicationResumes={applicationResumes}
      generation={generation} generationBusy={generationBusy} priorUndo={priorUndo}
      queueJob={queueJob} generationPreferences={preferences} authorizeAttachments={authorizeAttachments}
      includeResume={preferences?.includeResume}
      textareaMode={preferences?.textareaMode}
      aiUnavailable={!preferences ? preferencesError || 'Loading Local AI settings…' :
        connection.state !== 'connected' ? connection.message : undefined}
      refreshScan={async () => {
        const next = await dispatch({ action: 'scan' });
        return next?.tabId === state.tabId && next.pageId === state.pageId ? next.latest : null;
      }}
      execute={execute} executing={executing || busy}
      pageReadOnly={insecure}
      recovery={recoveryRequired ? {
        label: recovery === 'reopen-panel' ? 'Reload panel' : 'Recheck form',
        run: recovery === 'reopen-panel' ? () => window.location.reload() : () => void scan(),
      } : undefined}
      session={currentSession} localExecutions={localExecutions} newFields={newFields} onClassified={setAnalysisRevision} highlight={highlight} scanButton={scanButton}
      undoGenerated={generation && !generationBusy ? async () => {
        const restored: unknown = await browser.runtime.sendMessage({ type: 'applypilot/ai-generation', action: 'undo-generated',
          requestId: generation.request.requestId, tabId: state.tabId, windowId: state.windowId, profileId });
        if (restored !== true) return null;
        const next = await dispatch({ action: 'scan' });
        return next?.tabId === state.tabId && next.pageId === state.pageId ? next.latest : null;
      } : undefined}
      trackPreparation={track} stop={() => {
        if (queueControl && pendingApplication(queueControl.status)) {
          void queueAction('cancel', queueControl).catch((error: unknown) => setExecutionMessage(error instanceof Error ? error.message : 'Cancellation failed.'));
        } else if (generationBusy && generation) {
          void browser.runtime.sendMessage({ type: 'applypilot/ai-generation', action: 'cancel', requestId: generation.request.requestId,
            tabId: state.tabId, windowId: state.windowId, profileId }).catch(() => {});
        } else engine.stop();
      }} undo={() => void undoAutofill()} reanalyze={() => void scan()}
      remaining={readiness ? readiness.required - readiness.completed : 0} advanced={<>
        {profile && (documents.preferences.attachResume || documents.preferences.attachCoverLetter) &&
          <ActiveDocumentSelector profileId={profile.id} state={documents} disabled={executing} />}
        <AdapterStatus scan={result} session={currentSession} analysis={analysisRevision?.scanId === result.id ? analysisRevision : null} />
        {!executing && result.application.status !== 'none' && <ApplicationReadiness scan={result}
          session={currentSession} newFields={newFields} highlight={highlight} />}
        {currentSession && <ExecutionReport session={currentSession} scan={result} highlight={highlight} detailed={executionSettings.detailedReports} />}
        <div className="flex flex-wrap gap-1.5">
          <button type="button" disabled={busy || executing} className={secondaryButton}
            onClick={() => void dispatch({ action: 'remove-highlight' })}>Remove highlight</button>
          <button type="button" className={secondaryButton} onClick={() => void copy()}>Copy Scan JSON</button>
          <button type="button" disabled={busy || executing} className={secondaryButton}
            onClick={() => { setCopyMessage(''); void dispatch({ action: 'clear' }); }}>Clear Results</button>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={state.auto} disabled={busy || executing}
            onChange={(event) => void dispatch({ action: 'automatic', enabled: event.target.checked })} />
          Scan automatically on this page
        </label>
        {copyMessage && <p className="text-xs text-slate-700" role="status">{copyMessage}</p>}
      </>} /> : <AutofillActions session={null} blocked={scanButton.disabled || !profile} scan={scanButton} aiPending={Boolean(profile)}
      fill={() => {
        void dispatch({ action: 'scan' }).then((next) => {
          if (next?.latest?.application.status === 'detected') {
            setAutofillAfterScan(autofillScanKey(next.tabId, next.pageId, next.latest));
          }
        });
      }}
      disabledReason={issue ? issues[issue] : busy ? 'Waiting for the application scan.' : 'Scan an application page to begin.'} />}
  </section>;
}
