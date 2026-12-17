import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { pendingApplication, queuePrefix, type ApplicationQueueRow } from '../../core/ai/ApplicationQueue';
import { sessionPrefix } from '../../lib/storage/ai';
import { watchQueueRecords } from '../../lib/storage/application-queue';
import { normalizeApplicationUrl } from '../../core/applications/identity';
import { secondaryButton } from '../profiles/controls';

export function useApplicationQueue() {
  const [rows, setRows] = useState<ApplicationQueueRow[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    let revision = 0;
    const refresh = () => {
      const attempt = ++revision;
      void browser.runtime.sendMessage({ type: 'applypilot/application-queue', action: 'list' }).then((result: unknown) => {
        if (!active || attempt !== revision) return;
        if (!Array.isArray(result)) throw new Error('The application queue could not be read.');
        setRows(result as ApplicationQueueRow[]);
        setError('');
      }).catch(() => { if (active && attempt === revision) setError('The application queue could not be read.'); });
    };
    const schedule = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; refresh(); }, 250);
    };
    const stopJobs = watchQueueRecords(queuePrefix, schedule);
    const stopSessions = watchQueueRecords(sessionPrefix, schedule);
    const observeFailure: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
      if (area === 'session' && 'application.queue-registration-failures' in changes) schedule();
    };
    browser.storage.onChanged.addListener(observeFailure);
    refresh();
    return () => { active = false; stopJobs(); stopSessions(); clearTimeout(timer); browser.storage.onChanged.removeListener(observeFailure); };
  }, []);
  return { rows, error };
}

export async function queueAction(action: 'cancel' | 'retry' | 'undo-preparation',
  { tabId, jobId }: Pick<ApplicationQueueRow, 'tabId' | 'jobId'>) {
  const result: unknown = await browser.runtime.sendMessage({ type: 'applypilot/application-queue', action, tabId, jobId });
  if (result === true) return;
  throw new Error(typeof result === 'object' && result && 'error' in result && typeof result.error === 'string' ?
    result.error : 'The application cannot be changed in its current state.');
}

export function ApplicationQueuePanel({ rows, error }: ReturnType<typeof useApplicationQueue>) {
  const [actionError, setActionError] = useState('');
  const queued = rows.filter(({ status }) => status === 'REGISTERED' || status === 'QUEUED').length;
  const complete = rows.filter(({ status }) => status === 'COMPLETED').length;
  const processing = rows.filter(({ status }) => ['PREPARING', 'GENERATING', 'VALIDATING', 'FILLING', 'VERIFYING'].includes(status)).length;
  const attention = rows.filter(({ status }) => ['FAILED', 'NEEDS_INFORMATION', 'PARTIALLY_COMPLETED', 'PAUSED'].includes(status)).length;
  function act(run: () => Promise<unknown>) {
    setActionError('');
    void run().catch((reason: unknown) => setActionError(reason instanceof Error ? reason.message : 'The queue action failed.'));
  }
  return <details className="mb-2 rounded-lg border border-slate-200 px-2 py-1.5 text-xs">
    <summary className="cursor-pointer font-medium">Application queue
      <span className="ml-1 font-normal text-slate-700" aria-label="Queue totals">
        Completed {complete} · Processing {processing} · Queued {queued} · Needs attention {attention}
      </span>
    </summary>
    {(error || actionError) && <p role="alert" className="text-rose-800">{error || actionError}</p>}
    <ul className="max-h-72 divide-y divide-slate-200 overflow-y-auto">
      {rows.map((row) => <li key={row.jobId} className="space-y-1 py-2">
        <p className="font-medium">{[row.companyName, row.jobTitle].filter(Boolean).join(' · ') || new URL(row.applicationUrl).hostname}</p>
        <p className="text-slate-700">{row.status.toLowerCase().replaceAll('_', ' ')}
          {row.queuePosition && ` · Position ${row.queuePosition}`}{row.total > 0 && ` · ${row.completed} of ${row.total} filled this run`}</p>
        {row.issue && <p className="text-amber-950">{row.issue}</p>}
        <div className="flex flex-wrap gap-1">
          <button type="button" className={secondaryButton} onClick={() => act(async () => {
            const tabId = row.replacementTabId ?? row.tabId;
            const tab = await browser.tabs.get(tabId).catch(() => undefined);
            if (!tab || tab.windowId !== row.windowId || tab.url && normalizeApplicationUrl(tab.url) !== row.applicationUrl) {
              throw new Error('The original application tab is no longer available.');
            }
            await browser.tabs.update(tabId, { active: true });
            await browser.windows.update(row.windowId, { focused: true });
          })}>Open original tab</button>
          {pendingApplication(row.status) && <button type="button" className={secondaryButton}
            onClick={() => act(() => queueAction('cancel', row))}>Cancel</button>}
          {['FAILED', 'PARTIALLY_COMPLETED'].includes(row.status) && <button type="button" className={secondaryButton}
            onClick={() => act(() => queueAction('retry', row))}>Retry</button>}
        </div>
      </li>)}
    </ul>
  </details>;
}
