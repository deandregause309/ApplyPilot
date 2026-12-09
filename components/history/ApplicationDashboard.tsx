import { useState } from 'react';
import { statusLabels, type TrackingStatus } from '../../models/application';
import { inputClass } from '../profiles/controls';
import type { applicationAnalytics } from '../../core/applications/analytics';

const percent = (value: number) => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value);
export function ApplicationDashboard({ data, profileNames }: {
  data: ReturnType<typeof applicationAnalytics>; profileNames: Map<string, string>;
}) {
  const [period, setPeriod] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const metrics = [['Tracked', data.total], ['Saved', data.saved], ['In progress', data.inProgress], ['Submitted', data.submitted],
    ['Awaiting response', data.awaiting], ['Interviews', data.interviews], ['Offers', data.offers], ['Rejected', data.rejected],
    ['Withdrawn', data.withdrawn], ['Accepted', data.accepted]];
  const activity = data[period].slice(-12);
  const max = Math.max(1, ...activity.map(([, count]) => count));
  return <section aria-label="Application analytics" className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 text-sm">
    <dl className="grid grid-cols-2 gap-2 min-[440px]:grid-cols-3">
      {metrics.map(([label, value]) => <div key={label}><dt className="text-xs text-slate-600">{label}</dt>
        <dd className="text-lg font-semibold tabular-nums">{value}</dd></div>)}
    </dl>
    <details><summary className="cursor-pointer font-semibold">Activity and conversion rates</summary>
      <p className="mt-2 text-xs text-slate-600">The date range uses submission date when available and discovery date otherwise. Each conversion uses unique submitted applications in that range.</p>
      <p className="mt-2">Interview {percent(data.interviewRate)} · Offer {percent(data.offerRate)} · Rejection {percent(data.rejectionRate)}</p>
      <p>{data.savedReuses} saved answer reuses · {data.autofillSuccess}/{data.autofillTotal} completed autofill runs</p>
      <label className="mt-2 block">Submission activity<select className={inputClass} value={period}
        onChange={(event) => setPeriod(event.currentTarget.value as typeof period)}>
        <option value="daily">Daily</option><option value="weekly">Weekly (starting Monday)</option><option value="monthly">Monthly</option>
      </select></label>
      {activity.length ? <ul className="mt-2 space-y-1" aria-label="Recent submission activity">
        {activity.map(([label, count]) => <li key={label} className="grid grid-cols-[6.5rem_1fr_2rem] items-center gap-1 text-xs">
          <span>{label}</span><progress className="w-full accent-sky-700" aria-label={label} value={count} max={max} /><span>{count}</span>
        </li>)}
      </ul> : <p className="mt-2">No submissions in this date range.</p>}
      {[{ title: 'Status', rows: data.byStatus.map(([status, value]) => [statusLabels[status as TrackingStatus], value] as [string, number]) },
        { title: 'ATS', rows: data.byAts }, { title: 'Company', rows: data.byCompany },
        { title: 'Profile', rows: data.byProfile.map(([id, value]) => [profileNames.get(id) ?? 'Unavailable profile', value] as [string, number]) },
        { title: 'Resume', rows: data.byResume }].map(({ title, rows }) => rows.length > 0 && <details key={title} className="mt-2">
        <summary className="cursor-pointer">By {title.toLowerCase()}</summary>
        <dl className="max-h-44 overflow-auto">{rows.map(([label, value], index) => <div key={index} className="flex justify-between gap-2">
          <dt className="break-all">{label}</dt><dd>{value}</dd>
        </div>)}</dl>
      </details>)}
    </details>
  </section>;
}
