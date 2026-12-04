import { useEffect, useState } from 'react';
import { planKey, planScope } from '../../core/classification/AutofillPlanBuilder';
import { orderOperations, preflight, type PreparedOperation } from '../../core/execution/Preflight';
import { sanitizedScanJson } from '../../core/scanner/ScanResultNormalizer';
import { busySession, createExecutionCoordinator, failedOperation } from '../../lib/execution/ExecutionCoordinator';
import type { ScanIssue } from '../../lib/messaging/scanner';
import { readExecutionSettings } from '../../lib/storage/execution';
import type { AutofillPlan } from '../../models/classification';
import { defaultExecutionSettings, issueText, type DeferredField, type ExecutionSession } from '../../models/execution';
import type { ApplicantProfile } from '../../models/profile';
import { AnalysisPanel } from '../classification/AnalysisPanel';
import type { AnalysisStorageState } from '../classification/use-analysis-storage';
import { primaryButton, secondaryButton } from '../profiles/controls';
import { ApplicationStatus } from './ApplicationStatus';
import { DetectedFieldList } from './DetectedFieldList';
import { ScanControls } from './ScanControls';
import { useScanner } from './use-scanner';
import { ExecutionReport } from './ExecutionReport';
import { AdapterStatus, ApplicationReadiness } from './AdapterStatus';

const issues: Record<ScanIssue, string> = {
  restricted: 'Chrome does not allow access to this page.',
  permission: 'Page access is unavailable. On a website, open ApplyPilot using its toolbar icon and try Scan Page.',
  'tab-changed': 'The active tab changed or is loading. Try again when it is ready.',
  timeout: 'The page did not respond in time. Try scanning again.',
  stale: 'That field changed after the last scan. Rescan to find its current location.',
  'not-visible': 'This field has no visible location to highlight.',
  failed: 'The scanner could not complete the request. Try again.',
};
export function ScanInspector({ refreshConnection, profile, analysis }: {
  refreshConnection: () => void; profile: ApplicantProfile | null; analysis: AnalysisStorageState;
}) {
  const { state, ready, busy, issue, dispatch } = useScanner();
  const [copyMessage, setCopyMessage] = useState('');
  const [executionMessage, setExecutionMessage] = useState('');
  const [executionSettings, setExecutionSettings] = useState(defaultExecutionSettings);
  const [session, setSession] = useState<ExecutionSession | null>(null);
  const [engine] = useState(() => createExecutionCoordinator(setSession));
  const [baseline, setBaseline] = useState<{ sessionId: string; ids: ReadonlySet<string> } | null>(null);
  const [analysisTiming, setAnalysisTiming] = useState<{ scanId: string; duration: number } | null>(null);
  const result = state?.latest;
  const currentSession = session && session.tabId === state?.tabId && session.scope.pageId === state.pageId ? session : null;
  const executing = busySession(session);
  const newFields = new Set(currentSession && baseline?.sessionId === currentSession.scope.sessionId && result?.id !== currentSession.scope.scanId ?
    result?.fields.filter((field) => !baseline.ids.has(field.id)).map(({ id }) => id) : []);
  useEffect(() => () => engine.stop(), [engine]);
  const reportTab = session?.tabId;
  const reportPage = session?.scope.pageId;
  useEffect(() => {
    if (reportTab !== undefined && (reportTab !== state?.tabId || reportPage !== state.pageId)) engine.stop();
  }, [engine, reportTab, reportPage, state?.tabId, state?.pageId]);
  async function copy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(sanitizedScanJson(result));
      setCopyMessage('Sanitized scan JSON copied.');
    } catch {
      setCopyMessage('Could not copy scan JSON. Try again.');
    }
  }
  const scan = async () => {
    setCopyMessage('');
    await dispatch({ action: 'scan' });
    refreshConnection();
  };
  const highlight = (fieldId: string) => {
    if (result) void dispatch({ action: 'highlight', scanId: result.id, fieldId, scroll: true });
  };
  async function execute(plan: AutofillPlan, operations: PreparedOperation[]) {
    setExecutionMessage('');
    if (!state || !result || !profile || engine.busy) return;
    const origin = preflight(plan, result, state.tabId, state.pageId, profile);
    if (!origin) { setExecutionMessage(issueText.STALE_PLAN); return; }
    let settings;
    try { settings = await readExecutionSettings(); }
    catch { setExecutionMessage('Could not load autofill preferences. Try again.'); return; }
    if (engine.busy) return;
    setExecutionSettings(settings);
    const scope = { sessionId: crypto.randomUUID(), planId: plan.id, pageId: state.pageId, scanId: result.id, origin };
    const ids = new Set(result.fields.map(({ id }) => id));
    const byField = new Map(result.fields.map((field) => [field.id, field]));
    const deferred = plan.entries.flatMap(({ status, fieldId }): DeferredField[] => {
      if (!['NEEDS_REVIEW', 'AMBIGUOUS', 'UNSUPPORTED_FIELD'].includes(status)) return [];
      return [{ id: fieldId, label: byField.get(fieldId)?.label ?? 'Unlabelled field',
        reason: status === 'UNSUPPORTED_FIELD' ? 'unsupported' : 'review' }];
    });
    setBaseline({ sessionId: scope.sessionId, ids });
    const completed = await engine.start({ scope, tabId: state.tabId, windowId: state.windowId,
      profileId: profile.id, profileUpdatedAt: profile.updatedAt, deferred }, orderOperations(operations), settings);
    if (!completed || completed.issue) return;
    const refreshed = await dispatch({ action: 'latest' });
    const refreshedScan = refreshed?.pageId === scope.pageId ? refreshed.latest : null;
    if (refreshedScan?.id !== scope.scanId) engine.setNewFields(refreshedScan?.fields.filter((field) => !ids.has(field.id)).length ?? 0);
    if (settings.highlightFailures && refreshedScan) {
      const failedIds = new Set(completed.results.filter(failedOperation).map(({ fieldId }) => fieldId));
      const field = refreshedScan.fields.find((item) => item.visible && (failedIds.has(item.id) || item.required && item.hasValue === false));
      if (field) void dispatch({ action: 'highlight', scanId: refreshedScan.id, fieldId: field.id, scroll: false });
    }
  }

  return <section aria-labelledby="application-detection" className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
    <h2 id="application-detection" className="font-semibold text-slate-900">Application detection</h2>
    <ApplicationStatus result={result} restricted={issue === 'restricted'} />
    <ScanControls ready={ready} busy={busy || executing} restricted={issue === 'restricted'} hasResult={Boolean(result)} automatic={state?.auto ?? false}
      onScan={() => void scan()} onClear={() => {
        setCopyMessage('');
        void dispatch({ action: 'clear' });
      }} onAutomaticChange={(enabled) => { void dispatch({ action: 'automatic', enabled }).then(refreshConnection); }} />
    {issue && <p role="alert" className="mt-2 text-sm text-amber-950">{issues[issue]}</p>}
    {executionMessage && <p role="alert" className="mt-2 text-sm text-rose-800">{executionMessage}</p>}
    {result && <AdapterStatus scan={result} session={currentSession} classificationMs={
      analysisTiming && [result.id, currentSession?.scope.scanId].includes(analysisTiming.scanId) ? analysisTiming.duration : null} />}
    {currentSession && <ExecutionReport session={currentSession} scan={result ?? null} stop={engine.stop}
      undo={() => void engine.undo().then(() => scan())} rescan={() => void scan()} highlight={highlight} detailed={executionSettings.detailedReports} />}
    {!result && <button type="button" className={`mt-3 ${primaryButton}`} disabled>Autofill application</button>}
    {result && <>
      {currentSession && !executing && result.adapter?.id === 'greenhouse' && <ApplicationReadiness scan={result}
        session={currentSession} newFields={newFields} highlight={highlight} />}
      <AnalysisPanel key={planKey(planScope(result, state.tabId, state.pageId, profile))} scan={result}
        page={{ tabId: state.tabId, documentId: state.pageId }} profile={profile} storage={analysis} execute={(plan, operations) => void execute(plan, operations)}
        executing={executing || busy} newFields={newFields} onClassified={setAnalysisTiming}
        retryFields={new Set(currentSession?.results.filter(failedOperation).map(({ fieldId }) => fieldId))} />
      <DetectedFieldList result={result} highlight={(field) => void dispatch({ action: 'highlight', scanId: result.id, fieldId: field.id, scroll: true })} />
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy} className={secondaryButton} onClick={() => void dispatch({ action: 'remove-highlight' })}>Remove highlight</button>
        <button type="button" className={secondaryButton} onClick={() => void copy()}>Copy Scan JSON</button>
      </div>
      {copyMessage && <p className="mt-2 text-xs text-slate-700" role="status">{copyMessage}</p>}
    </>}
  </section>;
}
