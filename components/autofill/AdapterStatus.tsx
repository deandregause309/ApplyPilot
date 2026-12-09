import { useEffect, useState } from 'react';
import { adapterDiagnostics } from '../../core/ats/Diagnostics';
import { assessReadiness } from '../../core/ats/Readiness';
import { readAdapterPreferences } from '../../lib/storage/adapters';
import type { ExecutionSession } from '../../models/execution';
import type { ScanResult } from '../../models/scanner';
import type { AnalysisRevision } from '../classification/AnalysisPanel';
import { secondaryButton } from '../profiles/controls';

const adapterNames = { lever: 'Lever', greenhouse: 'Greenhouse', generic: 'Generic' };
const metadataLabels = { location: 'Location',
  department: 'Department', team: 'Team', employmentType: 'Employment type', workplaceType: 'Workplace type', postingId: 'Posting ID' } as const;

export function AdapterStatus({ scan, session, analysis }: {
  scan: ScanResult; session: ExecutionSession | null; analysis: AnalysisRevision | null;
}) {
  const [diagnostics, setDiagnostics] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let mounted = true;
    void readAdapterPreferences().then((preferences) => { if (mounted) setDiagnostics(preferences.diagnostics); }, () => undefined);
    return () => { mounted = false; };
  }, [scan.id]);
  const adapter = scan.adapter;
  if (!adapter) return null;
  const report = {
    ...adapterDiagnostics(scan, session, analysis?.classificationMs ?? null, analysis?.counts.classified ?? null),
    scanRevision: scan.id,
    planRevision: analysis?.id ?? null,
    executedPlanRevision: session?.scope.planId ?? null,
    resolutionMs: analysis?.resolutionMs ?? null,
    classification: analysis?.counts ?? null,
    scanCounts: scan.counts,
    frameAccess: scan.frames.map(({ access }) => access),
    scanWarnings: scan.warnings,
    executionIssue: session?.issue ?? null,
  };
  const platform = scan.platform.id === 'lever' || scan.platform.id === 'greenhouse' ? adapterNames[scan.platform.id] : scan.platform.id;
  const metadata = scan.job && Object.entries(metadataLabels).flatMap(([key, label]) => {
    const entry = scan.job?.[key as keyof typeof metadataLabels];
    return entry ? [{ label, ...entry }] : [];
  });
  return <section className="space-y-2 text-xs" aria-label="ATS integration">
    <h3 className="font-semibold">ATS integration</h3>
    <p>{platform} · {adapterNames[adapter.id]} adapter {adapter.version}</p>
    <p className="capitalize">{adapter.layout.replaceAll('-', ' ')} · {scan.platform.confidence} confidence</p>
    {adapter.warnings.map((warning) => <p key={warning} className="text-amber-950">{warning}</p>)}
    {scan.warnings.map((warning) => <p key={warning} className="text-amber-950">{warning}</p>)}
    {metadata && metadata.length > 0 && <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      {metadata.map(({ label, value, source, confidence }) => <div key={label} className="contents">
        <dt>{label}</dt><dd className="wrap-anywhere font-medium" title={`${source.replaceAll('-', ' ')} · ${confidence} confidence`}>{value}</dd>
      </div>)}
    </dl>}
    <details>
      <summary className="cursor-pointer">Adapter capabilities</summary>
      <p>{adapter.capabilities.length ? adapter.capabilities.map((item) => item.replaceAll('-', ' ')).join(', ') : 'Universal form scanning and autofill'}</p>
    </details>
    {diagnostics &&
      <details><summary className="cursor-pointer">Adapter diagnostics</summary>
        <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap wrap-anywhere text-xs">{JSON.stringify(report, null, 2)}</pre>
      </details>
    }
    <button type="button" className={secondaryButton} onClick={async () => {
      try {
        await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
        setMessage('Sanitized compatibility report copied.');
      } catch { setMessage('Could not copy the compatibility report.'); }
    }}>Copy diagnostics</button>
    {message && <p role="status">{message}</p>}
  </section>;
}

export function ApplicationReadiness({ scan, session, newFields, highlight }: {
  scan: ScanResult; session: ExecutionSession | null; newFields: ReadonlySet<string>; highlight: (id: string) => void;
}) {
  const result = assessReadiness(scan, session, newFields);
  return <section className="space-y-2 border-t border-slate-200 pt-2 text-xs" aria-label="Application readiness">
    <h3 className="font-semibold">Application readiness</h3>
    <p>{result.stale ? 'Rescan to check current field values.' : result.allDetectedComplete ?
      'All detectable required fields are complete.' : `${result.completed} of ${result.required} visible required fields complete.`}</p>
    <p>Review the application on the website before submitting it yourself.</p>
    {result.issues.length > 0 && <details>
      <summary className="cursor-pointer">{result.issues.length} fields to review</summary>
      <ul className="space-y-2">{result.issues.map(({ field, reason }) => <li key={field.id}>
        <p className="wrap-anywhere">{field.label ?? 'Unlabelled field'} · {reason}</p>
        <button type="button" className={secondaryButton} onClick={() => highlight(field.id)}>Highlight field</button>
      </li>)}</ul>
    </details>}
  </section>;
}
