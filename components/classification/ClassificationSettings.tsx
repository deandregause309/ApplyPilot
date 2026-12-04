import { useState } from 'react';
import { semanticFields, semanticIds, type SemanticField } from '../../core/classification/SemanticFieldRegistry';
import { mappingRepository } from '../../lib/storage/classification';
import type { AnalysisSettings } from '../../models/classification';
import { inputClass, secondaryButton, type Confirm } from '../profiles/controls';
import type { AnalysisStorageState } from './use-analysis-storage';

const toggles = {
  automatic: 'Analyze automatically after scanning',
  fuzzy: 'Allow minor spelling matches',
  reuseMappings: 'Reuse approved site mappings',
  preservePopulated: 'Preserve populated website fields',
} as const;

export function ClassificationSettings({ state, confirm }: { state: AnalysisStorageState; confirm: Confirm }) {
  const { settings, mappings } = state.data;
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function change(action: () => Promise<unknown>, success?: string) {
    setBusy(true);
    setMessage('');
    try { await action(); if (success) setMessage(success); }
    catch { setMessage('Could not save the classification change. Try again.'); }
    finally { setBusy(false); }
  }
  const save = (patch: Partial<AnalysisSettings>) => void change(() => mappingRepository.saveSettings(patch));
  return <section aria-labelledby="classification-settings" className="mt-5 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <h2 id="classification-settings" className="font-semibold">Classification</h2>
    {state.error && <p role="alert" className="text-sm text-red-800">{state.error}</p>}
    <fieldset disabled={!state.loaded || busy} className="space-y-3">
      <label className="block text-sm font-medium">Minimum confidence for ready proposals
        <select className={inputClass} value={settings.threshold} onChange={(event) => save({ threshold: Number(event.target.value) })}>
          {[0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1].map((score) =>
            <option key={score} value={score}>{Math.round(score * 100)}%</option>)}
        </select>
      </label>
      {Object.entries(toggles).map(([key, label]) => {
        const property = key as keyof typeof toggles;
        return <label key={key} className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-sky-800" checked={settings[property]} onChange={(event) => save({ [property]: event.target.checked })} />
          {label}
        </label>;
      })}
      <button type="button" className={secondaryButton} onClick={() => void change(() => mappingRepository.resetSettings(), 'Classification preferences reset.')}>
        Reset classification preferences
      </button>
    </fieldset>
    <div className="space-y-2 border-t border-slate-200 pt-3">
      <h3 className="text-sm font-semibold">Saved mappings</h3>
      {!mappings.length && state.loaded && <p className="text-sm text-slate-600">No mappings saved.</p>}
      {mappings.map((mapping) => <div key={mapping.id} className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm">
        <p className="font-medium wrap-anywhere">{mapping.label}</p>
        <p className="text-xs text-slate-600 wrap-anywhere">{mapping.origin}{mapping.context && ' · ' + mapping.context}</p>
        <label className="block">Semantic field
          <select className={inputClass} disabled={busy} value={mapping.semantic}
            onChange={(event) => void change(() => mappingRepository.edit(mapping.id, event.target.value as SemanticField), 'Mapping updated.')}>
            {semanticIds.filter((id) => !semanticFields[id].sensitive && semanticFields[id].types.includes(mapping.fieldType) &&
              !['UNKNOWN', 'CUSTOM_QUESTION', 'UNSUPPORTED'].includes(id)).map((id) => <option key={id} value={id}>{semanticFields[id].name}</option>)}
          </select>
        </label>
        <button type="button" className={secondaryButton} disabled={busy} onClick={async () => {
          if (await confirm({ title: 'Delete mapping?', detail: 'This field will use ordinary classification rules next time.', action: 'Delete mapping' })) {
            void change(() => mappingRepository.remove(mapping.id), 'Mapping deleted.');
          }
        }}>Delete mapping</button>
      </div>)}
      {mappings.length > 0 && <button type="button" disabled={busy} className={secondaryButton} onClick={async () => {
        if (await confirm({ title: 'Reset saved mappings?', detail: 'This removes every approved site mapping.', action: 'Reset mappings' })) {
          void change(() => mappingRepository.resetMappings(), 'Saved mappings reset.');
        }
      }}>Reset saved mappings</button>}
    </div>
    {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
  </section>;
}
