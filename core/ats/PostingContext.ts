import { enrichJobMetadata } from './JobContext';
import { normalizeApplicationUrl } from '../applications/identity';
import { authoredText } from '../scanner/DOM';
import type { ScanResult } from '../../models/scanner';

export function postingOverviewUrl(document: Document, scan: ScanResult) {
  const current = new URL(document.URL);
  if (current.protocol !== 'https:') return;
  const path = current.pathname.replace(/\/$/, '');
  const isAshby = current.hostname === 'jobs.ashbyhq.com' && /^\/[^/]+\/[\da-f-]{36}\/application$/i.test(path);
  const isLever = ['jobs.lever.co', 'jobs.eu.lever.co'].includes(current.hostname) && /^\/[^/]+\/[\da-f-]{36}\/apply$/i.test(path);
  const isGreenhouse = ['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io'].includes(current.hostname) &&
    /^\/[^/]+\/jobs\/\d+\/(?:apply|application)$/.test(path);
  const isKula = current.hostname === 'careers.kula.ai' && /^\/[^/]+\/\d+(?:-[^/]+)?\/apply$/i.test(path);
  if (isAshby || isLever || isGreenhouse || isKula) return new URL(path.slice(0, path.lastIndexOf('/')), current.origin).href;
  if (scan.application.status !== 'detected') return;
  const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].flatMap((link) => {
    if (!/^(?:job (?:description|overview|details)|view job (?:posting|description|details)|back to (?:job|job posting))$/i.test(authoredText(link) ?? '')) return [];
    const normalized = normalizeApplicationUrl(link.href);
    if (!normalized) return [];
    const target = new URL(normalized);
    return target.origin === current.origin && !target.search && target.pathname !== current.pathname ? [target.href] : [];
  });
  return new Set(links).size === 1 ? links[0] : undefined;
}

export function createPostingContext(document: Document) {
  let cached: { page: string; pending: Promise<ReturnType<typeof enrichJobMetadata> | undefined> } | undefined;

  async function read(url: string, platform: ScanResult['platform']['id']) {
    try {
      const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6500) });
      if (!response.ok || !response.body || !/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let html = '';
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1_048_576) { void reader.cancel().catch(() => {}); return; }
          html += decoder.decode(value, { stream: true });
        }
      } finally { reader.releaseLock(); }
      const parsed = new DOMParser().parseFromString(html + decoder.decode(), 'text/html');
      return enrichJobMetadata(parsed, platform);
    } catch { return; }
  }

  return async (scan: ScanResult, fetchOverview: boolean) => {
    const page = normalizeApplicationUrl(document.URL);
    if (!page || scan.application.status !== 'detected' || scan.jobContext?.description || scan.job?.description) return scan;
    if (cached?.page !== page) {
      if (!fetchOverview) return scan;
      const overview = postingOverviewUrl(document, scan);
      if (!overview) return scan;
      const pending = read(overview, scan.platform.id);
      cached = { page, pending };
      void pending.then((result) => {
        if (!result?.jobContext.description && cached?.pending === pending) cached = undefined;
      });
    }
    const overview = await cached.pending;
    if (!overview?.jobContext.description || normalizeApplicationUrl(document.URL) !== page) return scan;
    return { ...scan, job: { ...overview.job, ...scan.job }, jobContext: { ...overview.jobContext, ...scan.jobContext } };
  };
}
