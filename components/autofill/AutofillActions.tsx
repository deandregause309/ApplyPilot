import { busySession, failedOperation } from '../../lib/execution/ExecutionCoordinator';
import { issueText, type ExecutionSession } from '../../models/execution';
import { primaryButton, secondaryButton } from '../profiles/controls';
import { workflowLabels, type AutofillPhase } from '../../core/ai/AutofillWorkflow';

const sessionLabels = {
  VALIDATING: 'Checking autofill plan', RUNNING: 'Autofill in progress', CANCELLING: 'Stopping autofill',
  CANCELLED: 'Autofill stopped', COMPLETED: 'Autofill finished', COMPLETED_WITH_ERRORS: 'Autofill finished with issues',
  FAILED: 'Autofill interrupted', UNDOING: 'Restoring fields', UNDONE: 'Undo finished', PARTIALLY_UNDONE: 'Undo partially completed',
} as const;

export interface ScanActionButton { run: () => void; disabled: boolean; busy: boolean; scanned: boolean }

export function AutofillActions({ session, count = 0, remaining = 0, aiPending = false, generationBusy = false, priorUndo = false, undoBusy = false, phase = 'IDLE',
  blocked, fill, stop, undo, retry, recovery, scan, disabledReason, generationProgress, fillingTextarea,
  questionsProcessed = 0, questionCount = 0 }: {
  session: ExecutionSession | null; count?: number; remaining?: number; blocked: boolean;
  aiPending?: boolean;
  generationBusy?: boolean;
  priorUndo?: boolean;
  undoBusy?: boolean;
  phase?: AutofillPhase;
  fill?: () => void; stop?: () => void; undo?: () => void; retry?: () => void;
  recovery?: { label: string; run: () => void };
  scan?: ScanActionButton;
  disabledReason?: string;
  generationProgress?: string;
  fillingTextarea?: boolean;
  questionsProcessed?: number;
  questionCount?: number;
}) {
  const running = busySession(session);
  const restoredIds = new Set(session?.restorations.map(({ id }) => id));
  const canUndo = priorUndo || session?.results.some((entry) => entry.undo && !restoredIds.has(entry.id));
  const filled = session?.results.filter(({ status, id }) => status === 'FILLED' && !restoredIds.has(id)).length ?? 0;
  const failed = session?.results.filter(failedOperation).length ?? 0;
  const files = session?.results.filter(({ status, id }) => ['FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED'].includes(status) && !restoredIds.has(id)).length ?? 0;
  const undone = session?.status === 'UNDONE' || session?.status === 'PARTIALLY_UNDONE';
  const stopping = session?.status === 'CANCELLING' || session?.status === 'UNDOING' || session?.status === 'CANCELLED';
  const actionable = !blocked && (count > 0 || aiPending);
  return <footer aria-label="Autofill actions" className="sticky bottom-0 z-10 -mx-3 mt-3 border-t border-slate-200 bg-white px-3 py-2.5 shadow-[0_-6px_20px_-12px_#64748b] min-[480px]:-mx-4 min-[480px]:px-4">
    {(session || phase !== 'IDLE' || scan?.scanned || disabledReason) && <div className="mb-2 space-y-1 text-xs text-slate-700">
      <p id="execution-report" role="status" data-autofill-phase={phase} data-execution-status={session?.status}
        className="font-semibold text-slate-900">
        {(!stopping && (generationProgress ? `${fillingTextarea ? 'Filling textarea' : 'Generating answer'} ${generationProgress}…` : workflowLabels[phase])) ||
          (session ? sessionLabels[session.status] : actionable ? 'Ready to autofill' : 'No fields ready to autofill')}
      </p>
      {session && <>
        {undone && phase !== 'IDLE' && <p>{sessionLabels[session.status]}</p>}
        {running ? <progress className="block h-1.5 w-full accent-sky-800" aria-label="Autofill progress"
          value={session.results.length} max={session.operations.length} /> :
          !generationBusy && <p>{filled} filled · {remaining} required remaining{files > 0 && ` · ${files} files selected`}{failed > 0 && ` · ${failed} failed`}</p>}
        {!running && Boolean(session.results.some(({ status }) => ['FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED'].includes(status))) &&
          <p>Undo clears selections added by ApplyPilot. If a file already uploaded, remove it on the website.</p>}
        {session.issue && <p role="alert" className="text-rose-800">{issueText[session.issue]}</p>}
      </>}
      {generationBusy && !running && <progress className="block h-1.5 w-full accent-sky-800" aria-label="Local AI generation progress"
        value={questionCount ? questionsProcessed : undefined} max={questionCount || undefined} />}
      {disabledReason && !running && !generationBusy && !recovery && <p>{disabledReason}</p>}
    </div>}
    <div className="flex flex-wrap gap-2">
      {scan && <button type="button" className={secondaryButton} disabled={scan.disabled || running} onClick={scan.run}>
        {scan.busy ? 'Scanning…' : 'Scan Page'}
      </button>}
      {(running || generationBusy) && session?.status !== 'UNDOING' ? <button type="button" className={secondaryButton}
        disabled={session?.status === 'CANCELLING'} onClick={stop}>Stop Autofill</button> :
        recovery ? <button type="button" className={`${primaryButton} flex-1`}
          disabled={blocked} onClick={recovery.run}>{recovery.label}</button> :
        <button type="button" aria-label="Autofill application" className={`${primaryButton} flex-1`}
          disabled={!actionable} onClick={fill}>Autofill Application</button>}
      <button type="button" className={secondaryButton} disabled={running || undoBusy || generationBusy || !canUndo}
        onClick={undo}>Undo Autofill</button>
      {!running && !generationBusy && !recovery && retry && <button type="button" className={secondaryButton} disabled={blocked} onClick={retry}>Retry failed fields</button>}
    </div>
  </footer>;
}
