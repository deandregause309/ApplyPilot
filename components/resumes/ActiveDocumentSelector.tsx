import { useState } from 'react';
import { activeDocument, documentCategories } from '../../models/document';
import { documentRepository } from '../../lib/storage/documents';
import { downloadDocument, extractionLabel } from './DocumentPanel';
import { inputClass, secondaryButton } from '../profiles/controls';
import type { DocumentsState } from './use-documents';

export function ActiveDocumentSelector({ profileId, state, disabled }: {
  profileId: string; state: DocumentsState; disabled: boolean;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { snapshot, preferences } = state;
  if (!snapshot.documents.some((item) => item.profileId === profileId)) {
    return <p className="mb-2 text-xs text-slate-700">Active resume · {state.loaded ? 'None selected' : 'Loading…'}</p>;
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch { setError('Could not access this document. Open Resumes to check it.'); }
    finally { setBusy(false); }
  }
  return <fieldset disabled={disabled || busy} className="my-2 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
    <legend className="px-1 font-medium">Active documents</legend>
    {documentCategories.map((category) => {
      const options = snapshot.documents.filter((item) => item.profileId === profileId && item.category === category);
      if (!options.length) return category === 'RESUME' ? <p key={category} className="text-xs text-slate-700">Active resume · None selected</p> : null;
      const active = activeDocument(snapshot, profileId, category);
      const resume = category === 'RESUME';
      return <div key={category}>
        <label className="block">{resume ? 'Active resume' : 'Active cover letter'}
          <select className={inputClass} value={active?.id ?? ''} onChange={(event) => {
            const selected = event.currentTarget.value;
            void run(() => documentRepository.select(profileId, category, selected || null));
          }}>
            <option value="">None selected</option>
            {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {active && <div className="mt-1 flex flex-wrap items-center gap-2">
          <p className="text-xs text-slate-700">{extractionLabel[active.extraction.status]} · {(
            resume ? preferences.attachResume : preferences.attachCoverLetter) ? 'Attachment enabled for compatible fields' : 'Manual attachment'}</p>
          <button type="button" className={secondaryButton} onClick={() => void run(() => downloadDocument(active.id))}>Download original</button>
        </div>}
      </div>;
    })}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
