import { useState, type FormEvent } from 'react';
import { applicationStatuses, statusLabels, type TrackingStatus } from '../../models/application';
import type { ApplicantProfile } from '../../models/profile';
import type { ApplicantDocument } from '../../models/document';
import { manualJob } from '../../core/applications/identity';
import { createApplication, transition } from '../../core/applications/status';
import { documentUsage } from '../../lib/applications/preparation';
import { applicationRepository, readTrackingPreferences } from '../../lib/storage/applications';
import { inputClass, primaryButton, type Confirm } from '../profiles/controls';

export function ManualApplication({ profiles, documents, activeProfileId, confirm, open }: {
  profiles: ApplicantProfile[]; documents: ApplicantDocument[]; activeProfileId?: string; confirm: Confirm; open: (id: string) => void;
}) {
  const [profileId, setProfileId] = useState(activeProfileId ?? profiles[0]?.id ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const field = (name: string) => String(form.get(name) ?? '').trim();
    setBusy(true);
    try {
      if (!profiles.some(({ id }) => id === profileId)) throw new Error('Choose an applicant profile.');
      const job = manualJob(field('company'), field('title'), field('jobUrl'), field('applicationUrl'));
      const settings = await readTrackingPreferences();
      const matches = await applicationRepository.duplicates(job, profileId);
      const exact = matches.find(({ kind }) => kind !== 'possible');
      if (exact) { open(exact.record.id); throw new Error('This posting is already tracked. Its existing record is open.'); }
      if (settings.duplicates && matches.length && !await confirm({ title: 'Possible duplicate', detail: 'An application for this company and title already exists. Save a separate posting?',
        action: 'Save separate application' })) return;
      const status = field('status') as TrackingStatus;
      const date = field('date') ? Date.parse(field('date') + 'T12:00:00') : undefined;
      if (date !== undefined && !Number.isFinite(date)) throw new Error('Enter a valid application date.');
      const record = createApplication(job, profileId);
      record.notes = field('notes').slice(0, 12000);
      const resume = documents.find(({ id, profileId: owner, category }) => id === field('resume') && owner === profileId && category === 'RESUME');
      if (resume) record.selectedResume = documentUsage(resume);
      transition(record, status, 'user', Date.now(), settings.events, date);
      const result = await applicationRepository.import([record]);
      if (!result.added) {
        const current = await applicationRepository.find(profileId, job.identity.key);
        if (current) open(current.id);
        throw new Error('This application was already saved.');
      }
      formElement.reset();
      open(record.id);
      setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save this application.'); }
    finally { setBusy(false); }
  }
  return <form onSubmit={(event) => void save(event)} className="mt-2 space-y-2 text-sm">
    <label className="block">Company<input name="company" className={inputClass} maxLength={600} required /></label>
    <label className="block">Job title<input name="title" className={inputClass} maxLength={600} required /></label>
    <label className="block">Job URL<input name="jobUrl" className={inputClass} maxLength={2000} type="url" /></label>
    <label className="block">Application URL<input name="applicationUrl" className={inputClass} maxLength={2000} type="url" /></label>
    <label className="block">Applicant profile<select className={inputClass} value={profileId} required onChange={(event) => setProfileId(event.currentTarget.value)}>
      <option value="">Choose a profile</option>{profiles.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label className="block">Application status<select name="status" className={inputClass} defaultValue="APPLIED">
      {applicationStatuses.filter((status) => status !== 'READY_TO_SUBMIT').map((status) =>
        <option key={status} value={status}>{statusLabels[status]}</option>)}
    </select></label>
    <label className="block">Application date<input name="date" className={inputClass} type="date" /></label>
    <label className="block">Resume used<select key={profileId} name="resume" className={inputClass}>
      <option value="">No resume recorded</option>{documents.filter((item) => item.profileId === profileId && item.category === 'RESUME')
        .map(({ id, filename }) => <option key={id} value={id}>{filename}</option>)}
    </select></label>
    <label className="block">Notes<textarea name="notes" className={inputClass} maxLength={12000} /></label>
    <button className={primaryButton} disabled={busy || !profiles.length}>Create application</button>
    {!profiles.length && <p>Create an applicant profile before adding a job.</p>}
    {error && <p role="alert" className="text-rose-800">{error}</p>}
  </form>;
}
