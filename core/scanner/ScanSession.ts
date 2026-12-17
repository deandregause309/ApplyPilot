import { browserId } from '../../lib/browser-id';
import type { ScanCommand, ScanCommandReply, ScanIssue } from '../../lib/messaging/scanner';
import { executionProtocolVersion, executionReply, type ExecutionCommand } from '../../lib/messaging/execution';
import type { ExecutionStage, OperationRef } from '../../models/execution';
import { createExecutionSession } from '../execution/ExecutionSession';
import type { ScanSnapshot } from '../execution/ElementResolver';
import { createFieldHighlighter } from '../highlighting/FieldHighlighter';
import type { ScanResult } from '../../models/scanner';
import { createMutationMonitor } from '../monitoring/MutationMonitor';
import { createFormScanner } from './FormScanner';
import { defaultAdapterPreferences } from '../../models/ats';
import { equivalentExecutionFields, equivalentScan } from './ScanRevision';
import { traceScan } from '../../lib/messaging/ScanTrace';
import { applicationDocumentUrl } from '../applications/identity';

export function createScanSession(document: Document, notify: (pageId: string) => void, observed?: (scan: ScanResult, pageId: string) => void,
  closed?: (pageId: string) => void) {
  const view = document.defaultView;
  const browserNavigation = (view as (Window & { navigation?: EventTarget }) | null)?.navigation;
  const scanner = createFormScanner();
  const resumeScanner = createFormScanner();
  const highlighter = createFieldHighlighter();
  let pageId = browserId();
  let route = applicationDocumentUrl(document.URL);
  let latest: ScanResult | null = null;
  let snapshot: ScanSnapshot | null = null;
  let auto = false;
  let suspended = false;
  let executionChanged = false;
  let preferences = defaultAdapterPreferences;
  const monitor = createMutationMonitor(document, () => {
    if (execution.running) return;
    const before = latest;
    run(true);
    if (before !== latest) notify(pageId);
  }, () => { if (execution.running) executionChanged = true; });
  const execution = createExecutionSession(document, {
    current: () => { checkRoute(); return { pageId, scan: snapshot }; },
    rescan: () => scanner.scan(document, preferences),
    finish: (refresh) => {
      if (refresh || auto || executionChanged) run();
      if (!auto) monitor.stop();
      notify(pageId);
    },
  });

  function clear() {
    latest = null;
    snapshot = null;
    scanner.clear();
    highlighter.clear();
  }
  function checkRoute() {
    const nextRoute = applicationDocumentUrl(document.URL);
    if (route === nextRoute) return false;
    if (snapshot) closed?.(pageId);
    route = nextRoute;
    pageId = browserId();
    execution.dispose();
    clear();
    return true;
  }
  function run(keepEquivalent = false, requestId?: string, approved?: readonly OperationRef[]) {
    checkRoute();
    if (suspended) return false;
    const start = performance.now();
    traceScan('scanner-start', { requestId, pageId, frameId: 0 });
    try {
      const scan = scanner.scan(document, preferences);
      traceScan('scanner-complete', { requestId, pageId, frameId: 0, scanId: scan.result.id,
        fieldCount: scan.result.counts.total, durationMs: performance.now() - start });
      if (auto) monitor.observe(scan.roots, scan.frames);
      if (keepEquivalent && snapshot && (approved ? equivalentExecutionFields(snapshot, scan, approved) : equivalentScan(snapshot, scan))) return true;
      snapshot = scan;
      latest = scan.result;
      observed?.(latest, pageId);
      return true;
    } catch (error) {
      traceScan('scanner-failed', { requestId, pageId, frameId: 0, durationMs: performance.now() - start }, error);
      clear();
      return false;
    }
  }
  function navigation() {
    if (!checkRoute()) return;
    if (auto && document.visibilityState !== 'hidden') run();
    notify(pageId);
  }
  function hide() {
    if (snapshot) closed?.(pageId);
    suspended = true;
    execution.dispose();
    monitor.stop();
    clear();
  }
  function restore() {
    suspended = false;
    if (auto) run();
    notify(pageId);
  }
  browserNavigation?.addEventListener('currententrychange', navigation);
  view?.addEventListener('popstate', navigation);
  view?.addEventListener('hashchange', navigation);
  view?.addEventListener('pagehide', hide);
  view?.addEventListener('pageshow', restore);

  return {
    resumeSnapshot(fresh: boolean) {
      checkRoute();
      if (suspended) return null;
      // A separate registry lets upload events identify dynamic controls without changing execution field IDs.
      const current = fresh ? resumeScanner.scan(document, preferences) : snapshot;
      if (fresh) resumeScanner.clear();
      return current ? { pageId, snapshot: current } : null;
    },
    async execute(command: ExecutionCommand, mark: (stage: ExecutionStage) => void) {
      if (Date.now() >= command.expiresAt) return executionReply(command.requestId, 'REQUEST_EXPIRED');
      if (command.action === 'begin' && !execution.running && pageId === command.scope.pageId &&
        snapshot?.result.id === command.scope.scanId) {
        const before = latest;
        // Check the live form even if a mutation was queued inside the debounce window.
        run(true, command.requestId, command.approved);
        if (before !== latest) notify(pageId);
      }
      const reply = await execution.handle(command, mark);
      if (command.action === 'begin' && !reply.issue && snapshot) {
        executionChanged = false;
        monitor.observe(snapshot.roots, snapshot.frames);
      }
      return reply;
    },
    handle(command: ScanCommand): ScanCommandReply {
      let issue: ScanIssue | null = null;
      if (checkRoute() && auto && command.action === 'latest') run(false, command.requestId);
      if (execution.running && ['scan', 'clear', 'automatic'].includes(command.action)) {
        return { type: 'applypilot/scanner-state', requestId: command.requestId, issue: 'failed', pageId, auto, latest,
          executionProtocol: executionProtocolVersion };
      }
      if ((command.action === 'scan' || command.action === 'automatic' && command.enabled) && command.preferences) {
        preferences = command.preferences;
      }
      switch (command.action) {
        case 'scan':
          if (!run(false, command.requestId)) issue = 'scan-execution';
          break;
        case 'clear':
          clear();
          break;
        case 'automatic':
          auto = command.enabled;
          if (auto) {
            if (!run(false, command.requestId)) issue = 'scan-execution';
          } else monitor.stop();
          break;
        case 'highlight': {
          const target = latest?.id === command.scanId ? scanner.resolve(command.fieldId) : null;
          if (!target) issue = 'stale';
          else if (!latest?.fields.some((field) => field.id === command.fieldId && field.visible) ||
            !highlighter.show(target, command.scroll, () => scanner.resolve(command.fieldId) === target)) issue = 'not-visible';
          break;
        }
        case 'remove-highlight':
          highlighter.clear();
          break;
        case 'latest':
          break;
      }
      if (command.action !== 'latest' && command.action !== 'highlight' && command.action !== 'remove-highlight') notify(pageId);
      return { type: 'applypilot/scanner-state', requestId: command.requestId, issue, pageId, auto, latest,
        executionProtocol: executionProtocolVersion };
    },
    dispose() {
      hide();
      browserNavigation?.removeEventListener('currententrychange', navigation);
      view?.removeEventListener('popstate', navigation);
      view?.removeEventListener('hashchange', navigation);
      view?.removeEventListener('pagehide', hide);
      view?.removeEventListener('pageshow', restore);
    },
  };
}
