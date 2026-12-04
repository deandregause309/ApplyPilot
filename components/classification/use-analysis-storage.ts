import { useEffect, useState } from 'react';
import type { AnalysisData } from '../../lib/classification/MappingRepository';
import { mappingRepository } from '../../lib/storage/classification';
import { defaultAnalysisSettings } from '../../models/classification';

const empty: AnalysisData = { version: 1, settings: defaultAnalysisSettings, mappings: [] };

export function useAnalysisStorage() {
  const [data, setData] = useState<AnalysisData>();
  const [error, setError] = useState('');
  useEffect(() => {
    let generation = 0;
    let disposed = false;
    async function refresh() {
      const revision = ++generation;
      try {
        const saved = await mappingRepository.read();
        if (!disposed && revision === generation) {
          setData(saved);
          setError('');
        }
      } catch {
        if (!disposed && revision === generation) {
          setData(undefined);
          setError('Saved classification preferences could not be read. Existing data was retained.');
        }
      }
    }
    let unsubscribe: (() => void) | undefined;
    try { unsubscribe = mappingRepository.subscribe(() => void refresh()); }
    catch { /* The load reports storage errors. */ }
    void refresh();
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);
  return { data: data ?? empty, loaded: Boolean(data), error };
}

export type AnalysisStorageState = ReturnType<typeof useAnalysisStorage>;
