import { useEffect, useState } from 'react';
import { documentRepository, readDocumentPreferences } from '../../lib/storage/documents';
import { defaultDocumentPreferences, type DocumentSnapshot } from '../../models/document';

export function useDocuments() {
  const [state, setState] = useState({
    snapshot: { documents: [], selections: [] } as DocumentSnapshot,
    preferences: defaultDocumentPreferences, loaded: false, error: '',
  });
  useEffect(() => {
    let active = true;
    let revision = 0;
    function refresh() {
      const request = ++revision;
      void Promise.all([documentRepository.list(), readDocumentPreferences()]).then(([snapshot, preferences]) => {
        if (active && request === revision) setState({ snapshot, preferences, loaded: true, error: '' });
      }).catch(() => {
        if (active && request === revision) setState((previous) => ({ ...previous, error: 'Local documents could not be loaded.', loaded: true }));
      });
    }
    const unsubscribe = documentRepository.subscribe(refresh);
    refresh();
    return () => { active = false; unsubscribe(); };
  }, []);
  return state;
}
export type DocumentsState = ReturnType<typeof useDocuments>;
