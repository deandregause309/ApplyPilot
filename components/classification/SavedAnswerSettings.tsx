import { useState } from 'react';
import { mappingRepository } from '../../lib/storage/classification';
import { defaultSavedAnswerPreferences, type SavedAnswerPreferences } from '../../models/saved-answer';
import { CheckField, inputClass } from '../profiles/controls';
import { AnswerScopeSelect } from './SavedAnswerActions';
import type { AnalysisStorageState } from './use-analysis-storage';

const toggles = {
  enabled: 'Match saved answers to application questions',
  exact: 'Automatically reuse approved exact matches',
  normalized: 'Automatically reuse approved normalized matches',
  similar: 'Suggest similar questions for review',
  autoSaveAI: 'Automatically save approved AI answers in the default scope',
} as const;

export function SavedAnswerSettings({ state }: { state: AnalysisStorageState }) {
  const preferences = state.data.settings.savedAnswers ?? defaultSavedAnswerPreferences;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(patch: Partial<SavedAnswerPreferences>) {
    setBusy(true);
    setError('');
    try { await mappingRepository.saveSettings({ savedAnswers: { ...preferences, ...patch } }); }
    catch { setError('Could not save preferences. Try again.'); }
    finally { setBusy(false); }
  }
  return <section className="mt-5 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <h2 className="font-semibold">Saved answers</h2>
    <fieldset disabled={!state.loaded || busy} className="space-y-3 text-sm">
      {Object.entries(toggles).map(([id, label]) => {
        const key = id as keyof typeof toggles;
        return <CheckField key={id} label={label} checked={preferences[key]} onChange={(checked) => void save({ [key]: checked })} />;
      })}
      <AnswerScopeSelect value={preferences.defaultScope} onChange={(defaultScope) => void save({ defaultScope })} />
      <label className="block">Review time-sensitive answers after
        <select className={inputClass} value={preferences.freshnessDays} onChange={(event) => void save({ freshnessDays: Number(event.currentTarget.value) })}>
          {[30, 60, 90, 180, 365].map((days) => <option key={days} value={days}>{days} days</option>)}
        </select>
      </label>
    </fieldset>
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
  </section>;
}
