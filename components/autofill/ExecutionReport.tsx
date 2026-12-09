import { useState } from 'react';
import { busySession, failedOperation, sanitizedExecutionReport } from '../../lib/execution/ExecutionCoordinator';
import { adapterHandlerIds, statusText, type ExecutionSession } from '../../models/execution';
import type { ScanResult } from '../../models/scanner';
import { inputClass, secondaryButton } from '../profiles/controls';

const deliveryStatus = (acknowledged: boolean | null) => acknowledged === null ? 'Unconfirmed' : acknowledged ? 'Yes' : 'No';

export function ExecutionReport({ session, scan, highlight, detailed }: {
  session: ExecutionSession; scan: ScanResult | null;
  highlight: (id: string) => void; detailed: boolean;
}) {
  const [filter, setFilter] = useState('all');
  const [message, setMessage] = useState('');
  const busy = busySession(session);
  const remaining = scan?.fields.filter((field) => field.required && field.hasValue === false) ?? [];
  const report = sanitizedExecutionReport(session, false);
  const transfer = report.transfers[0];
  return <section aria-labelledby="execution-details" className="space-y-2 border-t border-slate-200 pt-2 text-xs">
    <h3 id="execution-details" className="font-semibold">Execution details</h3>
    {report.failureCode && <p className="wrap-anywhere">{report.failureCode}</p>}
    {!busy && <>
      <p>{report.completed} of {report.total} operations returned a result · {report.failed} failed · {report.durationMs ?? 0} ms</p>
      {report.filesSelected > 0 && <p>{report.filesSelected} file selections · {report.uploadsPending} uploads pending · {report.uploadsConfirmed} uploads confirmed</p>}
      {transfer && <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 wrap-anywhere">
        <dt>Request ID</dt><dd>{transfer.requestId}</dd>
        <dt>Command</dt><dd>{transfer.action}</dd>
        <dt>{report.failureStage ? 'Last confirmed stage at failure' : 'Last confirmed stage'}</dt><dd>{transfer.stage}</dd>
        <dt>Dispatched to tab</dt><dd>{deliveryStatus(transfer.dispatched)}</dd>
        <dt>Content acknowledged</dt><dd>{deliveryStatus(transfer.contentAcknowledged)}</dd>
        <dt>Handler started</dt><dd>{deliveryStatus(transfer.handlerStarted)}</dd>
        {transfer.code && <><dt>Transport code</dt><dd>{transfer.code}</dd></>}
        {report.recovery && <><dt>Recovery action</dt><dd>{report.recovery === 'rescan' ? 'Recheck form' : 'Reload panel'}</dd></>}
      </dl>}
      {scan && <p>Required fields still empty in the latest scan: {remaining.length}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondaryButton} onClick={async () => {
          try {
            await navigator.clipboard.writeText(JSON.stringify(sanitizedExecutionReport(session, detailed), null, 2));
            setMessage('Sanitized execution report copied.');
          } catch { setMessage('Could not copy the report.'); }
        }}>Copy execution report</button>
      </div>
      {message && <p role="status">{message}</p>}
      <label className="block">Execution results
        <select className={inputClass} value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="all">All operations</option><option value="filled">Filled</option><option value="files">File attachments</option>
          <option value="correct">Already correct</option>
          <option value="skipped">Skipped</option><option value="failed">Failed</option>
          <option value="review">Needs review ({session.deferred.filter((field) => field.reason === 'review').length})</option>
          <option value="unsupported">Unsupported ({session.deferred.filter((field) => field.reason === 'unsupported').length})</option>
          <option value="incomplete">Required and incomplete</option>
          {scan?.adapter?.id !== 'generic' && <option value="specialized">Specialized handlers</option>}
        </select>
      </label>
      {filter === 'incomplete' ? <ul className="space-y-2">
        {remaining.map((field) => <li key={field.id} className="flex flex-wrap items-center gap-2">
          <span className="wrap-anywhere">{field.label ?? 'Unlabelled required field'}</span>
          <button type="button" disabled={!field.visible} className={secondaryButton} onClick={() => highlight(field.id)}>Highlight field</button>
        </li>)}
      </ul> : <ul className="space-y-2">
        {session.results.filter((result) => filter === 'all' || filter === 'filled' && result.status === 'FILLED' ||
          filter === 'files' && session.operations.some(({ id, semantic }) => id === result.id &&
            (semantic === 'RESUME_UPLOAD' || semantic === 'COVER_LETTER_UPLOAD')) ||
          filter === 'correct' && result.status === 'ALREADY_CORRECT' || filter === 'failed' && failedOperation(result) ||
          filter === 'specialized' && adapterHandlerIds.some((id) => id === result.handler) ||
          filter === 'review' && result.status === 'SKIPPED_REVIEW_REQUIRED' || filter === 'unsupported' && result.status === 'UNSUPPORTED' ||
          filter === 'skipped' && (result.status.startsWith('SKIPPED') || result.status === 'CANCELLED')).map((result) => {
          const entry = session.operations.find(({ id }) => id === result.id);
          const restoration = session.restorations.find(({ id }) => id === result.id);
          return <li key={result.id} className="rounded-md border border-slate-200 bg-white p-2">
            <details>
              <summary className="cursor-pointer wrap-anywhere font-medium">{entry?.label} · {statusText[result.status]}</summary>
              <p className="text-xs text-slate-600">{result.handler} · {result.durationMs.toFixed(0)} ms · {result.attempts} attempts</p>
              {restoration && <p>{statusText[restoration.status]}</p>}
              {failedOperation(result) && scan?.fields.some(({ id, visible }) => id === result.fieldId && visible) &&
                <button type="button" className={secondaryButton} onClick={() => highlight(result.fieldId)}>Highlight field</button>}
            </details>
          </li>;
        })}
      </ul>}
      {(filter === 'review' || filter === 'unsupported') && <ul className="space-y-2">
        {session.deferred.filter(({ reason }) => reason === filter).map(({ id, label }) =>
          <li key={id} className="flex flex-wrap items-center gap-2">
            <span className="wrap-anywhere">{label}</span>
            {scan?.fields.some((field) => field.id === id && field.visible) &&
              <button type="button" className={secondaryButton} onClick={() => highlight(id)}>Highlight field</button>}
          </li>)}
      </ul>}
    </>}
  </section>;
}
