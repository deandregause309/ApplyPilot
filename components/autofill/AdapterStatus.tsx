import { useEffect, useState } from 'react';
import { adapterDiagnostics } from '../../core/ats/Diagnostics';
import { assessReadiness } from '../../core/ats/Readiness';
import { readAdapterPreferences } from '../../lib/storage/adapters';
import type { ExecutionSession } from '../../models/execution';
import type { ScanResult } from '../../models/scanner';
import { secondaryButton } from '../profiles/controls';

export function AdapterStatus({ scan, session, classificationMs }: {
  scan: ScanResult; session: ExecutionSession | null; classificationMs: number | null;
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
  const report = diagnostics ? adapterDiagnostics(scan, session, classificationMs) : null;
  return <section className="mt-4 space-y-2 rounded-xl border border-slate-200 p-3 text-sm" aria-label="ATS integration">
    <h3 className="font-semibold">ATS integration</h3>
    <p>{scan.platform.id === 'greenhouse' ? 'Greenhouse' : scan.platform.id} · {adapter.id === 'generic' ? 'Generic adapter' : 'Greenhouse adapter'} {adapter.version}</p>
    <p className="capitalize">{adapter.layout.replaceAll('-', ' ')} · {scan.platform.confidence} confidence</p>
    {adapter.warnings.map((warning) => <p key={warning} className="text-amber-950">{warning}</p>)}
    <details>
      <summary className="cursor-pointer">Adapter capabilities</summary>
      <p>{adapter.capabilities.length ? adapter.capabilities.map((item) => item.replaceAll('-', ' ')).join(', ') : 'Universal form scanning and autofill'}</p>
    </details>
    {report && <>
      <details><summary className="cursor-pointer">Adapter diagnostics</summary>
        <pre className="mt-2 whitespace-pre-wrap wrap-anywhere text-xs">{JSON.stringify(report, null, 2)}</pre>
      </details>
      <button type="button" className={secondaryButton} onClick={async () => {
        try {
          await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
          setMessage('Sanitized compatibility report copied.');
        } catch { setMessage('Could not copy the compatibility report.'); }
      }}>Copy compatibility report</button>
      {message && <p role="status">{message}</p>}
    </>}
  </section>;
}

export function ApplicationReadiness({ scan, session, newFields, highlight }: {
  scan: ScanResult; session: ExecutionSession; newFields: ReadonlySet<string>; highlight: (id: string) => void;
}) {
  const result = assessReadiness(scan, session, newFields);
  return <section className="mt-4 space-y-2 rounded-xl border border-slate-200 p-3 text-sm" aria-label="Application readiness">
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
