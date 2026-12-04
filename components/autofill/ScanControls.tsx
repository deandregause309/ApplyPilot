import { primaryButton, secondaryButton } from '../profiles/controls';

export function ScanControls({ ready, busy, restricted, hasResult, automatic, onScan, onClear, onAutomaticChange }: {
  ready: boolean; busy: boolean; restricted: boolean; hasResult: boolean; automatic: boolean;
  onScan: () => void; onClear: () => void; onAutomaticChange: (enabled: boolean) => void;
}) {
  return <>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className={primaryButton} disabled={!ready || busy || restricted} onClick={onScan}>
        {busy ? 'Working…' : hasResult ? 'Rescan' : 'Scan Page'}
      </button>
      {hasResult && <button type="button" className={secondaryButton} disabled={busy} onClick={onClear}>Clear Results</button>}
    </div>
    <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
      <input className="accent-sky-800" type="checkbox" checked={automatic} disabled={!ready || busy || restricted}
        onChange={(event) => onAutomaticChange(event.target.checked)} />
      Scan automatically on this page
    </label>
  </>;
}
