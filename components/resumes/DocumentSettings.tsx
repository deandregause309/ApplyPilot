import { useState } from 'react';
import { saveDocumentPreferences } from '../../lib/storage/documents';
import type { DocumentPreferences } from '../../models/document';
import { CheckField, inputClass } from '../profiles/controls';
import type { DocumentsState } from './use-documents';

const toggles = {
  resumeContext: 'Enable resume text for AI', attachedResumeContext: 'Automatically use resumes uploaded on application websites',
  coverLetterContext: 'Include active cover letter in AI prompts',
  attachResume: 'Offer active resume attachment during autofill', attachCoverLetter: 'Offer active cover letter attachment during autofill',
  protectExisting: 'Protect existing attachments',
} as const;
export function DocumentSettings({ state }: { state: DocumentsState }) {
  const [error, setError] = useState('');
  async function save(patch: Partial<DocumentPreferences>) {
    try { await saveDocumentPreferences(patch); setError(''); }
    catch { setError('Could not save document preferences. Try again.'); }
  }
  return <section className="mt-5 space-y-2 rounded-xl border border-slate-200 bg-white p-4" aria-label="Document settings">
    <h2 className="font-semibold">Documents</h2>
    <fieldset disabled={!state.loaded || Boolean(state.error)} className="space-y-2 text-sm">
      {Object.entries(toggles).map(([key, label]) => {
        const option = key as keyof typeof toggles;
        return <CheckField key={key} label={label} checked={state.preferences[option]} onChange={(checked) => void save({ [option]: checked })} />;
      })}
      <p className="text-xs text-slate-600">Turning protection off permits replacement after confirmation on each batch.</p>
      <label className="block">Maximum document size (MB)
        <input className={inputClass} key={state.preferences.maxMiB} defaultValue={state.preferences.maxMiB} type="number" min={1} max={20}
          onBlur={(event) => { if (event.currentTarget.validity.valid && event.currentTarget.value) void save({ maxMiB: event.currentTarget.valueAsNumber }); }} />
      </label>
      <label className="block">Maximum document context (characters)
        <input className={inputClass} key={state.preferences.contextLimit} defaultValue={state.preferences.contextLimit}
          type="number" min={1000} max={30_000}
          onBlur={(event) => { if (event.currentTarget.validity.valid && event.currentTarget.value) void save({ contextLimit: event.currentTarget.valueAsNumber }); }} />
      </label>
    </fieldset>
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
  </section>;
}
