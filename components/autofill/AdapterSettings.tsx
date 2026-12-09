import { useEffect, useState } from 'react';
import { readAdapterPreferences, saveAdapterPreferences } from '../../lib/storage/adapters';
import { defaultAdapterPreferences, type AdapterPreferences } from '../../models/ats';
import { secondaryButton } from '../profiles/controls';

export function AdapterSettings() {
  const [settings, setSettings] = useState<AdapterPreferences>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let mounted = true;
    void readAdapterPreferences().then((value) => { if (mounted) setSettings(value); },
      () => { if (mounted) setMessage('Could not load adapter preferences.'); });
    return () => { mounted = false; };
  }, []);
  async function save(changes: Partial<AdapterPreferences>) {
    setSaving(true);
    try {
      setSettings(await saveAdapterPreferences(changes));
      setMessage('Preferences saved. Scan the page again to apply adapter changes.');
    } catch { setMessage('Could not save adapter preferences.'); }
    finally { setSaving(false); }
  }
  const labels: Record<keyof AdapterPreferences, string> = {
    enabled: 'Enable specialized ATS adapters', greenhouse: 'Enable Greenhouse adapter',
    lever: 'Enable Lever adapter',
    fallback: 'Use generic fallback for unrecognized layouts', diagnostics: 'Display adapter diagnostics',
  };
  return <fieldset disabled={!settings || saving} className="mt-5 space-y-2 rounded-2xl border border-slate-200 bg-white p-4 text-sm">
    <legend className="font-semibold">ATS adapters</legend>
    {(Object.keys(labels) as (keyof AdapterPreferences)[]).map((key) => <label key={key} className="flex items-center gap-2">
      <input type="checkbox" checked={settings?.[key] ?? false} onChange={(event) => void save({ [key]: event.target.checked })} />
      {labels[key]}
    </label>)}
    <button type="button" className={secondaryButton} onClick={() => void save(defaultAdapterPreferences)}>Reset adapter preferences</button>
    {message && <p role="status">{message}</p>}
  </fieldset>;
}
