import { useState } from 'react';
import { profileRepository } from '../../lib/storage/profiles';
import { inputClass, secondaryButton } from './controls';
import { profileError, type ProfilesState } from './use-profiles';

export function ActiveProfileSelector({ state, onOpenProfiles }: { state: ProfilesState; onOpenProfiles: () => void }) {
  const [actionError, setActionError] = useState('');
  const { collection, error, busy, refresh, save } = state;
  const profiles = collection?.profiles ?? [];

  async function select(id: string) {
    if (!id) return;
    setActionError('');
    try {
      await save(() => profileRepository.setActive(id));
    } catch (cause) {
      setActionError(profileError(cause, 'Could not switch profiles. Try again.'));
    }
  }

  return <div className="mt-4">
    <label htmlFor="active-profile" className="block text-sm font-semibold text-slate-900">Active profile</label>
    <select id="active-profile" disabled={busy || Boolean(error) || !profiles.length} className={inputClass}
      value={collection?.activeProfileId ?? ''} onChange={(event) => void select(event.target.value)}>
      <option value="" disabled>{error ? 'Profiles unavailable' : !collection ? 'Loading profiles…' : profiles.length ? 'Select a profile' : 'No profiles available'}</option>
      {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
    </select>
    {error && <>
      <p role="alert" className="mt-2 text-sm text-rose-800">{error}</p>
      <button type="button" className={`mt-2 ${secondaryButton}`} onClick={() => void refresh()}>Retry loading profiles</button>
    </>}
    {actionError && <p role="alert" className="mt-2 text-sm text-rose-800">{actionError}</p>}
    {collection && !error && !profiles.length && <button type="button" className={`mt-3 ${secondaryButton}`} onClick={onOpenProfiles}>Create profile</button>}
  </div>;
}
