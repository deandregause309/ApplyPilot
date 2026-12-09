import { useEffect, useMemo, useState } from 'react';
import type { ApplicantProfile } from '../../models/profile';
import type { ApplicantDocument } from '../../models/document';
import { applicationStatuses, historyRanges, statusLabels, trackingPlatforms, type ApplicationRecord, type HistoryRange } from '../../models/application';
import { applicationAnalytics, dateRange, defaultHistoryFilter, filterApplications, sortOptions, type HistoryFilter } from '../../core/applications/analytics';
import { exportCsv, exportJson, maxImportBytes, parseApplicationImport } from '../../core/applications/transfer';
import { applicationRepository } from '../../lib/storage/applications';
import { CheckField, inputClass, secondaryButton, type Confirm } from '../profiles/controls';
import { ApplicationDetails, dateText } from './ApplicationDetails';
import { ApplicationDashboard } from './ApplicationDashboard';
import { ManualApplication } from './ManualApplication';
import { useApplicationRecords, useTrackingPreferences } from './use-application-tracker';

const pageSize = 20;
const empty: ApplicationRecord[] = [];
function download(text: string, format: 'csv' | 'json') {
  const blob = new Blob([text], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `applypilot-applications.${format}`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function ApplicationTracker({ profiles, activeProfileId, documents, confirm, initialId }: {
  profiles: ApplicantProfile[]; activeProfileId?: string; documents: ApplicantDocument[]; confirm: Confirm; initialId?: string;
}) {
  const { records, error, retry } = useApplicationRecords();
  const { settings } = useTrackingPreferences();
  const [filter, setFilter] = useState(defaultHistoryFilter);
  const [rangeChoice, setRange] = useState<HistoryRange>();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState(initialId);
  const [selected, setSelected] = useState<string[]>([]);
  const [notes, setNotes] = useState(false);
  const [snapshots, setSnapshots] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const all = records ?? empty;
  const range = rangeChoice ?? settings.range;
  const dates = useMemo(() => dateRange(range, from, to, new Date(now)), [range, from, to, now]);
  const filtered = useMemo(() => filterApplications(all, filter, dates, now), [all, filter, dates, now]);
  const dashboard = useMemo(() => applicationAnalytics(all, dates), [all, dates]);
  const names = new Map(profiles.map(({ id, name }) => [id, name]));
  const companyNames = [...new Set(all.flatMap(({ company }) => company ? [company] : []))].sort();
  const resumes = new Map(all.flatMap((item) => {
    const resume = item.attachedResume ?? item.selectedResume;
    return resume ? [[resume.id, resume.filename] as const] : [];
  }));
  const profileOptions = new Map([...all.map(({ profileId }) => [profileId, 'Unavailable profile'] as const), ...names]);
  const current = all.find(({ id }) => id === openId);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visiblePage = Math.min(page, pages - 1);
  const pageRecords = filtered.slice(visiblePage * pageSize, (visiblePage + 1) * pageSize);
  const selectedRecords = all.filter(({ id }) => selected.includes(id));
  const filterValue = <K extends keyof HistoryFilter>(key: K, value: HistoryFilter[K]) => {
    setFilter((previous) => ({ ...previous, [key]: value }));
    setPage(0);
  };
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); }
    catch (reason) { setFeedback({ text: reason instanceof Error ? reason.message : 'Could not update application history.', error: true }); }
    finally { setBusy(false); }
  }
  async function importFile(file?: File) {
    if (!file) return;
    if (file.size > maxImportBytes) throw new Error('This file exceeds the application history import limit.');
    const imported = await applicationRepository.import(parseApplicationImport(await file.text()));
    setFeedback({ text: `Imported ${imported.added}. Skipped ${imported.skipped} existing records.` });
  }
  async function remove(allRecords: boolean) {
    const count = allRecords ? all.length : selectedRecords.length;
    if (!count || !await confirm({ title: allRecords ? 'Clear all application history?' : 'Delete selected applications?',
      detail: `${count} records, their timelines, and reminders will be deleted. You can export history before deleting it.`,
      action: allRecords ? 'Clear all history' : 'Delete selected' })) return;
    await run(async () => {
      await applicationRepository.remove(allRecords ? undefined : selectedRecords.map(({ id }) => id));
      setSelected([]);
      setFeedback({ text: `Deleted ${count} application records.` });
    });
  }
  return <section className="my-3 space-y-3">
    <label className="block text-sm font-semibold">History date range<select className={inputClass} value={range}
      onChange={(event) => { setRange(event.currentTarget.value as HistoryRange); setPage(0); }}>
      {historyRanges.map((item) => <option key={item}>{item}</option>)}
    </select></label>
    {range === 'Custom' && <div className="grid grid-cols-2 gap-2 text-sm">
      <label>Start date<input type="date" className={inputClass} value={from} onChange={(event) => { setFrom(event.currentTarget.value); setPage(0); }} /></label>
      <label>End date<input type="date" className={inputClass} value={to} onChange={(event) => { setTo(event.currentTarget.value); setPage(0); }} /></label>
    </div>}
    {range === 'Custom' && from && to && from > to && <p role="alert" className="text-sm text-rose-800">Choose an end date on or after the start date.</p>}
    {records && <ApplicationDashboard data={dashboard} profileNames={names} />}
    <details className="rounded-xl border border-slate-200 bg-white p-3">
      <summary className="cursor-pointer text-sm font-semibold">Add application</summary>
      <ManualApplication profiles={profiles} documents={documents} activeProfileId={activeProfileId} confirm={confirm} open={setOpenId} />
    </details>
    {current && <article className="space-y-2 rounded-xl border border-sky-200 bg-white p-3">
      <div className="flex items-start justify-between gap-2"><h2 className="font-semibold break-words">{current.title ?? 'Application'}{current.company && ` · ${current.company}`}</h2>
        <button className={secondaryButton} onClick={() => setOpenId(undefined)}>Close details</button></div>
      <ApplicationDetails key={current.id} item={current} profile={names.get(current.profileId) ?? 'Unavailable profile'}
        savedAnswers={profiles.find(({ id }) => id === current.profileId)?.savedAnswers ?? []} confirm={confirm} onDeleted={() => setOpenId(undefined)} />
    </article>}
    <div className="space-y-2">
      <label className="block text-sm font-semibold">Search applications<input type="search" className={inputClass}
        value={filter.query} onChange={(event) => filterValue('query', event.currentTarget.value)} /></label>
      <details><summary className="cursor-pointer text-sm font-semibold">Filters and sorting</summary>
        <div className="grid grid-cols-2 gap-2 pt-2 text-sm">
          {([
            ['status', 'Status', applicationStatuses.map((status) => [status, statusLabels[status]])],
            ['profile', 'Applicant profile', [...profileOptions]], ['ats', 'ATS', trackingPlatforms.map((entry) => [entry, entry])],
            ['company', 'Company', companyNames.map((entry) => [entry, entry])], ['resume', 'Resume', [...resumes]],
            ['followUp', 'Follow-up', ['Upcoming', 'Overdue', 'None'].map((entry) => [entry, entry])],
            ['sort', 'Sort', sortOptions.map((entry) => [entry, entry])],
          ] as const).map(([key, label, options]) => <label key={key} className="block">{label}
            <select value={filter[key]} className={inputClass} onChange={(event) => filterValue(key, event.currentTarget.value as never)}>
              {key !== 'sort' && <option value="">All</option>}
              {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>)}
        </div>
      </details>
    </div>
    <h2 className="text-sm font-semibold">Applications {records && `(${filtered.length})`}</h2>
    {error && <div className="space-y-2">
      <p role="alert" className="text-sm text-rose-800">{error} Close any other ApplyPilot panels and retry.</p>
      <button className={secondaryButton} onClick={retry}>Retry history</button>
    </div>}
    {!records && !error && <p role="status" className="text-sm">Loading applications…</p>}
    {records && !filtered.length && <p className="text-sm text-slate-600">{all.length ? 'No applications match your filters.' : 'No applications yet. Scan a job application or add one here.'}</p>}
    <ul className="space-y-2">{pageRecords.map((item) => <li key={item.id} className="flex gap-2 rounded-xl border border-slate-200 bg-white p-3">
      <input className="mt-1 self-start" type="checkbox" checked={selected.includes(item.id)} aria-label={`Select ${item.title ?? 'application'}`}
        onChange={(event) => { const checked = event.currentTarget.checked; setSelected((previous) => checked ? [...previous, item.id] : previous.filter((id) => id !== item.id)); }} />
      <button type="button" className="min-w-0 flex-1 text-left text-sm" onClick={() => setOpenId(item.id)} aria-expanded={openId === item.id}>
        <strong className="block break-words">{item.title ?? 'Untitled application'}</strong>
        <span className="block break-words">{[item.company, item.location, item.identity.platform].filter(Boolean).join(' · ')}</span>
        <span className="block text-xs text-slate-600">{statusLabels[item.status]} · {names.get(item.profileId) ?? 'Unavailable profile'}{
          (item.attachedResume ?? item.selectedResume) && ` · ${(item.attachedResume ?? item.selectedResume)?.filename}`}</span>
        <span className="block text-xs text-slate-600">{item.submittedAt !== undefined && `Applied ${dateText(item.submittedAt)} · `}Updated {dateText(item.updatedAt)}</span>
        {item.followUp && <span className={`block text-xs ${item.followUp.at <= now ? 'text-rose-800' : 'text-sky-800'}`}>
          {item.followUp.at <= now ? 'Overdue follow-up' : 'Follow-up'} · {dateText(item.followUp.at)}</span>}
      </button>
    </li>)}</ul>
    {pages > 1 && <div className="flex items-center justify-between gap-2 text-sm">
      <button className={secondaryButton} disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)}>Previous</button>
      <span>Page {visiblePage + 1} of {pages}</span>
      <button className={secondaryButton} disabled={visiblePage === pages - 1} onClick={() => setPage(visiblePage + 1)}>Next</button>
    </div>}
    <details className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Import, export and delete</summary>
      <div className="mt-2 space-y-2">
        <CheckField label="Include private notes, interview details and reminder messages" checked={notes} onChange={setNotes} />
        <CheckField label="Include job description snapshots" checked={snapshots} onChange={setSnapshots} />
        <p className="text-xs text-slate-600">{selectedRecords.length ? `Exporting ${selectedRecords.length} selected applications.` : 'Exporting all applications.'}</p>
        <div className="flex flex-wrap gap-2">
          <button className={secondaryButton} disabled={!all.length} onClick={() => download(exportCsv(selectedRecords.length ? selectedRecords : all, { notes, snapshots }), 'csv')}>Export CSV</button>
          <button className={secondaryButton} disabled={!all.length} onClick={() => download(exportJson(selectedRecords.length ? selectedRecords : all, { notes, snapshots }), 'json')}>Export JSON</button>
        </div>
        <label className="block">Import JSON<input type="file" accept="application/json,.json" className={inputClass} disabled={busy}
          onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void run(() => importFile(file)); }} /></label>
        <div className="flex flex-wrap gap-2">
          <button className={secondaryButton} disabled={busy || !selectedRecords.length} onClick={() => void remove(false)}>Delete selected</button>
          <button className={secondaryButton} disabled={busy || !all.length} onClick={() => void remove(true)}>Clear all history</button>
        </div>
      </div>
    </details>
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'text-sm text-rose-800' : 'text-sm text-slate-700'}>{feedback.text}</p>}
  </section>;
}
