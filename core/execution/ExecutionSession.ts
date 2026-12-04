import { executionReply, type ExecutionCommand } from '../../lib/messaging/execution';
import type { ExecutionScope, ExecutionSettings, FillOperation, OperationApproval, OperationResult, OperationStatus } from '../../models/execution';
import { classifyField } from '../classification/FieldClassifier';
import { defaultAnalysisSettings } from '../../models/classification';
import { customCombobox } from './CustomCombobox';
import { ControlError, createElementResolver, manualOnly, type ScanSnapshot } from './ElementResolver';
import { nativeHandlers, sameState, verifyHandler, type Handler, type HandlerFactory } from './NativeControls';
import { wait } from './Waiting';
import { adapterFor } from '../ats/AdapterRegistry';

const idleMs = 30_000;
const undoMs = 15 * 60_000;
export const planLifetimeMs = 30 * 60_000;
type Snapshot = ReturnType<Handler['read']>;
interface RestorePoint { operation: FillOperation; before: Snapshot; after: Snapshot }
interface Active {
  owner: string;
  scope: ExecutionScope;
  controller: AbortController;
  resolve: ReturnType<typeof createElementResolver>;
  approved: Map<string, OperationApproval>;
  attempted: Set<string>;
  settings: ExecutionSettings;
  undo: Map<string, RestorePoint>;
  busy: boolean;
  finished: boolean;
}

export function createExecutionSession(document: Document, sources: {
  current: () => { pageId: string; scan: ScanSnapshot | null };
  rescan: () => ScanSnapshot;
  finish: (rescan: boolean) => void;
}, adapters: readonly HandlerFactory[] = []) {
  const handlers = [...adapters, ...nativeHandlers, customCombobox];
  let active: Active | null = null;
  let expires: ReturnType<typeof setTimeout> | undefined;
  function dispose() {
    clearTimeout(expires);
    active?.controller.abort();
    active = null;
  }
  function arm(duration: number) {
    clearTimeout(expires);
    expires = setTimeout(() => {
      const interrupted = Boolean(active && !active.finished);
      dispose();
      if (interrupted) sources.finish(false);
    }, duration);
  }
  const origin = () => document.location?.origin;
  const scoped = (scope: ExecutionScope) => sources.current().pageId === scope.pageId && origin() === scope.origin;
  function handler(session: Active, operation: FillOperation, deadline: number, selected: (id: OperationResult['handler']) => void) {
    if (!scoped(session.scope) || document.visibilityState === 'hidden') throw new ControlError('STALE_PLAN');
    const original = session.resolve.original(operation.fieldId);
    if (!original) throw new ControlError('TARGET_NOT_FOUND');
    const current = session.resolve.resolve(operation.fieldId);
    if (manualOnly(current.field)) throw new ControlError(['file', 'unsupported'].includes(current.field.type) ? 'UNSUPPORTED' : 'SKIPPED_REVIEW_REQUIRED');
    for (const { id, create } of adapterFor(original.field.adapter?.id).handlers ?? []) {
      const result = create(current, original, operation, deadline);
      if (result) {
        selected(id);
        return result;
      }
    }
    for (const factory of handlers) {
      const result = factory(current, original, operation, deadline);
      if (result) {
        selected(operation.kind);
        return result;
      }
    }
    throw new ControlError('UNSUPPORTED');
  }
  const statusOf = (error: unknown, signal: AbortSignal): OperationStatus =>
    signal.aborted ? 'CANCELLED' : error instanceof ControlError ? error.status : 'FAILED';
  function measure(session: Active, operation: FillOperation) {
    const start = performance.now();
    const startedAt = Date.now();
    return (status: OperationStatus, attempts = 0, verificationMs = 0, handler: OperationResult['handler'] = null): OperationResult => {
      const success = ['FILLED', 'ALREADY_CORRECT', 'RESTORED'].includes(status);
      return {
        sessionId: session.scope.sessionId, id: operation.id, fieldId: operation.fieldId, frameId: operation.frameId,
        status, handler, startedAt, completedAt: Date.now(), durationMs: performance.now() - start,
        verificationMs, attempts, undo: session.undo.has(operation.id),
        verification: success || status === 'VALIDATION_FAILED' && verificationMs > 0 ? 'verified' :
          status === 'VERIFICATION_FAILED' ? 'rejected' : 'unavailable',
        validation: status === 'VALIDATION_FAILED' ? 'invalid' : success && status !== 'RESTORED' ? 'valid' : 'unavailable',
        error: success ? null : status,
      };
    };
  }
  async function step(session: Active, operation: FillOperation) {
    const signal = session.controller.signal;
    const result = measure(session, operation);
    const original = session.resolve.original(operation.fieldId);
    if (!original || original.field.frameId !== operation.frameId) return result('STALE_PLAN');
    if (manualOnly(original.field)) return result(['file', 'unsupported'].includes(original.field.type) ? 'UNSUPPORTED' : 'SKIPPED_REVIEW_REQUIRED');
    const originalClassification = classifyField(original.field, { origin: session.scope.origin, platform: 'generic',
      mappings: [], settings: defaultAnalysisSettings });
    if (originalClassification.sensitive && !operation.reviewed) return result('SKIPPED_REVIEW_REQUIRED');
    const deadline = performance.now() + session.settings.operationTimeout;
    let handlerId: OperationResult['handler'] = null;
    const resolve = () => handler(session, operation, deadline, (id) => { handlerId = id; });
    let attempts = 0;
    let verificationMs = 0;
    let before: Snapshot | undefined;
    let wrote = false;
    let status: OperationStatus = 'FAILED';
    const retryable = ['TARGET_NOT_FOUND', 'TARGET_NOT_INTERACTABLE', 'VERIFICATION_FAILED'];
    while (attempts <= session.settings.retries) {
      attempts++;
      try {
        signal.throwIfAborted();
        if (performance.now() >= deadline) { status = 'TIMEOUT'; break; }
        const current = resolve();
        const observed = current.read();
        if (current.matches(observed)) {
          status = current.valid() ? (wrote ? 'FILLED' : 'ALREADY_CORRECT') : 'VALIDATION_FAILED';
          break;
        }
        if (before !== undefined && !sameState(before, observed)) break;
        if (current.populated(observed) && (!operation.overwrite || !original.field.hasValue)) {
          status = 'SKIPPED_EXISTING_VALUE';
          break;
        }
        before = observed;
        signal.throwIfAborted();
        wrote = true;
        await current.apply(signal);
        const verifyStart = performance.now();
        const verified = await verifyHandler(resolve, Math.min(deadline, verifyStart + session.settings.verificationTimeout), signal);
        verificationMs += performance.now() - verifyStart;
        status = verified === 'verified' ? 'FILLED' : verified === 'invalid' ? 'VALIDATION_FAILED' : 'VERIFICATION_FAILED';
      } catch (error) {
        status = statusOf(error, signal);
      }
      if (!retryable.includes(status) || operation.kind === 'SELECT_CUSTOM_OPTION' ||
        (wrote && !operation.kind.startsWith('SET_TEXT') && !['SET_NUMBER', 'SET_DATE', 'SET_CONTENTEDITABLE'].includes(operation.kind)) ||
        attempts > session.settings.retries || performance.now() + 35 >= deadline) break;
      try { await wait(35, signal); } catch { status = 'CANCELLED'; break; }
    }
    if (before !== undefined && wrote && active === session) {
      try {
        const current = resolve();
        const after = current.read();
        if (current.restore && !sameState(before, after) && current.matches(after)) {
          session.undo.set(operation.id, { operation, before, after });
        }
      } catch { /* An unverified or replaced field is unavailable for undo. */ }
    }
    return result(status, attempts, verificationMs, handlerId);
  }
  async function undo(session: Active, operationId: string) {
    const point = session.undo.get(operationId);
    if (!point) return null;
    const { operation, before, after } = point;
    const result = measure(session, operation);
    const deadline = performance.now() + session.settings.verificationTimeout;
    const signal = session.controller.signal;
    let handlerId: OperationResult['handler'] = null;
    const resolve = () => handler(session, operation, deadline, (id) => { handlerId = id; });
    try {
      const current = resolve();
      if (!sameState(current.read(), after) || !current.restore) return result('UNDO_CONFLICT');
      signal.throwIfAborted();
      await current.restore(before, signal);
      const started = performance.now();
      const verified = await verifyHandler(resolve, deadline, signal, (state) => sameState(before, state));
      if (!verified) return result('VERIFICATION_FAILED', 1, performance.now() - started);
      session.undo.delete(operationId);
      return result('RESTORED', 1, performance.now() - started, handlerId);
    } catch (error) { return result(statusOf(error, signal), 1); }
  }
  return {
    get running() { return Boolean(active && !active.finished); },
    dispose,
    async handle(command: ExecutionCommand) {
      const reply = (issue?: Parameters<typeof executionReply>[1], result?: OperationResult | null) =>
        executionReply(command.requestId, issue, result);
      if (!scoped(command.scope)) return reply('STALE_PLAN');
      if (command.action === 'begin') {
        const scan = sources.current().scan;
        if (active?.busy || (active && !active.finished)) return reply('BUSY');
        if (!scan || scan.result.id !== command.scope.scanId ||
          Date.now() - Date.parse(scan.result.scannedAt) > planLifetimeMs) return reply('STALE_PLAN');
        if (command.approved.some(({ fieldId, frameId }) => scan.liveFields.get(fieldId)?.field.frameId !== frameId ||
          !scan.result.frames.some((frame) => frame.id === frameId && frame.access === 'accessible'))) return reply('INVALID_REQUEST');
        dispose();
        active = { owner: command.owner, scope: command.scope, controller: new AbortController(),
          resolve: createElementResolver(document, scan, sources.rescan), approved: new Map(command.approved.map((ref) => [ref.id, ref])),
          attempted: new Set(), settings: command.settings, undo: new Map(), finished: false, busy: false };
        arm(idleMs);
        return reply();
      }
      const session = active;
      if (!session || session.owner !== command.owner ||
        Object.keys(session.scope).some((key) => session.scope[key as keyof ExecutionScope] !== command.scope[key as keyof ExecutionScope])) {
        return reply('STALE_PLAN');
      }
      if (command.action === 'stop') {
        if (!session.finished) session.controller.abort();
        return reply();
      }
      if (session.busy) return reply('BUSY');
      if (command.action === 'finish') {
        if (!session.finished) {
          session.finished = true;
          session.controller = new AbortController();
          sources.finish(session.settings.rescan);
        }
        arm(undoMs);
        return reply();
      }
      if (command.action === 'undo' && session.finished) {
        session.busy = true;
        try { return reply(null, await undo(session, command.operationId)); }
        finally { session.busy = false; arm(undoMs); }
      }
      if (command.action !== 'step' || session.finished) return reply('INVALID_REQUEST');
      const allowed = session.approved.get(command.operation.id);
      if (!allowed || allowed.fieldId !== command.operation.fieldId || allowed.frameId !== command.operation.frameId ||
        allowed.kind !== command.operation.kind || allowed.reviewed !== command.operation.reviewed || allowed.overwrite !== command.operation.overwrite ||
        session.attempted.has(allowed.id)) return reply('INVALID_REQUEST');
      session.attempted.add(allowed.id);
      session.busy = true;
      arm(idleMs);
      try { return reply(null, await step(session, command.operation)); }
      finally { session.busy = false; }
    },
  };
}
