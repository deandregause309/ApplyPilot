import { useState } from 'react';
import { activeDocument, documentMimes, extractedTextLimit, type ApplicantDocument, type DocumentCategory } from '../../models/document';
import type { ApplicantProfile } from '../../models/profile';
import { documentRepository } from '../../lib/storage/documents';
import { extractDocument, prepareDocument } from '../../core/documents/DocumentService';
import { documentSections, normalizeDocumentText } from '../../core/documents/Text';
import { inputClass, primaryButton, secondaryButton, type Confirm } from '../profiles/controls';
import type { DocumentsState } from './use-documents';

export async function downloadDocument(id: string) {
  const stored = await documentRepository.read(id);
  if (!stored) throw new Error('The original document is no longer available.');
  const url = URL.createObjectURL(stored.binary);
  const link = document.createElement('a');
  link.href = url;
  link.download = stored.metadata.filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const kindLabel = (category: DocumentCategory) => category === 'RESUME' ? 'Resume' : 'Cover letter';
export const extractionLabel = { ready: 'Text ready', unavailable: 'Text unavailable', failed: 'Extraction failed' };

export function DocumentPanel({ profiles, activeProfileId, state, confirm }: {
  profiles: ApplicantProfile[]; activeProfileId?: string | null; state: DocumentsState; confirm: Confirm;
}) {
  const [profileFilter, setProfileFilter] = useState<string>();
  const [category, setCategory] = useState<DocumentCategory>('RESUME');
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const profileId = profileFilter ?? activeProfileId ?? '';
  const matches = state.snapshot.documents.filter((item) => (!profileId || item.profileId === profileId) &&
    [item.name, item.filename].some((name) => name.toLowerCase().includes(query.trim().toLowerCase())));

  async function run(action: () => Promise<void>, success: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try { await action(); setMessage(success); }
    catch (error) {
      setError(error instanceof Error ? error.message : 'The document action failed. Try again.');
      setMessage('');
    } finally { setBusy(false); }
  }

  async function upload(files: File[]) {
    if (!files.length || !profileId || busy) return;
    await run(async () => {
      // Each file is its own atomic record. Keep successful imports if another file fails.
      const errors: string[] = [];
      for (const file of files) {
        try {
          setMessage(`Reading ${file.name}…`);
          const item = await prepareDocument(file, profileId, category, state.preferences.maxMiB, () => setMessage(`Extracting text from ${file.name}…`));
          await documentRepository.save(item.metadata, item.binary);
        } catch (error) { errors.push(file.name + ' — ' + (error instanceof Error ? error.message : 'Could not save this file.')); }
      }
      if (errors.length) throw new Error(errors.join('\n'));
    }, files.length === 1 ? 'Document saved.' : 'Documents saved.');
  }

  return <section aria-label="Resume and cover letter library" className="my-3 space-y-3 text-sm">
    <fieldset disabled={busy || !state.loaded} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
      <label className="block">Applicant profile
        <select className={inputClass} value={profileId} onChange={(event) => setProfileFilter(event.currentTarget.value)}>
          <option value="">All profiles</option>
          {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select>
      </label>
      <label className="block">Document category
        <select className={inputClass} value={category} onChange={(event) => setCategory(event.currentTarget.value as DocumentCategory)}>
          <option value="RESUME">Resume</option><option value="COVER_LETTER">Cover letter</option>
        </select>
      </label>
      <label className="block rounded-lg border border-dashed border-slate-400 p-3" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
        event.preventDefault();
        void upload(Array.from(event.dataTransfer.files));
      }}>Choose files or drop them here
        <input className={inputClass} type="file" multiple disabled={!profileId} aria-label="Choose resume or cover letter"
          accept={Object.entries(documentMimes).flatMap(([ext, mime]) => ['.' + ext, mime]).join(',')}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            void upload(files);
          }} />
      </label>
      <p className="text-xs text-slate-600">{profileId ? `PDF, DOCX, or UTF-8 TXT. Up to ${state.preferences.maxMiB} MB each.` : 'Select an applicant profile to add documents.'}</p>
    </fieldset>
    {(error || state.error) && <p role="alert" className="whitespace-pre-wrap text-rose-800">{error || state.error}</p>}
    {message && <p role="status">{message}</p>}
    <label className="block">Search documents
      <input type="search" className={inputClass} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
    </label>
    {state.loaded && !matches.length && <p>No documents found.</p>}
    {matches.map((item) => <DocumentCard key={item.id + item.updatedAt} item={item} profiles={profiles}
      active={activeDocument(state.snapshot, item.profileId, item.category)?.id === item.id} busy={busy} run={run} confirm={confirm} />)}
  </section>;
}

function DocumentCard({ item, profiles, active, busy, run, confirm }: {
  item: ApplicantDocument; profiles: ApplicantProfile[]; active: boolean; busy: boolean;
  run: (action: () => Promise<void>, success: string) => Promise<void>; confirm: Confirm;
}) {
  const [name, setName] = useState(item.name);
  const [profileId, setProfileId] = useState(item.profileId);
  const extracted = item.extraction.correctedText ?? item.extraction.originalText;
  const [text, setText] = useState(extracted);
  const update = (patch: Partial<ApplicantDocument>, message: string) => run(() => documentRepository.update(item.id,
    (current) => ({ ...current, ...patch, updatedAt: new Date().toISOString() }), item.updatedAt), message);
  return <article className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 wrap-anywhere">
    <h2 className="font-semibold">{item.name}</h2>
    <p className="text-xs">{item.filename} · {item.format.toUpperCase()} · {Math.ceil(item.size / 1024)} KB</p>
    <p className="text-xs">{kindLabel(item.category)} · {profiles.find(({ id }) => id === item.profileId)?.name ?? 'Profile unavailable'}
      {active && ' · Active'} · {extractionLabel[item.extraction.status]}</p>
    {item.lastUsedAt && <p className="text-xs">Last selected on an application {new Date(item.lastUsedAt).toLocaleString()}</p>}
    {item.extraction.warnings.map((warning) => <p key={warning} className="text-xs text-amber-900">{warning}</p>)}
    <div className="flex flex-wrap gap-1.5">
      <button type="button" className={secondaryButton} disabled={busy || active} onClick={() => void run(
        () => documentRepository.select(item.profileId, item.category, item.id), 'Active document changed.')}>Set active {kindLabel(item.category).toLowerCase()}</button>
      <button type="button" className={secondaryButton} disabled={busy} onClick={() => void run(() => downloadDocument(item.id), 'Download started.')}>Download original</button>
      {item.extraction.status !== 'ready' && <button type="button" className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
        const stored = await documentRepository.read(item.id);
        if (!stored) throw new Error('The original file is unavailable.');
        const extraction = await extractDocument(new Uint8Array(await stored.binary.arrayBuffer()), item.format);
        await documentRepository.update(item.id, (current) => ({ ...current, updatedAt: new Date().toISOString(),
          extraction: { ...extraction, correctedText: current.extraction.correctedText } }), item.updatedAt);
      }, 'Extraction finished.')}>Retry extraction</button>}
    </div>
    <details>
      <summary className="cursor-pointer font-medium">Preview and edit document</summary>
      <fieldset disabled={busy} className="space-y-2 pt-2">
        {item.extraction.pageCount !== undefined && <p>{item.extraction.pageCount} PDF pages</p>}
        <p className="text-xs">Detected sections · {documentSections(extracted).map(({ title }) => title).join(', ') || 'None'}</p>
        <label className="block">Extracted text
          <textarea className={inputClass} rows={7} value={text} maxLength={extractedTextLimit}
            onChange={(event) => setText(event.currentTarget.value)} />
        </label>
        <button type="button" className={secondaryButton} disabled={text === extracted}
          onClick={() => void update({ extraction: { ...item.extraction, correctedText: normalizeDocumentText(text) } }, 'Text correction saved.')}>Save text correction</button>
        <label className="block">Display name
          <input className={inputClass} maxLength={200} value={name} onChange={(event) => setName(event.currentTarget.value)} />
        </label>
        <label className="block">Associated applicant profile
          <select className={inputClass} value={profileId} onChange={(event) => setProfileId(event.currentTarget.value)}>
            {!profiles.some(({ id }) => id === item.profileId) && <option value={item.profileId}>Profile unavailable</option>}
            {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={primaryButton} disabled={!name.trim() || name.trim() === item.name && profileId === item.profileId}
            onClick={() => void update({ name: name.trim(), profileId }, 'Document details saved.')}>Save details</button>
          <button type="button" className={secondaryButton} onClick={() => void (async () => {
            if (await confirm({ title: 'Delete this document?', detail: `${item.filename} and its extracted text will be removed from this device.`, action: 'Delete document' })) {
              await run(() => documentRepository.remove(item.id), 'Document deleted.');
            }
          })()}>Delete document</button>
        </div>
      </fieldset>
    </details>
  </article>;
}
