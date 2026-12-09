import { useRef, useState } from 'react';
import { profileCompleteness } from '../../lib/profiles/completeness';
import { type ApplicantProfile, type ProfileCollection, type ProfileData } from '../../models/profile';
import { decodeProfileImport } from '../../lib/profiles/repository';
import { profileRepository } from '../../lib/storage/profiles';
import { primaryButton, secondaryButton, TextField, type Confirm } from './controls';
import { ProfileEditor } from './ProfileEditor';
import { profileError, type ProfilesState } from './use-profiles';
import { SavedAnswersPanel } from './SavedAnswersPanel';
import { activeDocument } from '../../models/document';
import { resumeAnswerContext } from '../../core/classification/SavedAnswerContext';
import type { SavedAnswerPreferences } from '../../models/saved-answer';
import type { DocumentsState } from '../resumes/use-documents';

const updatedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function downloadProfiles(json: string) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'applypilot-profiles.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ProfilesPanel({ state, confirm, onDirtyChange, documents, savedPreferences }: {
  state: ProfilesState; confirm: Confirm; onDirtyChange: (dirty: boolean) => void;
  documents: DocumentsState;
  savedPreferences: SavedAnswerPreferences;
}) {
  const { collection, error, busy, save, refresh } = state;
  const [editing, setEditing] = useState<ApplicantProfile | 'new'>();
  const [libraryId, setLibraryId] = useState('');
  const [libraryDirty, setLibraryDirty] = useState(false);
  const libraryProfile = collection?.profiles.find((profile) => profile.id === (libraryId || collection.activeProfileId));
  const [renaming, setRenaming] = useState<ApplicantProfile>();
  const [name, setName] = useState('');
  const [feedback, setFeedback] = useState('');
  const [actionError, setActionError] = useState('');
  const [importing, setImporting] = useState<{ data: ProfileCollection; expected: ProfileCollection }>();
  const [transferBusy, setTransferBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const unavailable = busy || transferBusy || Boolean(error);

  async function mutate(operation: () => Promise<ProfileCollection>, message: string, after?: () => void) {
    setFeedback('');
    setActionError('');
    try {
      if (await save(operation)) {
        after?.();
        setFeedback(message);
      }
    } catch (cause) {
      setActionError(profileError(cause, 'Could not save the profile changes. Try again.'));
    }
  }

  async function readImport(file: File, expected: ProfileCollection) {
    setTransferBusy(true);
    setFeedback('');
    setActionError('');
    setImporting(undefined);
    try {
      const data = decodeProfileImport(await file.text());
      setImporting({ data, expected });
    } catch (cause) {
      setActionError(profileError(cause, 'Could not read the JSON file.'));
    } finally {
      setTransferBusy(false);
    }
  }

  async function applyImport(mode: 'merge' | 'replace') {
    if (!importing) return;
    const { data, expected } = importing;
    const replacement = mode === 'replace';
    if (!await confirm({
      title: replacement ? 'Replace all saved profiles?' : 'Import these profiles?',
      detail: replacement ? 'This will remove your existing profiles and replace them with the profiles in the file.' : 'Existing profiles will be kept. Conflicting IDs will be imported as separate copies.',
      action: replacement ? 'Replace profiles' : 'Import profiles',
    })) return;
    await mutate(() => profileRepository.importProfiles(data, mode, expected), 'Profiles imported.', () => setImporting(undefined));
  }

  async function exportProfiles() {
    setTransferBusy(true);
    setFeedback('');
    setActionError('');
    try {
      downloadProfiles(await profileRepository.exportJson());
      setFeedback('Profile export downloaded. Keep the file somewhere private.');
    } catch (cause) {
      setActionError(profileError(cause, 'Could not export profiles. Try again.'));
    } finally {
      setTransferBusy(false);
    }
  }

  const startEditor = async (profile: ApplicantProfile | 'new') => {
    if (libraryDirty && !await confirm({ title: 'Discard saved answer edits?', detail: 'The current answer edits will be lost.', action: 'Discard edits' })) return;
    setLibraryDirty(false);
    onDirtyChange(false);
    setActionError('');
    setFeedback('');
    setRenaming(undefined);
    setEditing(profile);
  };

  const saveEditor = (value: ProfileData) => {
    if (!editing) return;
    const profile = editing;
    void mutate(() => profile === 'new' ? profileRepository.create(value) : profileRepository.update(profile.id, value, profile.updatedAt),
      'Profile saved.', () => setEditing(undefined));
  };

  return <>
    {error && <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
      <p role="alert">{error}</p>
      <button type="button" className={`mt-2 ${secondaryButton}`} onClick={() => void refresh()}>Retry loading</button>
    </div>}
    {editing && <ProfileEditor key={editing === 'new' ? 'new' : editing.id} profile={editing === 'new' ? undefined : editing}
      busy={busy} confirm={confirm} onDirtyChange={onDirtyChange} onSave={saveEditor} onCancel={() => setEditing(undefined)} error={actionError} />}
    {!editing && !collection && !error && <p role="status" className="mt-4 text-sm text-slate-600">Loading profiles…</p>}
    {!editing && collection && <div className="mt-5 space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primaryButton} disabled={unavailable} onClick={() => void startEditor('new')}>New profile</button>
        <button type="button" className={secondaryButton} disabled={unavailable} onClick={() => fileInput.current?.click()}>Import JSON</button>
        <button type="button" className={secondaryButton} disabled={unavailable || !collection.profiles.length} onClick={() => void exportProfiles()}>Export JSON</button>
        <input ref={fileInput} type="file" accept=".json,application/json" aria-label="Choose a profile JSON file" hidden onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void readImport(file, collection);
        }} />
      </div>
      <p className="text-xs leading-5 text-slate-600">Profiles are stored locally. Exported JSON contains personal information.</p>
      {(busy || transferBusy) && <p role="status" className="text-sm text-slate-600">Working…</p>}
      {feedback && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{feedback}</p>}
      {actionError && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{actionError}</p>}
      {importing && <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3" aria-label="Import preview">
        <p className="text-sm text-slate-700">File ready with {importing.data.profiles.length} {importing.data.profiles.length === 1 ? 'profile' : 'profiles'}.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryButton} disabled={unavailable || !importing.data.profiles.length} onClick={() => void applyImport('merge')}>Merge profiles</button>
          <button type="button" className={secondaryButton} disabled={unavailable} onClick={() => void applyImport('replace')}>Replace all</button>
          <button type="button" className={secondaryButton} onClick={() => setImporting(undefined)}>Cancel import</button>
        </div>
      </section>}
      {!collection.profiles.length && <section className="rounded-xl border border-dashed border-slate-300 p-4">
        <h2 className="font-semibold text-slate-900">No profiles yet</h2>
        <p className="mt-1 text-sm text-slate-600">Create a profile or import one from an ApplyPilot JSON file.</p>
      </section>}
      <ul className="space-y-3">
        {collection.profiles.map((profile) => {
          const active = collection.activeProfileId === profile.id;
          const completeness = profileCompleteness(profile);
          return <li key={profile.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="min-w-0 wrap-anywhere font-semibold text-slate-950">{profile.name}</h2>
              {active && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-900">Active</span>}
            </div>
            <p className="mt-1 wrap-anywhere text-sm text-slate-600">{profile.professional.currentJobTitle || 'No job title'}</p>
            <p className="mt-2 text-xs text-slate-600">Updated <time dateTime={profile.updatedAt}>{updatedDate.format(new Date(profile.updatedAt))}</time></p>
            <label className="mt-2 block text-sm text-slate-700">{completeness}% complete
              <progress className="mt-1 block h-2 w-full accent-sky-800" max={100} value={completeness} />
            </label>
            {renaming?.id === profile.id ? <form className="mt-3 space-y-2" noValidate onSubmit={(event) => {
              event.preventDefault();
              if (!unavailable) void mutate(() => profileRepository.rename(profile.id, name, renaming.updatedAt), 'Profile renamed.', () => setRenaming(undefined));
            }}>
              <TextField label="New profile name" required value={name} onChange={setName} />
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={primaryButton} disabled={unavailable}>Save name</button>
                <button type="button" className={secondaryButton} disabled={busy} onClick={() => setRenaming(undefined)}>Cancel rename</button>
              </div>
            </form> : <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className={secondaryButton} disabled={unavailable} onClick={() => void startEditor(profile)}>Edit</button>
              <button type="button" className={secondaryButton} disabled={unavailable} onClick={() => { setName(profile.name); setRenaming(profile); }}>Rename</button>
              <button type="button" className={secondaryButton} disabled={unavailable} onClick={() => void mutate(() => profileRepository.duplicate(profile.id), 'Profile duplicated.')}>Duplicate</button>
              <button type="button" className={secondaryButton} disabled={unavailable || active}
                onClick={() => void mutate(() => profileRepository.setActive(profile.id), 'Active profile updated.')}>Set active</button>
              <button type="button" className={`${secondaryButton} text-rose-800`} disabled={unavailable} onClick={async () => {
                if (await confirm({ title: 'Delete this profile?', detail: `“${profile.name}” and its saved answers will be removed from this device.`, action: 'Delete profile' })) {
                  await mutate(() => profileRepository.remove(profile.id, profile.updatedAt), 'Profile deleted.');
                }
              }}>Delete</button>
            </div>}
          </li>;
        })}
      </ul>
      {libraryProfile && <>
        {collection.profiles.length > 1 && <label className="block text-sm">Saved answers for applicant
          <select className="ml-2 max-w-full rounded border border-slate-300 p-1" value={libraryProfile.id} onChange={async (event) => {
            const id = event.currentTarget.value;
            if (libraryDirty && !await confirm({ title: 'Discard saved answer edits?', detail: 'The current answer edits will be lost.', action: 'Discard edits' })) return;
            setLibraryId(id);
            setLibraryDirty(false);
            onDirtyChange(false);
          }}>
            {collection.profiles.map((profile) => <option value={profile.id} key={profile.id}>{profile.name}</option>)}
          </select>
        </label>}
        <SavedAnswersPanel key={libraryProfile.id} profile={libraryProfile} state={state} preferences={savedPreferences}
          resumeContext={documents.loaded ? resumeAnswerContext(activeDocument(documents.snapshot, libraryProfile.id, 'RESUME')) : undefined}
          confirm={confirm} onDirtyChange={(dirty) => { setLibraryDirty(dirty); onDirtyChange(dirty); }} />
      </>}
    </div>}
  </>;
}
