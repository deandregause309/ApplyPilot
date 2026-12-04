import { useState } from 'react';
import { busySession, failedOperation, sanitizedExecutionReport } from '../../lib/execution/ExecutionCoordinator';
import { issueText, statusText, type ExecutionSession } from '../../models/execution';
import type { ScanResult } from '../../models/scanner';
import { inputClass, secondaryButton } from '../profiles/controls';

export function ExecutionReport({ session, scan, stop, undo, rescan, highlight, detailed }: {
  session: ExecutionSession; scan: ScanResult | null; stop: () => void; undo: () => void; rescan: () => void;
  highlight: (id: string) => void; detailed: boolean;
}) {
  const [filter, setFilter] = useState('all');
  const [message, setMessage] = useState('');
  const busy = busySession(session);
  const success = session.results.filter((entry) => entry.status === 'FILLED').length;
  const correct = session.results.filter((entry) => entry.status === 'ALREADY_CORRECT').length;
  const failed = session.results.filter(failedOperation).length;
  const remaining = scan?.fields.filter((field) => field.required && field.hasValue === false) ?? [];
  const canUndo = session.results.some((entry) => entry.undo && !session.restorations.some((item) => item.id === entry.id));
  const name = {
    VALIDATING: 'Checking autofill plan', RUNNING: 'Autofill in progress', CANCELLING: 'Stopping autofill',
    CANCELLED: 'Autofill stopped', COMPLETED: 'Autofill finished', COMPLETED_WITH_ERRORS: 'Autofill finished with issues', FAILED: 'Autofill interrupted',
    UNDOING: 'Restoring fields', UNDONE: 'Undo finished', PARTIALLY_UNDONE: 'Undo partially completed',
  }[session.status];
  return <section aria-labelledby="execution-report" className="mt-4 space-y-3 rounded-xl border border-sky-100 bg-slate-50 p-3 text-sm">
    <h2 id="execution-report" className="font-semibold" role="status">{name}</h2>
    <progress className="w-full accent-sky-800" aria-label="Autofill progress" value={session.results.length} max={session.operations.length} />
    <p>{session.results.length} of {session.operations.length} checked · {success} filled · {correct} already correct · {failed} failed · {session.results.length - success - correct - failed} skipped</p>
    {session.currentField && busy && <p className="wrap-anywhere text-slate-700">Current field: {session.currentField}</p>}
    {session.issue && <p role="alert" className="text-rose-800">{issueText[session.issue]}</p>}
    {busy && session.status !== 'UNDOING' && <button type="button" className={secondaryButton} disabled={session.status === 'CANCELLING'} onClick={stop}>Stop Autofill</button>}
    {!busy && <>
      <p>{session.newFields > 0 ? session.newFields + ' new fields detected. Review the new proposals below.' : 'Review the form before submitting it yourself.'}</p>
      {scan && <p>Required fields still empty in the latest scan: {remaining.length}</p>}
      <div className="flex flex-wrap gap-2">
        {canUndo && <button type="button" className={secondaryButton} onClick={undo}>Undo Autofill</button>}
        <button type="button" className={secondaryButton} onClick={rescan}>Rescan application</button>
        <button type="button" className={secondaryButton} onClick={async () => {
          try {
            await navigator.clipboard.writeText(JSON.stringify(sanitizedExecutionReport(session, detailed), null, 2));
            setMessage('Sanitized execution report copied.');
          } catch { setMessage('Could not copy the report.'); }
        }}>Copy execution report</button>
      </div>
      {canUndo && <p className="text-xs text-slate-600">Undo restores supported fields. Website requests, autosaves, and other effects may persist.</p>}
      {message && <p role="status">{message}</p>}
      <label className="block">Execution results
        <select className={inputClass} value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="all">All operations</option><option value="filled">Filled</option><option value="correct">Already correct</option>
          <option value="skipped">Skipped</option><option value="failed">Failed</option>
          <option value="review">Needs review ({session.deferred.filter((field) => field.reason === 'review').length})</option>
          <option value="unsupported">Unsupported ({session.deferred.filter((field) => field.reason === 'unsupported').length})</option>
          <option value="incomplete">Required and incomplete</option>
          {scan?.adapter?.id === 'greenhouse' && <option value="greenhouse">Greenhouse-specific handlers</option>}
        </select>
      </label>
      {filter === 'incomplete' ? <ul className="space-y-2">
        {remaining.map((field) => <li key={field.id} className="flex flex-wrap items-center gap-2">
          <span className="wrap-anywhere">{field.label ?? 'Unlabelled required field'}</span>
          <button type="button" disabled={!field.visible} className={secondaryButton} onClick={() => highlight(field.id)}>Highlight field</button>
        </li>)}
      </ul> : <ul className="space-y-2">
        {session.results.filter((result) => filter === 'all' || filter === 'filled' && result.status === 'FILLED' ||
          filter === 'correct' && result.status === 'ALREADY_CORRECT' || filter === 'failed' && failedOperation(result) ||
          filter === 'greenhouse' && result.handler?.startsWith('greenhouse-') ||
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
