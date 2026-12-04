import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { createPreferencesStorage, type PanelSection } from '../../lib/storage/preferences';

function getPreferencesStorage() {
  const area = browser?.storage?.local;
  if (!area) throw new Error('Local extension storage is unavailable.');
  return createPreferencesStorage(area);
}

export function usePanelPreferences() {
  const [defaultSection, setDefaultSection] = useState<PanelSection>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let disposed = false;

    const load = async () => {
      try {
        const section = await getPreferencesStorage().getDefaultSection();
        if (!disposed) setDefaultSection(section);
      } catch {
        if (!disposed) setError('Could not load your saved preference. Reopen the panel to retry.');
      }
    };

    void load();

    return () => { disposed = true; };
  }, []);

  const saveDefaultSection = async (section: PanelSection) => {
    setSaving(true);
    setError('');
    try {
      await getPreferencesStorage().setDefaultSection(section);
      setDefaultSection(section);
    } catch {
      setError('Could not save your preference. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return { defaultSection, saving, error, saveDefaultSection };
}
