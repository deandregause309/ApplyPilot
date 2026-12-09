import { useEffect, useState } from 'react';
import { statusLabels, type ApplicationRecord, type TrackedJob } from '../../models/application';
import { applicationRepository, subscribeApplications } from '../../lib/storage/applications';
import { primaryButton, secondaryButton, type Confirm } from '../profiles/controls';
import { useTrackingPreferences } from './use-application-tracker';
import { addEvent, isSubmitted } from '../../core/applications/status';
import { documentUsage } from '../../lib/applications/preparation';
import type { ApplicantDocument } from '../../models/document';

export function CurrentApplication({ job, profileId, openHistory, confirm, pageId, resume }: {
  job: TrackedJob; profileId: string; pageId: string; openHistory: (id?: string) => void; confirm: Confirm; resume?: ApplicantDocument;
}) {
  const { settings, loaded, error: preferencesError } = useTrackingPreferences();
  const [record, setRecord] = useState<ApplicationRecord>();
  const [possible, setPossible] = useState<ApplicationRecord>();
  const [intentional, setIntentional] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!loaded) return;
    let version = 0;
    async function refresh() {
      const current = ++version;
      try {
        const next = await applicationRepository.find(profileId, job.identity.key);
        const similar = settings.duplicates && !next?.submittedAt ? (await applicationRepository.duplicates(job, profileId))
          .find(({ kind, record }) => kind === 'possible' && isSubmitted(record))?.record : undefined;
        if (current === version) { setRecord(next); setPossible(similar); setError(''); }
      } catch { if (current === version) setError('Application tracking is unavailable.'); }
    }
    const unsubscribe = subscribeApplications(() => void refresh());
    void applicationRepository.discover(job, profileId, settings).then(async (application) => {
      if (!application) return;
      await applicationRepository.update(application.id, (item, preferences) => {
        if (item.status === 'ARCHIVED' || item.submittedAt !== undefined) return false;
        const at = Date.now();
        const profileEvent = `profile:${pageId}`;
        const selected = resume && (item.selectedResume?.id !== resume.id || item.selectedResume.revision !== resume.updatedAt);
        const profileSelected = preferences.events && !item.events.some(({ id }) => id === profileEvent);
        if (!selected && !profileSelected) return false;
        if (profileSelected) addEvent(item, { id: profileEvent, type: 'PROFILE_SELECTED', at, source: 'scanner' }, true);
        if (selected) {
          item.selectedResume = documentUsage(resume);
          addEvent(item, { id: crypto.randomUUID(), type: 'RESUME_SELECTED', at, source: 'user' }, preferences.events);
        }
      });
    }).then(refresh, refresh);
    return () => { version++; unsubscribe(); };
  }, [job, profileId, settings, loaded, pageId, resume]);
  async function change(status: 'SAVED' | 'APPLIED' | 'IN_PROGRESS') {
    try {
      const current = await applicationRepository.discover(job, profileId, settings, { force: true });
      if (!current) return;
      await applicationRepository.setStatus(current.id, status);
    } catch { setError('Could not update the application.'); }
  }
  if (!loaded) return preferencesError ? <p role="status" className="my-2 text-xs text-amber-900">{preferencesError}</p> : null;
  const duplicate = settings.duplicates && !intentional && (record && isSubmitted(record) ? record : possible);
  return <section aria-label="Application tracking" className="my-2 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
    <p className="font-semibold">{record ? statusLabels[record.status] : 'New application'}</p>
    {record?.status === 'READY_TO_SUBMIT' && <p className="text-xs">Detected required fields passed local checks. Review the application on the employer site before submitting.</p>}
    {duplicate && <div role="status" className="space-y-2 rounded-lg bg-amber-50 p-2 text-amber-950">
      <p>{duplicate.id === record?.id ? 'This profile already submitted this application.' : 'This profile submitted a job with the same company and title. Check the posting before continuing.'}</p>
      <div className="flex flex-wrap gap-2">
        <button className={secondaryButton} onClick={() => openHistory(duplicate.id)}>View existing record</button>
        <button className={secondaryButton} onClick={() => setIntentional(true)}>Continue intentionally</button>
        {duplicate.id === record?.id && <button className={secondaryButton} onClick={() => void (async () => {
          if (!await confirm({ title: 'Treat this as a different posting?', detail: 'The earlier record stays in History. This page can start a new record.', action: 'Treat separately' })) return;
          try {
            await applicationRepository.excludeIdentity(duplicate.id, job.identity.key);
            await applicationRepository.discover(job, profileId, settings, { force: true });
          } catch { setError('Could not correct the posting match.'); }
        })()}>Different posting</button>}
      </div>
    </div>}
    <div className="flex flex-wrap gap-2">
      {(!record || record.status === 'DISCOVERED') && <button className={secondaryButton} onClick={() => void change('SAVED')}>Save job</button>}
      {record?.status === 'SAVED' && <button className={secondaryButton} onClick={() => void change('IN_PROGRESS')}>Resume preparation</button>}
      {(!record || !isSubmitted(record)) && record?.status !== 'ARCHIVED' && <button className={primaryButton} onClick={() => void (async () => {
        if (await confirm({ title: 'Mark this application as applied?', detail: 'Choose this after submitting on the employer site.', action: 'Mark as applied' })) await change('APPLIED');
      })()}>Mark as applied</button>}
      <button className={secondaryButton} onClick={() => openHistory(record?.id)}>{record ? 'Open application details' : 'View application history'}</button>
    </div>
    {error && <p role="status" className="text-xs text-amber-900">{error}</p>}
  </section>;
}
