import { useCallback, useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { isScanReply, isScanUpdate, type ScanAction, type ScanConnection, type ScanIssue, type ScanRequest, type ScanState } from '../../lib/messaging/scanner';
import { traceScan } from '../../lib/messaging/ScanTrace';
import { transportError } from '../../lib/messaging/ExecutionTrace';

interface Target { tabId: number; windowId: number }
type BrowserDocument = { pageId: string; id: string };

export function useScanner() {
  const [state, setState] = useState<(ScanState & Target & { browserDocumentId?: string }) | null>(null);
  const [issue, setIssue] = useState<ScanIssue | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [accessRequested, setAccessRequested] = useState(false);
  const [connectionTrace, setConnectionTrace] = useState<(ScanConnection & Target & { issue: ScanIssue | null })>();
  const scope = useRef({ target: null as Target | null, revision: 0, request: 0, running: false, pending: false,
    browserDocument: undefined as BrowserDocument | undefined });

  const dispatch = useCallback(async (operation: ScanAction) => {
    const current = scope.current;
    const target = current.target;
    if (!target) return;
    const manual = operation.action !== 'latest';
    if (current.running) {
      if (!manual) current.pending = true;
      return;
    }
    const revision = current.revision;
    const requestNumber = ++current.request;
    const stillCurrent = () => revision === current.revision && requestNumber === current.request &&
      current.target?.tabId === target.tabId;
    const requestId = crypto.randomUUID();
    const request: ScanRequest = { type: 'applypilot/scanner-request', ...target, ...operation, requestId };
    const trace = { requestId, tabId: target.tabId };
    const start = performance.now();
    if (manual) {
      current.running = true;
      setBusy(true);
      setIssue(null);
    }
    try {
      traceScan('panel-dispatch', { ...trace, type: request.type });
      const response: unknown = await browser.runtime.sendMessage(request);
      if (!stillCurrent()) return;
      if (!isScanReply(response) || response.requestId !== requestId || response.tabId !== target.tabId) {
        traceScan('panel-validation-failed', { ...trace, code: 'INVALID_SCAN_REPLY', durationMs: performance.now() - start });
        setIssue('invalid-response');
        return;
      }
      traceScan('panel-response-validated', { ...trace, type: response.type, pageId: response.state?.pageId,
        scanId: response.state?.latest?.id, fieldCount: response.state?.latest?.counts.total, code: response.issue ?? undefined,
        durationMs: performance.now() - start });
      const document = current.browserDocument;
      const resolved = response.state ? { ...response.state, ...target,
        browserDocumentId: document?.pageId === response.state.pageId ? document.id : undefined } : null;
      if (response.connection && (manual || !resolved)) setConnectionTrace({ ...target, ...response.connection, issue: response.issue });
      setState(resolved);
      if (manual || response.issue) setIssue(response.issue);
      else if (resolved) setIssue((previous) => previous === 'permission' || previous === 'restricted' || previous === 'tab-changed' ? null : previous);
      return resolved;
    } catch (error) {
      const code = transportError(error);
      traceScan('panel-transport-error', { ...trace, code, durationMs: performance.now() - start }, error);
      if (stillCurrent()) setIssue(code === 'TARGET_GONE' ? 'tab-changed' : 'reconnect');
    } finally {
      if (manual && stillCurrent()) {
        current.running = false;
        setBusy(false);
        if (current.pending) {
          current.pending = false;
          queueMicrotask(() => { if (revision === current.revision) void refresh(); });
        }
      }
    }

    async function refresh() {
      await dispatch({ action: 'latest' });
    }
  }, []);

  const requestAccess = useCallback(async () => {
    const { target, revision } = scope.current;
    if (!target || typeof browser.permissions.addHostAccessRequest !== 'function') return;
    try {
      await browser.permissions.addHostAccessRequest({ tabId: target.tabId });
      if (revision === scope.current.revision) setAccessRequested(true);
    } catch {
      if (revision === scope.current.revision) setAccessRequested(false);
    }
  }, []);

  useEffect(() => {
    const current = scope.current;
    let disposed = false;
    let windowId: number | undefined;
    function reset(target: Target | null) {
      current.revision++;
      current.target = target;
      current.running = false;
      current.pending = false;
      current.browserDocument = undefined;
      setState(null);
      setIssue(null);
      setBusy(false);
      setAccessRequested(false);
      setConnectionTrace(undefined);
      setReady(target !== null);
    }
    function select(tabId: number, tabWindow: number, resetTarget = true) {
      if (resetTarget) reset({ tabId, windowId: tabWindow });
      const revision = current.revision;
      void dispatch({ action: 'latest' }).then((latest) => {
        if (!disposed && revision === current.revision && !current.running && !latest?.auto) {
          void dispatch({ action: 'automatic', enabled: true });
        }
      });
    }
    const onActivated: Parameters<typeof browser.tabs.onActivated.addListener>[0] = (info) => {
      if (info.windowId === windowId) select(info.tabId, info.windowId);
    };
    const onUpdated: Parameters<typeof browser.tabs.onUpdated.addListener>[0] = (tabId, change, tab) => {
      if (!tab.active || tab.windowId !== windowId || tabId !== current.target?.tabId) return;
      if (change.url) select(tabId, tab.windowId);
      else if (change.status === 'loading' && tab.pendingUrl && tab.pendingUrl !== tab.url) {
        reset({ tabId, windowId: tab.windowId });
      } else if (change.status === 'complete') select(tabId, tab.windowId, false);
    };
    const onRemoved: Parameters<typeof browser.tabs.onRemoved.addListener>[0] = (tabId) => {
      if (current.target?.tabId === tabId) reset(null);
    };
    const onReplaced: Parameters<typeof browser.tabs.onReplaced.addListener>[0] = (added, removed) => {
      if (current.target?.tabId === removed && windowId !== undefined) select(added, windowId);
    };
    const onUpdate: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (message: unknown, sender) => {
      if (sender.id === browser.runtime.id && sender.frameId === 0 && sender.tab?.id === current.target?.tabId &&
        sender.tab?.windowId === windowId && isScanUpdate(message)) {
        if (sender.documentId) current.browserDocument = { pageId: message.pageId, id: sender.documentId };
        void dispatch({ action: 'latest' });
      }
    };
    const onAccessGranted = ({ origins }: { origins?: string[] }) => {
      if (origins?.length && current.target) void dispatch({ action: 'scan' });
    };

    const unsubscribe: (() => void)[] = [];
    async function initialize() {
      try {
        const { id } = await browser.windows.getCurrent();
        if (disposed || id === undefined) return;
        windowId = id;
        browser.tabs.onActivated.addListener(onActivated);
        unsubscribe.push(() => browser.tabs.onActivated.removeListener(onActivated));
        browser.tabs.onUpdated.addListener(onUpdated);
        unsubscribe.push(() => browser.tabs.onUpdated.removeListener(onUpdated));
        browser.tabs.onRemoved.addListener(onRemoved);
        unsubscribe.push(() => browser.tabs.onRemoved.removeListener(onRemoved));
        browser.tabs.onReplaced.addListener(onReplaced);
        unsubscribe.push(() => browser.tabs.onReplaced.removeListener(onReplaced));
        browser.runtime.onMessage.addListener(onUpdate);
        unsubscribe.push(() => browser.runtime.onMessage.removeListener(onUpdate));
        browser.permissions.onAdded.addListener(onAccessGranted);
        unsubscribe.push(() => browser.permissions.onAdded.removeListener(onAccessGranted));
        const revision = current.revision;
        const [tab] = await browser.tabs.query({ active: true, windowId: id });
        if (!disposed && current.revision === revision && tab?.id !== undefined) select(tab.id, id);
      } catch {
        if (!disposed) setIssue('failed');
      }
    }
    void initialize();
    return () => {
      disposed = true;
      current.revision++;
      current.target = null;
      current.pending = false;
      current.running = false;
      unsubscribe.forEach((remove) => remove());
    };
  }, [dispatch]);

  return { state, ready, busy, issue, dispatch, accessRequested, connectionTrace,
    requestAccess: typeof browser.permissions.addHostAccessRequest === 'function' ? requestAccess : undefined };
}
