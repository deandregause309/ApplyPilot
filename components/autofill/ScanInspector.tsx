import { useState } from 'react';
import { planKey, planScope } from '../../core/classification/AutofillPlanBuilder';
import { sanitizedScanJson } from '../../core/scanner/ScanResultNormalizer';
import type { ScanIssue } from '../../lib/messaging/scanner';
import type { ApplicantProfile } from '../../models/profile';
import { AnalysisPanel } from '../classification/AnalysisPanel';
import type { AnalysisStorageState } from '../classification/use-analysis-storage';
import { secondaryButton } from '../profiles/controls';
import { ApplicationStatus } from './ApplicationStatus';
import { DetectedFieldList } from './DetectedFieldList';
import { ScanControls } from './ScanControls';
import { useScanner } from './use-scanner';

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
  const result = state?.latest;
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

  return <section aria-labelledby="application-detection" className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
    <h2 id="application-detection" className="font-semibold text-slate-900">Application detection</h2>
    <ApplicationStatus result={result} restricted={issue === 'restricted'} />
    <ScanControls ready={ready} busy={busy} restricted={issue === 'restricted'} hasResult={Boolean(result)} automatic={state?.auto ?? false}
      onScan={() => void scan()} onClear={() => {
        setCopyMessage('');
        void dispatch({ action: 'clear' });
      }} onAutomaticChange={(enabled) => { void dispatch({ action: 'automatic', enabled }).then(refreshConnection); }} />
    {issue && <p role="alert" className="mt-2 text-sm text-amber-950">{issues[issue]}</p>}
    {result && <>
      <AnalysisPanel key={planKey(planScope(result, state.tabId, state.pageId, profile))} scan={result}
        page={{ tabId: state.tabId, documentId: state.pageId }} profile={profile} storage={analysis} />
      <DetectedFieldList result={result} highlight={(field) => void dispatch({ action: 'highlight', scanId: result.id, fieldId: field.id, scroll: true })} />
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy} className={secondaryButton} onClick={() => void dispatch({ action: 'remove-highlight' })}>Remove highlight</button>
        <button type="button" className={secondaryButton} onClick={() => void copy()}>Copy Scan JSON</button>
      </div>
      {copyMessage && <p className="mt-2 text-xs text-slate-700" role="status">{copyMessage}</p>}
    </>}
  </section>;
}
