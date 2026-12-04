import type { ScanResult } from '../../models/scanner';

export function ScanSummary({ result }: { result: ScanResult }) {
  const { counts } = result;
  return <>
    <p className="text-xs text-slate-600">Last scan <time dateTime={result.scannedAt}>{new Date(result.scannedAt).toLocaleTimeString()}</time> · {result.durationMs} ms</p>
    <dl className="grid grid-cols-2 gap-2 rounded-lg bg-slate-100 p-3 text-xs">
      {Object.entries({ 'Total fields': counts.total, Required: counts.required, Optional: counts.optional,
        'File uploads': counts.files, Unsupported: counts.unsupported }).map(([label, value]) =>
        <div key={label}><dt className="text-slate-600">{label}</dt><dd className="font-semibold text-slate-900">{value}</dd></div>)}
    </dl>
    {result.warnings.length > 0 && <ul className="rounded-lg bg-amber-50 p-2 text-xs text-amber-950">
      {result.warnings.map((warning) => <li key={warning}>{warning}</li>)}
    </ul>}
  </>;
}
