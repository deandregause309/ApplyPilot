import { useEffect, useState } from 'react';
import { defaultTrackingPreferences, type ApplicationRecord } from '../../models/application';
import { applicationRepository, readTrackingPreferences, subscribeApplications, subscribeTrackingPreferences } from '../../lib/storage/applications';

export function useTrackingPreferences() {
  const [settings, setSettings] = useState(defaultTrackingPreferences);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let version = 0;
    function reload() {
      const current = ++version;
      void readTrackingPreferences().then((next) => {
        if (current === version) { setSettings(next); setLoaded(true); setError(''); }
      }, () => { if (current === version) setError('Could not read tracking settings.'); });
    }
    const unsubscribe = subscribeTrackingPreferences(reload);
    reload();
    return () => { version++; unsubscribe(); };
  }, []);
  return { settings, error, loaded };
}

export function useApplicationRecords() {
  const [records, setRecords] = useState<ApplicationRecord[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let version = 0;
    function reload() {
      const current = ++version;
      void applicationRepository.list().then((next) => {
        if (current === version) { setRecords(next); setError(''); }
      }, () => { if (current === version) setError('Could not read application history.'); });
    }
    const unsubscribe = subscribeApplications(reload);
    reload();
    return () => { version++; unsubscribe(); };
  }, [retry]);
  return { records, error, retry: () => { setError(''); setRetry((current) => current + 1); } };
}
