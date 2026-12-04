import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProfileCollection } from '../../models/profile';
import { ProfileStoreError } from '../../lib/profiles/repository';
import { ProfileValidationError } from '../../lib/profiles/validation';
import { profileRepository } from '../../lib/storage/profiles';

export function profileError(error: unknown, fallback: string) {
  if (error instanceof ProfileValidationError) return error.issues.join(' ');
  return error instanceof ProfileStoreError ? error.message : fallback;
}

export function useProfiles() {
  const [collection, setCollection] = useState<ProfileCollection>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reads = useRef({ version: 0 });
  const writing = useRef(false);

  const refresh = useCallback(async () => {
    const version = ++reads.current.version;
    try {
      const data = await profileRepository.read();
      if (version === reads.current.version) {
        setCollection(data);
        setError('');
      }
    } catch (cause) {
      if (version === reads.current.version) {
        setError(profileError(cause, 'Could not load profiles. Try again.'));
      }
    }
  }, []);

  useEffect(() => {
    const request = reads.current;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = profileRepository.subscribe(() => { void refresh(); });
    } catch {
      // The initial read reports unavailable extension storage to the panel.
    }
    void refresh();
    return () => {
      request.version++;
      unsubscribe?.();
    };
  }, [refresh]);

  async function save(operation: () => Promise<ProfileCollection>) {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    try {
      await operation();
      await refresh();
      return true;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return { collection, error, busy, refresh, save };
}

export type ProfilesState = ReturnType<typeof useProfiles>;
