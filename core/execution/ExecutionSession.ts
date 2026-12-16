import { executionReply, sameAttachment, type ExecutionCommand } from '../../lib/messaging/execution';
import type { ExecutionScope, ExecutionSettings, ExecutionStage, FillOperation, OperationApproval, OperationResult, OperationStatus } from '../../models/execution';
import { defaultDropdownPreferences } from '../../models/execution';
import { classifyField } from '../classification/FieldClassifier';
import { defaultAnalysisSettings } from '../../models/classification';
import { observableDropdown } from './ObservableDropdown';
import { dependentNativeSelect } from './DependentSelect';
import { ControlError, createElementResolver, manualOnly, type LiveField, type ScanSnapshot } from './ElementResolver';
import { nativeHandlers, sameState, verifyHandler, type Handler, type HandlerFactory } from './NativeControls';
import { wait } from './Waiting';
import { adapterFor } from '../ats/AdapterRegistry';
import { readControlState } from '../scanner/ControlState';
import { attachmentTarget, fileHandler } from './FileAttachment';
import { uploadStatus } from '../scanner/UploadStatus';
import { committedLabels, isPlaceholderOption, placeholderLabel } from '../scanner/Dropdown';
import { optionLabel } from '../scanner/OptionIdentity';
import type { SemanticField } from '../classification/SemanticFieldRegistry';

const idleMs = 30_000;
const undoMs = 15 * 60_000;
const backgroundUndoMs = 24 * 60 * 60_000;
// Chrome can schedule each verification sample up to a second later in an inactive tab.
const backgroundVerificationMs = 2400;
const backgroundOperationMs = 3500;
export const planLifetimeMs = 30 * 60_000;
type Snapshot = ReturnType<Handler['read']>;
interface RestorePoint { operation: FillOperation; before: Snapshot; after: Snapshot; resolve: Active['resolve'] }
interface Active {
  owner: string;
  scope: ExecutionScope;
  controller: AbortController;
  resolve: ReturnType<typeof createElementResolver>;
  dependencies: Map<string, string[]>;
  approved: Map<string, OperationApproval>;
  attempted: Set<string>;
  receipts?: Map<string, Promise<OperationResult>>;
  settings: ExecutionSettings;
  undo: Map<string, RestorePoint>;
  busy: boolean;
  finished: boolean;
  finishPending: boolean;
  backgroundText?: true;
  backgroundProfile?: true;
}

const downstream: Partial<Record<SemanticField, SemanticField[]>> = {
  COUNTRY: ['STATE', 'CITY', 'CURRENT_LOCATION'], STATE: ['CITY', 'CURRENT_LOCATION'], EDUCATION_DEGREE: ['FIELD_OF_STUDY'],
};

function relatedDropdowns(scan: ScanSnapshot) {
  const candidates = scan.result.fields.filter((field) => field.dropdown && field.formId && field.visible)
    .map((field) => ({ field, semantic: classifyField(field, { origin: null, platform: 'generic', mappings: [], settings: defaultAnalysisSettings }).semantic }));
  return new Map(candidates.filter(({ semantic }) => downstream[semantic]).map(({ field, semantic }) => [field.id,
    candidates.filter((item) => field.frameId === item.field.frameId && field.formId === item.field.formId &&
      downstream[semantic]?.includes(item.semantic) &&
      (semantic === 'EDUCATION_DEGREE' ? field.sectionId !== null && field.sectionId === item.field.sectionId :
        item.field.disabled || item.semantic === 'STATE'))
      .map((item) => item.field.id)]));
}

function populatedDropdown({ element }: LiveField) {
  if (element.localName === 'select') return Array.from((element as HTMLSelectElement).selectedOptions)
    .some((node) => !isPlaceholderOption(node, optionLabel(node)));
  if (committedLabels(element).length || element.querySelector('[role="option"][aria-selected="true"]')) return true;
  if (element.localName === 'input') {
    const value = (element as HTMLInputElement).value.trim();
    return Boolean(value && !placeholderLabel(value));
  }
  return false;
}

export function createExecutionSession(document: Document, sources: {
  current: () => { pageId: string; scan: ScanSnapshot | null };
  rescan: () => ScanSnapshot;
  finish: (rescan: boolean) => void;
}, adapters: readonly HandlerFactory[] = []) {
  const handlers = [fileHandler, ...adapters, dependentNativeSelect, ...nativeHandlers, observableDropdown];
  let active: Active | null = null;
  let previous: { session: Active; expiresAt: number }[] = [];
  let expires: ReturnType<typeof setTimeout> | undefined;
  function dispose() {
    clearTimeout(expires);
    active?.controller.abort();
    active = null;
    previous = [];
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
  function hasDependentSelection(session: Active, fieldId: string) {
    return (session.dependencies.get(fieldId) ?? []).some((id) => {
      try { return populatedDropdown(session.resolve.resolve(id)); }
      catch (error) {
        return error instanceof ControlError && error.status === 'TARGET_NOT_FOUND' ? Boolean(session.resolve.original(id)?.field.hasValue) : true;
      }
    });
  }
  function finish(session: Active) {
    if (active !== session) return;
    if (!session.finished) {
      session.finished = true;
      session.controller = new AbortController();
      sources.finish(session.settings.rescan);
    }
    arm(session.backgroundText || session.backgroundProfile ? backgroundUndoMs : undoMs);
  }
  function handler(session: Active, operation: FillOperation, deadline: number, selected: (id: OperationResult['handler']) => void,
    resolved?: () => void) {
    const backgroundText = session.backgroundText && !operation.overwrite &&
      ['SET_TEXTAREA', 'SET_CONTENTEDITABLE'].includes(operation.kind);
    if (!scoped(session.scope) || document.visibilityState === 'hidden' && !backgroundText && !session.backgroundProfile) throw new ControlError('STALE_PLAN');
    const original = session.resolve.original(operation.fieldId);
    if (!original) throw new ControlError('TARGET_NOT_FOUND');
    const current = session.resolve.resolve(operation.fieldId);
    resolved?.();
    if (operation.kind !== 'ATTACH_FILE' && manualOnly(current.field)) throw new ControlError(['file', 'unsupported'].includes(current.field.type) ? 'UNSUPPORTED' : 'SKIPPED_REVIEW_REQUIRED');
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
      const success = ['FILLED', 'PARTIALLY_SELECTED', 'FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED', 'ALREADY_CORRECT', 'RESTORED'].includes(status);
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
  async function step(session: Active, operation: FillOperation, expiresAt: number, mark: (stage: ExecutionStage) => void) {
    mark('HANDLER_STARTED');
    const signal = session.controller.signal;
    const result = measure(session, operation);
    const original = session.resolve.original(operation.fieldId);
    if (!original || original.field.frameId !== operation.frameId) return result('STALE_PLAN');
    if (operation.kind !== 'ATTACH_FILE' && manualOnly(original.field)) return result(['file', 'unsupported'].includes(original.field.type) ? 'UNSUPPORTED' : 'SKIPPED_REVIEW_REQUIRED');
    const originalClassification = classifyField(original.field, { origin: session.scope.origin, platform: 'generic',
      mappings: [], settings: defaultAnalysisSettings });
    if (original.field.dropdown && originalClassification.category === 'Employment eligibility') return result('SKIPPED_REVIEW_REQUIRED');
    if (originalClassification.sensitive && !operation.reviewed) return result('SKIPPED_REVIEW_REQUIRED');
    const operationTimeout = session.backgroundText || session.backgroundProfile ? Math.max(backgroundOperationMs, session.settings.operationTimeout) :
      session.settings.operationTimeout;
    const deadline = performance.now() + Math.min(operationTimeout, expiresAt - Date.now());
    let handlerId: OperationResult['handler'] = null;
    const resolve = (track = false) => handler(session, operation, deadline, (id) => { handlerId = id; },
      track ? () => mark('FIELD_RESOLVED') : undefined);
    let attempts = 0;
    let verificationMs = 0;
    let before: Snapshot | undefined;
    let wrote = false;
    let status: OperationStatus = 'FAILED';
    let selectedLabels: string[] | undefined;
    const retryable = ['TARGET_NOT_FOUND', 'TARGET_NOT_INTERACTABLE', 'VERIFICATION_FAILED'];
    while (attempts <= session.settings.retries) {
      attempts++;
      try {
        signal.throwIfAborted();
        if (performance.now() >= deadline) { status = 'TIMEOUT'; break; }
        const current = resolve(true);
        const observed = current.read();
        const dropdown = original.field.dropdown;
        const preferences = session.settings.dropdowns ?? defaultDropdownPreferences;
        if (dropdown && (!preferences.enabled || dropdown.searchable && !preferences.searchable ||
          dropdown.autocomplete && !preferences.autocomplete || dropdown.multiple && !preferences.multiple)) {
          status = 'UNSUPPORTED';
          break;
        }
        if (dropdown && operation.overwrite && preferences.protectExisting) { status = 'SKIPPED_EXISTING_VALUE'; break; }
        if (attempts === 1 && (operation.overwrite || dropdown && current.additive && original.field.hasValue) &&
          (original.valueState === null || readControlState(session.resolve.resolve(operation.fieldId)) !== original.valueState)) {
          status = 'TARGET_VALUE_CHANGED';
          break;
        }
        if (current.matches(observed)) {
          status = current.valid() ? (current.partial?.() ? 'PARTIALLY_SELECTED' : wrote ? 'FILLED' : 'ALREADY_CORRECT') : 'VALIDATION_FAILED';
          if (status !== 'VALIDATION_FAILED') selectedLabels = current.labels?.();
          if (status !== 'VALIDATION_FAILED') mark('VALUE_VERIFIED');
          break;
        }
        if (before !== undefined && !sameState(before, observed)) break;
        if (current.populated(observed) && (!original.field.hasValue || !operation.overwrite && !current.additive) ||
          hasDependentSelection(session, operation.fieldId)) {
          status = 'SKIPPED_EXISTING_VALUE';
          break;
        }
        before = observed;
        signal.throwIfAborted();
        if (Date.now() >= expiresAt || performance.now() >= deadline) { status = 'TIMEOUT'; break; }
        wrote = true;
        mark('DOM_WRITE_STARTED');
        await current.apply(signal);
        mark('DOM_WRITE_COMPLETED');
        const verifyStart = performance.now();
        const backgroundVerification = session.backgroundText || session.backgroundProfile && document.visibilityState === 'hidden';
        const verificationTimeout = backgroundVerification ? backgroundVerificationMs : session.settings.verificationTimeout;
        const verified = await verifyHandler(() => resolve(), Math.min(deadline, verifyStart + verificationTimeout), signal);
        verificationMs += performance.now() - verifyStart;
        status = verified === 'verified' ? operation.kind === 'ATTACH_FILE' ? 'FILE_SELECTED' : 'FILLED' :
          verified === 'invalid' ? 'VALIDATION_FAILED' : 'VERIFICATION_FAILED';
        if (status === 'FILLED' && original.field.dropdown) {
          const final = resolve();
          selectedLabels = final.labels?.();
          if (final.partial?.()) status = 'PARTIALLY_SELECTED';
        }
        if (status === 'FILE_SELECTED' && operation.value.type === 'document' && operation.value.payload) {
          const live = session.resolve.resolve(operation.fieldId);
          const upload = live.fileInput && uploadStatus(live.fileInput, live.target, operation.value.payload.filename);
          if (upload === 'confirmed') status = 'UPLOAD_CONFIRMED';
          if (upload === 'pending') status = 'UPLOAD_PENDING';
        }
        if (verified === 'verified') mark('VALUE_VERIFIED');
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
        if (current.restore && current.canRestore?.(before) !== false && !sameState(before, after) && current.matches(after)) {
          const value = operation.value;
          const forUndo = value.type === 'document' && value.payload ?
            { ...operation, value: { ...value, payload: { ...value.payload, base64: '' } } } : operation;
          session.undo.set(operation.id, { operation: forUndo, before, after, resolve: session.resolve });
        }
      } catch { /* An unverified or replaced field is unavailable for undo. */ }
    }
    const labels = selectedLabels?.filter((label) => label.trim()).slice(0, 24).map((label) => label.slice(0, 180));
    let valueRevision: string | undefined;
    if (session.backgroundText && (status === 'FILLED' || status === 'ALREADY_CORRECT') && operation.value.type === 'text') {
      try {
        const live = sources.rescan().liveFields.get(operation.fieldId);
        if (live?.valueState === operation.value.text && !live.field.invalid && !live.field.adapter?.invalid) {
          valueRevision = live.field.valueRevision;
        }
      } catch { /* A fresh scan can fail while the website is changing. */ }
      if (!valueRevision) status = 'VERIFICATION_FAILED';
    }
    return { ...result(status, attempts, verificationMs, handlerId), valueRevision, ...(labels?.length ? { selectedLabels: labels } : {}) };
  }
  async function undo(session: Active, operationId: string, expiresAt: number, mark: (stage: ExecutionStage) => void) {
    mark('HANDLER_STARTED');
    const point = session.undo.get(operationId);
    if (!point) return null;
    const { operation, before, after } = point;
    const result = measure(session, operation);
    const originalSession = { ...session, resolve: point.resolve };
    const isDropdown = Boolean(point.resolve.original(operation.fieldId)?.field.dropdown);
    const backgroundVerification = session.backgroundText || session.backgroundProfile && document.visibilityState === 'hidden';
    const verificationTimeout = backgroundVerification ? backgroundVerificationMs : session.settings.verificationTimeout;
    const deadline = performance.now() + Math.min(isDropdown ? session.settings.operationTimeout : verificationTimeout, expiresAt - Date.now());
    const signal = session.controller.signal;
    let handlerId: OperationResult['handler'] = null;
    const resolve = () => handler(originalSession, operation, deadline, (id) => { handlerId = id; });
    try {
      const current = resolve();
      mark('FIELD_RESOLVED');
      if (!sameState(current.read(), after) || !current.restore || hasDependentSelection(session, operation.fieldId)) return result('UNDO_CONFLICT');
      signal.throwIfAborted();
      if (Date.now() >= expiresAt || performance.now() >= deadline) return result('TIMEOUT');
      mark('DOM_WRITE_STARTED');
      await current.restore(before, signal);
      mark('DOM_WRITE_COMPLETED');
      const started = performance.now();
      const verified = await verifyHandler(resolve, deadline, signal, (state) => sameState(before, state));
      if (!verified) return result('VERIFICATION_FAILED', 1, performance.now() - started);
      mark('VALUE_VERIFIED');
      session.undo.delete(operationId);
      return result('RESTORED', 1, performance.now() - started, handlerId);
    } catch (error) { return result(statusOf(error, signal), 1); }
  }
  return {
    get running() { return Boolean(active && !active.finished); },
    dispose,
    async handle(command: ExecutionCommand, mark: (stage: ExecutionStage) => void = () => {}) {
      const reply = (issue?: Parameters<typeof executionReply>[1], result?: OperationResult | null) =>
        executionReply(command.requestId, issue, result);
      if (Date.now() >= command.expiresAt) return reply('REQUEST_EXPIRED');
      if (!scoped(command.scope)) return reply('DOCUMENT_CHANGED');
      if (command.action === 'begin') {
        const scan = sources.current().scan;
        if (active?.busy || (active && !active.finished)) return reply('BUSY');
        if (!scan || scan.result.id !== command.scope.scanId ||
          Date.now() - Date.parse(scan.result.scannedAt) > planLifetimeMs) return reply('STALE_SCAN');
        if (command.approved.some(({ frameId }) =>
          !scan.result.frames.some((frame) => frame.id === frameId && frame.access === 'accessible'))) return reply('FRAME_UNAVAILABLE');
        if (command.approved.some(({ fieldId, frameId }) =>
          scan.liveFields.get(fieldId)?.field.frameId !== frameId)) return reply('FIELD_UNAVAILABLE');
        const now = Date.now();
        const continuing = (command.backgroundText && active?.backgroundText || command.backgroundProfile && active?.backgroundProfile) &&
          active && active.owner === command.owner &&
          active.scope.sessionId === command.scope.sessionId && scoped(active.scope);
        const undo = continuing && active ? active.undo : new Map<string, RestorePoint>();
        const history = previous.filter(({ session, expiresAt }) => expiresAt > now && scoped(session.scope));
        const reviewedTextarea = command.approved.some(({ kind, reviewed }) =>
          reviewed && (kind === 'SET_TEXTAREA' || kind === 'SET_CONTENTEDITABLE'));
        const previousTextarea = active && [...active.approved.values()].some(({ kind, reviewed }) =>
          reviewed && (kind === 'SET_TEXTAREA' || kind === 'SET_CONTENTEDITABLE'));
        if (!continuing && (command.backgroundText || command.backgroundProfile || active?.backgroundText || active?.backgroundProfile || reviewedTextarea || previousTextarea) &&
          active?.finished && active.undo.size && scoped(active.scope)) {
          history.unshift({ session: { ...active, controller: new AbortController() },
            expiresAt: now + (active.backgroundText || active.backgroundProfile ? backgroundUndoMs : undoMs) });
        }
        dispose();
        previous = history.slice(0, 12);
        active = { owner: command.owner, scope: command.scope, controller: new AbortController(),
          resolve: createElementResolver(document, scan, sources.rescan), approved: new Map(command.approved.map((ref) => [ref.id, ref])),
          dependencies: relatedDropdowns(scan),
          attempted: new Set(), settings: command.settings, undo, finished: false, busy: false, finishPending: false,
          backgroundText: command.backgroundText, backgroundProfile: command.backgroundProfile,
          receipts: command.backgroundText ? new Map() : undefined };
        arm(idleMs);
        return reply();
      }
      if (command.action === 'undo' && (active?.busy || active && !active.finished)) return reply('BUSY');
      const retained = command.action === 'undo' ? previous.find(({ session, expiresAt }) =>
        expiresAt > Date.now() && session.scope.sessionId === command.scope.sessionId)?.session : undefined;
      const session = retained ?? active;
      if (!session || session.owner !== command.owner ||
        Object.keys(session.scope).some((key) => session.scope[key as keyof ExecutionScope] !== command.scope[key as keyof ExecutionScope])) {
        return reply('STALE_PLAN');
      }
      if (command.action === 'recover') {
        const result = await session.receipts?.get(command.operationId);
        return reply(null, result?.valueRevision ? result : null);
      }
      if (command.action === 'stop') {
        if (!session.finished) session.controller.abort();
        return reply();
      }
      if (command.action === 'finish') {
        if (session.busy && session.finished) return reply('BUSY');
        if (session.busy) {
          session.finishPending = true;
          session.controller.abort();
        } else finish(session);
        return reply();
      }
      if (session.busy) return reply('BUSY');
      if (command.action === 'undo' && session.finished) {
        session.busy = true;
        try { return reply(null, await undo(session, command.operationId, command.expiresAt, mark)); }
        finally {
          session.busy = false;
          if (active === session) arm(session.backgroundText || session.backgroundProfile ? backgroundUndoMs : undoMs);
        }
      }
      if (command.action !== 'step' && command.action !== 'check-file' || session.finished) return reply('NOT_APPROVED');
      const allowed = session.approved.get(command.operation.id);
      if (!allowed || allowed.fieldId !== command.operation.fieldId || allowed.frameId !== command.operation.frameId ||
        allowed.kind !== command.operation.kind || allowed.reviewed !== command.operation.reviewed || allowed.overwrite !== command.operation.overwrite ||
        !sameAttachment(allowed.attachment, command.operation.attachment) || session.attempted.has(allowed.id)) return reply('NOT_APPROVED');
      if (command.action === 'check-file') {
        const operation = command.operation;
        const result = measure(session, operation);
        try {
          const original = session.resolve.original(operation.fieldId);
          if (!original || document.visibilityState === 'hidden' || session.controller.signal.aborted) return reply(null, result('STALE_PLAN'));
          const live = session.resolve.resolve(operation.fieldId);
          const input = attachmentTarget(live, original, operation);
          if (input.ownerDocument.location?.origin !== session.scope.origin) return reply(null, result('UNSUPPORTED'));
          if (input.files?.length && (!operation.overwrite || input.multiple)) return reply(null, result('SKIPPED_EXISTING_VALUE'));
          if (uploadStatus(input, live.target) && !input.files?.length) return reply(null, result('SKIPPED_EXISTING_VALUE'));
          if (operation.overwrite && (original.valueState === null || !input.files?.length ||
            readControlState(live) !== original.valueState)) return reply(null, result('TARGET_VALUE_CHANGED'));
          return reply();
        } catch (error) { return reply(null, result(statusOf(error, session.controller.signal))); }
      }
      session.attempted.add(allowed.id);
      session.busy = true;
      arm(idleMs);
      try {
        const result = step(session, command.operation, command.expiresAt, mark);
        session.receipts?.set(allowed.id, result);
        return reply(null, await result);
      }
      finally {
        session.busy = false;
        if (session.finishPending || session.backgroundText && session.attempted.size === session.approved.size) finish(session);
      }
    },
  };
}
