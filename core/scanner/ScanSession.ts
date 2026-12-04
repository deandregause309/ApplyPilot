import type { ScanCommand, ScanCommandReply, ScanIssue } from '../../lib/messaging/scanner';
import type { ExecutionCommand } from '../../lib/messaging/execution';
import { createExecutionSession } from '../execution/ExecutionSession';
import type { ScanSnapshot } from '../execution/ElementResolver';
import { createFieldHighlighter } from '../highlighting/FieldHighlighter';
import type { ScanResult } from '../../models/scanner';
import { createMutationMonitor } from '../monitoring/MutationMonitor';
import { createFormScanner } from './FormScanner';
import { defaultAdapterPreferences } from '../../models/ats';

export function createScanSession(document: Document, notify: (pageId: string) => void) {
  const view = document.defaultView;
  const browserNavigation = (view as (Window & { navigation?: EventTarget }) | null)?.navigation;
  const scanner = createFormScanner();
  const highlighter = createFieldHighlighter();
  let pageId = crypto.randomUUID();
  let route = document.URL;
  let latest: ScanResult | null = null;
  let snapshot: ScanSnapshot | null = null;
  let auto = false;
  let suspended = false;
  let executionChanged = false;
  let preferences = defaultAdapterPreferences;
  const monitor = createMutationMonitor(document, () => {
    if (execution.running) return;
    run();
    notify(pageId);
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
    if (route === document.URL) return false;
    route = document.URL;
    pageId = crypto.randomUUID();
    execution.dispose();
    clear();
    return true;
  }
  function run() {
    checkRoute();
    if (suspended) return false;
    try {
      const scan = scanner.scan(document, preferences);
      snapshot = scan;
      latest = scan.result;
      if (auto) monitor.observe(scan.roots, scan.frames);
      return true;
    } catch {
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
    async execute(command: ExecutionCommand) {
      const reply = await execution.handle(command);
      if (command.action === 'begin' && !reply.issue && snapshot) {
        executionChanged = false;
        monitor.observe(snapshot.roots, snapshot.frames);
      }
      return reply;
    },
    handle(command: ScanCommand): ScanCommandReply {
      let issue: ScanIssue | null = null;
      if (checkRoute() && auto && command.action === 'latest') run();
      if (execution.running && ['scan', 'clear', 'automatic'].includes(command.action)) {
        return { type: 'applypilot/scanner-state', requestId: command.requestId, issue: 'failed', pageId, auto, latest };
      }
      if ((command.action === 'scan' || command.action === 'automatic' && command.enabled) && command.preferences) {
        preferences = command.preferences;
      }
      switch (command.action) {
        case 'scan':
          if (!run()) issue = 'failed';
          break;
        case 'clear':
          clear();
          break;
        case 'automatic':
          auto = command.enabled;
          if (auto) {
            if (!run()) issue = 'failed';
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
      return { type: 'applypilot/scanner-state', requestId: command.requestId, issue, pageId, auto, latest };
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
