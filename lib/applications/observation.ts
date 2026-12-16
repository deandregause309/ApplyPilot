import { browserId } from '../browser-id';
import { browser } from 'wxt/browser';
import { createFormScanner } from '../../core/scanner/FormScanner';
import { confirmationEvidence, isApplicationSubmit } from '../../core/applications/submission';
import type { ScanResult } from '../../models/scanner';

const maxDiscoveryScans = 16;
const confirmationWindow = 5 * 60_000;

export function observeApplications(document: Document) {
  let closed = false;
  let suspended = false;
  let route = document.URL;
  let pageId = browserId();
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let lastReport = '';
  let lastScan: ScanResult | undefined;
  let discovery = false;
  let confirmation = false;
  let watchingConfirmation = false;
  let baseline = false;
  const view = document.defaultView;
  const navigation = (view as (Window & { navigation?: EventTarget }) | null)?.navigation;
  const scanner = createFormScanner();
  const observer = new MutationObserver(schedule);
  const send = (action: string, extra?: object) =>
    browser.runtime.sendMessage({ type: 'applypilot/application-observation', action, pageId, ...extra }).catch(() => false);
  const discovering = () => discovery && !lastReport && attempts < maxDiscoveryScans;

  function stopWatching() {
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(expiry);
    timer = expiry = undefined;
  }
  function watch() {
    observer.disconnect();
    if (closed || suspended || !(discovering() || watchingConfirmation)) return;
    observer.observe(document, { childList: true, subtree: true, characterData: watchingConfirmation, attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'aria-invalid', 'class', 'style'] });
  }
  function arm() {
    watchingConfirmation = true;
    clearTimeout(expiry);
    expiry = setTimeout(() => { watchingConfirmation = false; watch(); }, confirmationWindow);
    watch();
  }
  function publish(scan: ScanResult) {
    if (!(discovery || confirmation) || scan.application.status !== 'detected') return;
    const { application, job, jobContext } = scan;
    const fingerprint = JSON.stringify([application, job, jobContext]);
    if (fingerprint === lastReport) return;
    lastReport = fingerprint;
    watch();
    void send('detected', { latest: scan });
  }
  function compact(scan: ScanResult): ScanResult {
    return { ...scan, fields: [], frames: [], sections: [], warnings: [] };
  }
  function inspect() {
    if (closed || suspended) return;
    if (document.URL !== route) { onNavigation(); return; }
    if (watchingConfirmation && !baseline && confirmationEvidence(document)) {
      watchingConfirmation = false;
      clearTimeout(expiry);
      watch();
      void send('confirmed');
      return;
    }
    if (!discovering() || !document.querySelector('form,[role="form"]')) return;
    attempts++;
    try { publish(compact(scanner.scan(document).result)); }
    catch { /* The interactive scanner can retry once the page has loaded. */ }
    finally { scanner.clear(); }
    if (!discovering()) watch();
  }
  function schedule() {
    if (timer !== undefined || closed || suspended) return;
    timer = setTimeout(() => { timer = undefined; inspect(); }, 350);
  }
  function refresh() {
    const current = ++revision;
    void send('enabled').then((policy: unknown) => {
      if (closed || suspended || current !== revision || !policy || typeof policy !== 'object') return;
      discovery = 'discovery' in policy && policy.discovery === true || 'known' in policy && policy.known === true;
      confirmation = 'confirmation' in policy && policy.confirmation === true;
      if (confirmation && 'pending' in policy && policy.pending === true) arm();
      else if (!confirmation) { watchingConfirmation = false; clearTimeout(expiry); }
      if (lastScan) publish(lastScan);
      watch();
      if (discovering() || watchingConfirmation) schedule();
    });
  }
  function onNavigation() {
    if (closed || suspended || document.URL === route) return;
    stopWatching();
    route = document.URL;
    pageId = browserId();
    attempts = 0;
    lastReport = '';
    lastScan = undefined;
    watchingConfirmation = baseline = false;
    refresh();
  }
  function resume() {
    if (closed || (!suspended && document.URL === route)) return;
    suspended = false;
    if (document.URL !== route) onNavigation();
    else refresh();
  }
  function pause() {
    suspended = true;
    revision++;
    stopWatching();
  }
  function submit(event: Event) {
    if (closed || suspended || !confirmation || document.URL !== route || !lastReport || !isApplicationSubmit(event, document)) return;
    baseline = confirmationEvidence(document);
    arm();
    const attemptPage = pageId;
    void send('attempt').then((accepted) => {
      if (attemptPage !== pageId || closed || suspended) return;
      if (accepted === true) schedule();
      else { watchingConfirmation = false; clearTimeout(expiry); watch(); }
    });
  }
  document.addEventListener('submit', submit, true);
  if (navigation) navigation.addEventListener('currententrychange', onNavigation);
  else {
    view?.addEventListener('hashchange', onNavigation);
    view?.addEventListener('popstate', onNavigation);
  }
  view?.addEventListener('pagehide', pause);
  view?.addEventListener('pageshow', resume);
  refresh();

  return {
    report(scan: ScanResult) {
      onNavigation();
      lastScan = compact(scan);
      publish(lastScan);
    },
    refresh() {
      // Interactive scans also pick up settings and active-profile changes.
      lastReport = '';
      refresh();
    },
    dispose() {
      closed = true;
      pause();
      lastScan = undefined;
      document.removeEventListener('submit', submit, true);
      navigation?.removeEventListener('currententrychange', onNavigation);
      view?.removeEventListener('popstate', onNavigation);
      view?.removeEventListener('hashchange', onNavigation);
      view?.removeEventListener('pagehide', pause);
      view?.removeEventListener('pageshow', resume);
    },
  };
}
