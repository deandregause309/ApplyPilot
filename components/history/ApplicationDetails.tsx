import { useState, type FormEvent } from 'react';
import { browser } from 'wxt/browser';
import { normalizeApplicationUrl } from '../../core/applications/identity';
import { addEvent } from '../../core/applications/status';
import { applicationStatuses, interviewStatuses, statusLabels, type ApplicationRecord, type EventType, type Interview,
  type TrackingStatus } from '../../models/application';
import { applicationRepository } from '../../lib/storage/applications';
import { inputClass, primaryButton, secondaryButton, type Confirm } from '../profiles/controls';
import type { SavedAnswer } from '../../models/profile';

export const dateText = (at?: number) => at === undefined ? '—' : new Date(at).toLocaleString();
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
function localDateTime(at?: number) {
  if (at === undefined) return '';
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
function requiredTime(form: FormData) {
  const at = Date.parse(String(form.get('at') ?? ''));
  if (!Number.isFinite(at)) throw new Error('Enter a date and time.');
  return at;
}
function PostingLink({ url, label }: { url?: string; label: string }) {
  const safe = normalizeApplicationUrl(url);
  const [error, setError] = useState(false);
  if (!safe) return null;
  return <span><button type="button" className={secondaryButton} onClick={() => {
    setError(false);
    void browser.tabs.create({ url: safe }).catch(() => setError(true));
  }}>{label}</button>{error && <span role="alert"> Could not open the link.</span>}</span>;
}
function InterviewEditor({ item, save, remove }: {
  item?: Interview; save: (interview: Interview) => void; remove?: () => void;
}) {
  const [error, setError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key) ?? '').trim();
    try {
      const at = requiredTime(form);
      const link = normalizeApplicationUrl(text('link'));
      if (text('link') && !link) throw new Error('Enter a valid HTTP or HTTPS meeting link.');
      save({ id: item?.id ?? crypto.randomUUID(), at, timeZone: item?.at === at ? item.timeZone : zone(),
        type: text('type'), round: text('round'), status: text('status') as Interview['status'],
        link, interviewer: text('interviewer'), notes: text('notes') });
      if (!item) event.currentTarget.reset();
      setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save the interview.'); }
  }
  return <form onSubmit={submit} className="space-y-2 rounded-lg border border-slate-200 p-2 text-sm">
    <div className="grid grid-cols-2 gap-2">
      <label>Type<input name="type" className={inputClass} maxLength={120} defaultValue={item?.type} placeholder="Phone screen" required /></label>
      <label>Round<input name="round" className={inputClass} maxLength={120} defaultValue={item?.round} /></label>
    </div>
    <label className="block">Date and time ({zone()})<input name="at" type="datetime-local" className={inputClass} defaultValue={localDateTime(item?.at)} required /></label>
    <label className="block">Interview status<select name="status" className={inputClass} defaultValue={item?.status}>
      {interviewStatuses.map((status) => <option key={status}>{status}</option>)}
    </select></label>
    <label className="block">Meeting link<input name="link" type="url" className={inputClass} maxLength={2000} defaultValue={item?.link} /></label>
    <label className="block">Interviewer<input name="interviewer" className={inputClass} maxLength={240} defaultValue={item?.interviewer} /></label>
    <label className="block">Interview notes<textarea name="notes" className={inputClass} maxLength={6000} defaultValue={item?.notes} /></label>
    <button className={primaryButton}>{item ? 'Save interview' : 'Add interview'}</button>
    {remove && <button type="button" className={secondaryButton} onClick={remove}>Remove interview</button>}
    <PostingLink url={item?.link} label="Open meeting link" />
    {error && <p role="alert" className="text-rose-800">{error}</p>}
  </form>;
}

export function ApplicationDetails({ item, profile, savedAnswers, confirm, onDeleted }: {
  item: ApplicationRecord; profile: string; savedAnswers: SavedAnswer[]; confirm: Confirm; onDeleted: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    try { await task(); setError(''); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update the application.'); }
    finally { setBusy(false); }
  }
  function edit(type: EventType, change: (record: ApplicationRecord) => void, reminder = false) {
    const action = () => applicationRepository.update(item.id, (record, settings) => {
      change(record);
      addEvent(record, { id: crypto.randomUUID(), source: 'user', at: Date.now(), type }, settings.events);
    });
    void run(() => reminder ? navigator.locks.request(`application-reminder:${item.id}`, action) : action());
  }
  function saveNotes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const notes = String(form.get('notes') ?? '').slice(0, 12000);
    const tags = [...new Set(String(form.get('tags') ?? '').split(',').map((tag) => tag.trim().slice(0, 60)).filter(Boolean))].slice(0, 32);
    edit('NOTE_UPDATED', (record) => { record.notes = notes; record.tags = tags; });
  }
  function saveFollowUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const at = requiredTime(form);
      const message = String(form.get('message') ?? '').slice(0, 250);
      edit('FOLLOW_UP_UPDATED', (record) => { record.followUp = { id: crypto.randomUUID(), at, timeZone: zone(), message }; }, true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Enter a date and time.'); }
  }
  const changeStatus = (status: TrackingStatus) => void run(() => applicationRepository.setStatus(item.id, status));
  const answers = item.answers.reduce((sum, answer) => ({
    generated: sum.generated + answer.generated, approved: sum.approved + answer.approved.length, unresolved: sum.unresolved + answer.unresolved,
  }), { generated: 0, approved: 0, unresolved: 0 });
  const executions = item.executions;
  const reused = new Set(executions.flatMap(({ saved }) => saved));
  const availableAnswers = savedAnswers.filter(({ id }) => reused.has(id));
  return <section aria-label="Application details" className="space-y-3 border-t border-slate-200 pt-3 text-sm">
    <div className="flex flex-wrap gap-2">
      <PostingLink url={item.jobUrl} label="Open job posting" /><PostingLink url={item.applicationUrl} label="Open application" />
    </div>
    <dl className="grid grid-cols-2 gap-2 break-words">
      <div><dt className="font-semibold">Applicant profile</dt><dd>{profile}</dd></div>
      <div><dt className="font-semibold">Submission</dt><dd>{item.confirmation ? `${dateText(item.submittedAt)} · ${item.confirmation}` : 'Unrecorded'}</dd></div>
      <div><dt className="font-semibold">Selected resume</dt><dd>{item.selectedResume?.filename ?? 'Unrecorded'}</dd></div>
      <div><dt className="font-semibold">Resume attachment</dt><dd>{item.attachedResume ? `${item.attachedResume.filename} · ${item.attachedResume.attachment?.toLowerCase().replaceAll('_', ' ')}` : 'Unrecorded'}</dd></div>
      <div><dt className="font-semibold">Cover letter</dt><dd>{item.coverLetter?.filename ?? 'Unrecorded'}</dd></div>
      <div><dt className="font-semibold">Job details</dt><dd>{[item.identity.jobId, item.location, item.employmentType, item.workplaceType].filter(Boolean).join(' · ') || 'Unavailable'}</dd></div>
    </dl>
    <label className="block font-semibold">Application status
      <select className={inputClass} value={item.status} disabled={busy} onChange={(event) => changeStatus(event.currentTarget.value as TrackingStatus)}>
        {applicationStatuses.filter((status) => status === item.status || status !== 'READY_TO_SUBMIT').map((status) =>
          <option key={status} value={status}>{statusLabels[status]}</option>)}
      </select>
    </label>
    {item.status === 'READY_TO_SUBMIT' && <p className="text-xs text-slate-600">Detected required fields passed local checks. Review the application on the employer site before submitting.</p>}
    {item.snapshot && Object.keys(item.snapshot).length > 0 && <details>
      <summary className="cursor-pointer font-semibold">Job description snapshot</summary>
      {Object.entries(item.snapshot).map(([key, text]) => <div key={key} className="my-2">
        <h4 className="font-medium capitalize">{key.replace(/([A-Z])/g, ' $1')}</h4><p className="whitespace-pre-wrap break-words">{text}</p>
      </div>)}
    </details>}
    <details><summary className="cursor-pointer font-semibold">Autofill and answer history</summary>
      <p>{executions.length} autofill runs · {executions.reduce((sum, execution) => sum + execution.verified, 0)} verified operations</p>
      <p>{answers.generated} AI answers generated · {answers.approved} approved · {answers.unresolved} unresolved</p>
      <p>{executions.reduce((sum, execution) => sum + execution.saved.length, 0)} saved answers reused · {
        executions.reduce((sum, execution) => sum + execution.manual, 0)} manual answers filled</p>
      <ul className="my-2 space-y-1">{executions.slice(-10).reverse().map((execution) => <li key={execution.id}>
        {dateText(execution.at)} · {execution.outcome.toLowerCase().replaceAll('_', ' ')} · {execution.verified}/{execution.attempted} verified {execution.undone ? '· undone' : ''}
      </li>)}</ul>
      {item.answers.length > 0 && <details>
        <summary className="cursor-pointer">AI request summaries</summary>
        <ul className="max-h-44 overflow-auto text-xs">{item.answers.slice().reverse().map((answer) => <li key={answer.requestId} className="my-2 break-words">
          {answer.requestId} · {answer.generated} generated · {answer.approved.length} approved · {answer.unresolved} unresolved
        </li>)}</ul>
      </details>}
      {reused.size > 0 && <details>
        <summary className="cursor-pointer">Referenced saved answers</summary>
        <p className="my-1 text-xs text-slate-600">Answers display the latest version from this applicant’s library.</p>
        {reused.size > availableAnswers.length && <p className="text-xs">{reused.size - availableAnswers.length} references are unavailable.</p>}
        <ul className="max-h-60 space-y-1 overflow-auto">{availableAnswers.map((answer) => <li key={answer.id}>
          <details><summary className="cursor-pointer">{answer.question}</summary><p className="whitespace-pre-wrap break-words">{answer.answer}</p></details>
        </li>)}</ul>
      </details>}
    </details>
    <details><summary className="cursor-pointer font-semibold">Timeline</summary>
      {item.events.length === 0 && <p>No events recorded.</p>}
      <ul className="max-h-60 space-y-1 overflow-auto py-2">{[...item.events].reverse().map((event) => <li key={event.id}>
        <time dateTime={new Date(event.at).toISOString()}>{dateText(event.at)}</time> · {event.type.toLowerCase().replaceAll('_', ' ')}
        {event.summary ? ` · ${statusLabels[event.summary as TrackingStatus] ?? event.summary}` : ''}
      </li>)}</ul>
    </details>
    <details><summary className="cursor-pointer font-semibold">Notes and tags{item.tags.length ? ` · ${item.tags.join(', ')}` : ''}</summary>
      <form className="space-y-2" onSubmit={saveNotes}>
        <label className="block">Notes<textarea name="notes" className={inputClass} rows={4} maxLength={12000} defaultValue={item.notes} /></label>
        <label className="block">Tags (comma separated)<input name="tags" className={inputClass} maxLength={1950} defaultValue={item.tags.join(', ')} /></label>
        <button className={primaryButton} disabled={busy}>Save notes</button>
      </form>
    </details>
    <details><summary className="cursor-pointer font-semibold">Interviews · {item.interviews.length}</summary>
      <div className="space-y-2 pt-2">{item.interviews.map((interview) => <details key={interview.id}>
        <summary className="cursor-pointer">{interview.type} · {dateText(interview.at)} · {interview.status}</summary>
        <InterviewEditor item={interview} save={(next) => edit('INTERVIEW_UPDATED', (record) => {
          record.interviews = record.interviews.map((old) => old.id === next.id ? next : old);
        })} remove={() => void (async () => {
          if (await confirm({ title: 'Remove interview?', detail: 'This interview round will be deleted.', action: 'Remove interview' })) {
            edit('INTERVIEW_UPDATED', (record) => { record.interviews = record.interviews.filter(({ id }) => id !== interview.id); });
          }
        })()} />
      </details>)}
        <InterviewEditor save={(next) => edit('INTERVIEW_UPDATED', (record) => {
          if (record.interviews.length >= 50) throw new Error('This application already has 50 interviews.');
          record.interviews.push(next);
        })} />
      </div>
    </details>
    {item.status !== 'ARCHIVED' && <details><summary className="cursor-pointer font-semibold">Follow-up{item.followUp ? ` · ${dateText(item.followUp.at)}` : ''}</summary>
      <form key={item.followUp?.id ?? 'new'} onSubmit={saveFollowUp} className="space-y-2">
        <label className="block">Date and time ({zone()})<input name="at" type="datetime-local" className={inputClass}
          defaultValue={localDateTime(item.followUp?.at)} required /></label>
        <label className="block">Reminder message<input name="message" className={inputClass} maxLength={250} defaultValue={item.followUp?.message} /></label>
        <p className="text-xs text-slate-600">Chrome may deliver this notification after it restarts. The reminder keeps the selected instant if you change time zones.</p>
        <button className={primaryButton} disabled={busy}>Schedule follow-up</button>
        {item.followUp && <button type="button" className={secondaryButton} disabled={busy} onClick={() =>
          edit('FOLLOW_UP_UPDATED', (record) => { delete record.followUp; }, true)}>Cancel follow-up</button>}
      </form>
    </details>}
    <div className="flex flex-wrap gap-2">
      <button className={secondaryButton} disabled={busy} onClick={() =>
        changeStatus(item.status === 'ARCHIVED' ? item.archivedFrom ?? 'DISCOVERED' : 'ARCHIVED')}>
        {item.status === 'ARCHIVED' ? 'Restore application' : 'Archive application'}
      </button>
      <button className={secondaryButton} disabled={busy} onClick={() => void (async () => {
        if (await confirm({ title: 'Delete this application?', detail: 'This removes the record, its timeline, and its reminder from local history.', action: 'Delete application' })) {
          await run(async () => { await applicationRepository.remove([item.id]); onDeleted(); });
        }
      })()}>Delete application</button>
    </div>
    {error && <p role="alert" className="text-rose-800">{error}</p>}
  </section>;
}
