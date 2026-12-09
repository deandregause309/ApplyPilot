import { useState } from 'react';
import { historyRanges, type TrackingPreferences } from '../../models/application';
import { saveTrackingPreferences } from '../../lib/storage/applications';
import { CheckField, inputClass } from '../profiles/controls';
import { useTrackingPreferences } from './use-application-tracker';

const toggles = [
  ['discovery', 'Automatically track detected applications'], ['duplicates', 'Show duplicate application warnings'],
  ['confirmation', 'Detect submission confirmations'], ['reminders', 'Enable follow-up notifications'],
  ['snapshots', 'Save job description snapshots'], ['events', 'Keep application timeline events'],
] as const;
export function TrackingSettings() {
  const { settings, error, loaded } = useTrackingPreferences();
  const [failure, setFailure] = useState('');
  async function save(patch: Partial<TrackingPreferences>) {
    try { await saveTrackingPreferences(patch); setFailure(''); }
    catch { setFailure('Could not save tracking preferences.'); }
  }
  return <section className="my-4 space-y-3 rounded-xl border border-slate-200 bg-white p-3">
    <h2 className="font-semibold">Application tracking</h2>
    <p className="text-xs text-slate-600">You can save jobs manually. Turn on automatic tracking to store detected job applications and visits in local History. Turn on confirmation detection to record likely submissions for tracked jobs.</p>
    <fieldset className="space-y-3 disabled:opacity-60" disabled={!loaded} aria-label="Tracking preferences">
      {toggles.map(([key, label]) => <CheckField key={key} label={label} checked={settings[key]} onChange={(value) => void save({ [key]: value })} />)}
      <label className="block text-sm">Default History date range
        <select className={inputClass} value={settings.range} onChange={(event) =>
          void save({ range: event.currentTarget.value as TrackingPreferences['range'] })}>
          {historyRanges.filter((range) => range !== 'Custom').map((range) => <option key={range}>{range}</option>)}
        </select>
      </label>
      <label className="block text-sm">Delete inactive records after
        <select className={inputClass} value={settings.retentionDays} onChange={(event) => void save({ retentionDays: Number(event.currentTarget.value) })}>
          <option value={0}>Keep until deleted</option><option value={90}>90 days</option><option value={365}>1 year</option><option value={730}>2 years</option>
        </select>
      </label>
    </fieldset>
    <p className="text-xs text-slate-600">Retention skips applications with a scheduled follow-up. Snapshot and timeline settings affect future captures.</p>
    {(error || failure) && <p role="alert" className="text-sm text-rose-800">{error || failure}</p>}
  </section>;
}
