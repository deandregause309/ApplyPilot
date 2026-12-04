import { useEffect, useState } from 'react';
import type { ExecutionSettings as Settings } from '../../models/execution';
import { readExecutionSettings, saveExecutionSettings } from '../../lib/storage/execution';
import { inputClass } from '../profiles/controls';

export function ExecutionSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { void readExecutionSettings().then(setSettings, () => setError(true)); }, []);
  async function update(patch: Partial<Settings>) {
    setSaving(true);
    setError(false);
    try { setSettings(await saveExecutionSettings(patch)); }
    catch { setError(true); }
    finally { setSaving(false); }
  }
  return <section className="mt-5 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <h2 className="font-semibold">Autofill execution</h2>
    {error && <p role="alert" className="text-sm text-red-800">Could not read or save execution preferences.</p>}
    {settings && <fieldset disabled={saving} className="space-y-3 text-sm">
      <label className="block">Retry attempts
        <select className={inputClass} value={settings.retries} onChange={(event) => void update({ retries: Number(event.target.value) })}>
          {[0, 1, 2].map((count) => <option key={count}>{count}</option>)}
        </select>
      </label>
      <label className="block">Operation timeout
        <select className={inputClass} value={settings.operationTimeout} onChange={(event) => void update({ operationTimeout: Number(event.target.value) })}>
          {[500, 1000, 1500, 2000, 3000].map((ms) => <option key={ms} value={ms}>{ms} ms</option>)}
        </select>
      </label>
      <label className="block">Verification timeout
        <select className={inputClass} value={settings.verificationTimeout} onChange={(event) => void update({ verificationTimeout: Number(event.target.value) })}>
          {[100, 250, 500, 800].map((ms) => <option key={ms} value={ms}>{ms} ms</option>)}
        </select>
      </label>
      <label className="flex gap-2"><input type="checkbox" checked={settings.rescan}
        onChange={(event) => void update({ rescan: event.target.checked })}/> Rescan after autofill</label>
      <label className="flex gap-2"><input type="checkbox" checked={settings.highlightFailures}
        onChange={(event) => void update({ highlightFailures: event.target.checked })}/> Highlight the first incomplete field</label>
      <label className="flex gap-2"><input type="checkbox" checked={settings.detailedReports}
        onChange={(event) => void update({ detailedReports: event.target.checked })}/> Include per-operation statuses and timings in copied reports</label>
    </fieldset>}
  </section>;
}
