import type { AdapterContext, AdapterDetectionResult } from './ATSAdapter';
import { unrelatedForm } from '../detection/ApplicationDetector';
import type { JobMetadata } from '../../models/ats';
import { cleanText } from '../scanner/DOM';

const hosts = new Set(['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io']);
export function greenhouseUrl(value: string | null, base?: string) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && hosts.has(url.hostname) ? url : null;
  } catch { return null; }
}

const boardPath = /^\/([\w-]+)\/?$/;
const jobPath = /^\/([\w-]+)\/jobs\/(\d{1,24})(?:-[\w-]+)?(?:\/|$)/;
const embedPath = /^\/embed\/(?:job_app|job_board)\/?$/;
export function greenhouseIdentifiers(url: URL) {
  const match = jobPath.exec(url.pathname);
  const embed = embedPath.test(url.pathname);
  const board = match?.[1] ?? (embed ? url.searchParams.get('for') : boardPath.exec(url.pathname)?.[1]);
  const job = match?.[2] ?? url.searchParams.get('gh_jid') ?? (embed ? url.searchParams.get('token') : null);
  return { board: board && /^[\w-]{1,100}$/.test(board) ? board : null, job: job && /^\d{1,24}$/.test(job) ? job : null };
}

function greenhouseMetadata(document: Document, url: URL): JobMetadata {
  const { board, job } = greenhouseIdentifiers(url);
  if (!job) return {};
  const metadata: JobMetadata = { postingId: { value: job, source: 'url', confidence: 'high' } };
  if (board) metadata.board = { value: board, source: 'url', confidence: 'high' };
  const application = new URL(url.origin + url.pathname);
  if (embedPath.test(url.pathname)) {
    if (board) application.searchParams.set('for', board);
    application.searchParams.set('token', job);
  } else if (!jobPath.test(url.pathname)) application.searchParams.set('gh_jid', job);
  if (application.href.length <= 600) metadata.applicationUrl = { value: application.href, source: 'url', confidence: 'high' };
  if (board) metadata.canonicalUrl = { value: `${url.origin}/${board}/jobs/${job}`, source: 'url', confidence: 'high' };
  const logos = [...document.querySelectorAll('img[alt][src]')].slice(0, 35).flatMap((image) => {
    if (image.closest('form')) return [];
    try {
      const source = new URL(image.getAttribute('src') ?? '', document.URL);
      if (!/^s\d+-recruiting\.cdn\.greenhouse\.io$/.test(source.hostname)) return [];
      const name = cleanText(image.getAttribute('alt')?.match(/^(.+)\s+logo$/i)?.[1], 600);
      return name ? [name] : [];
    } catch { return []; }
  });
  if (new Set(logos).size === 1) metadata.company = { value: logos[0]!, source: 'page-markup', confidence: 'medium' };
  return metadata;
}

function mappingScope(url: URL | null | undefined) {
  if (!url) return undefined;
  const { board, job } = greenhouseIdentifiers(url);
  if (!job || url.pathname.length > 1000) return undefined;
  const route = new URL(url.origin + url.pathname);
  if (/^\/embed\/job_app\/?$/.test(url.pathname)) {
    if (board) route.searchParams.set('for', board);
    route.searchParams.set('token', job);
  } else if (job === url.searchParams.get('gh_jid') && !jobPath.test(url.pathname)) {
    route.searchParams.set('gh_jid', job);
  }
  return JSON.stringify([route.href, board, job]);
}

function applicationForm(form: Element) {
  return form.querySelector('[id="first_name"],[name="first_name"],[autocomplete="given-name"]') &&
    form.querySelector('[id="last_name"],[name="last_name"],[autocomplete="family-name"]') &&
    form.querySelector('input[id="email"],input[name="email"],input[type="email"],input[autocomplete="email"]') &&
    !unrelatedForm(form);
}

export function detectGreenhouse({ document, roots, frames }: AdapterContext): AdapterDetectionResult | null {
  const own = greenhouseUrl(document.URL);
  const embedded = frames.flatMap((frame) => {
    const url = greenhouseUrl(frame.frame.getAttribute('src'), frame.frame.ownerDocument.URL);
    return url && (jobPath.test(url.pathname) || embedPath.test(url.pathname) || boardPath.test(url.pathname)) ? [{ ...frame, url }] : [];
  });
  const forms = new Set<Element>();
  let markedDocument: Document | undefined;
  let formUrl: URL | null = null;
  let modern = false;
  let ambiguous = false;
  for (const { root, boundary } of roots) {
    const owner = root.nodeType === 9 ? root as Document : root.ownerDocument;
    if (!owner) continue;
    const hosted = greenhouseUrl(owner.URL);
    const embedOwner = embedded.find(({ frame, accessible }) => accessible && frame === boundary);
    for (const form of root.querySelectorAll('form,[role="form"]')) {
      const action = greenhouseUrl(form.getAttribute('action'), owner.URL);
      const recognized = form.matches('#application-form,#application_form,form#application') || Boolean(form.closest('#grnhse_app'));
      if (!(action && (jobPath.test(action.pathname) || embedPath.test(action.pathname)) ||
        (hosted || embedOwner) && recognized ||
        recognized && form.closest('#grnhse_app') && form.querySelector('#resume,#cover_letter')) || !applicationForm(form)) continue;
      if (forms.size) {
        ambiguous = true;
        continue;
      }
      markedDocument = owner;
      formUrl ??= action;
      modern ||= form.id === 'application-form';
      forms.add(form);
    }
  }
  if (!own && !embedded.length && !forms.size) return null;
  const formEmbed = embedded.find(({ frame }) => frame === markedDocument?.defaultView?.frameElement);
  const formPage = markedDocument && greenhouseUrl(markedDocument.URL);
  const url = formPage || formUrl || own || embedded[0]?.url;
  const evidence: string[] = [];
  const warnings: string[] = [];
  if (own) evidence.push('Recognized Greenhouse job board hostname.');
  if (embedded.length) evidence.push('Recognized Greenhouse iframe URL.');
  if (forms.size) evidence.push('Application boundary and applicant contact controls agree.');
  if (url && greenhouseIdentifiers(url).job) evidence.push('Recognized Greenhouse job identifier.');
  const inaccessible = embedded.some(({ accessible, url }) => !accessible && !/job_board\/?$/.test(url.pathname) &&
    (jobPath.test(url.pathname) || /job_app\/?$/.test(url.pathname)));
  if (inaccessible) warnings.push('Chrome cannot read an embedded Greenhouse application. Open the hosted application in its own tab.');
  const scope = { platform: { id: 'greenhouse' as const, confidence: own ? 'high' as const : 'medium' as const, evidence },
    warnings, job: url ? greenhouseMetadata(markedDocument ?? document, url) : undefined };
  if (ambiguous) {
    warnings.push('More than one Greenhouse application form was found. Open the intended application in its own tab.');
    return { ...scope, forms: new Set<Element>(), layout: 'unrecognized' };
  }
  if (forms.size) return { ...scope, forms, mappingScope: mappingScope(formPage) ?? mappingScope(formUrl) ?? mappingScope(formEmbed?.url),
    layout: markedDocument !== document || Boolean(own && /job_app\/?$/.test(own.pathname)) ?
    'embedded-application' : !own ? 'custom-application' : modern ? 'modern-application' : 'legacy-application' };
  if (inaccessible || url && /job_app\/?$/.test(url.pathname)) return { ...scope, forms, layout: 'embedded-application' };
  if (url && (jobPath.test(url.pathname) || greenhouseIdentifiers(url).job)) return { ...scope, forms, layout: 'job-detail' };
  if (url && (boardPath.test(url.pathname) || /job_board\/?$/.test(url.pathname))) return { ...scope, forms, layout: 'listing' };
  warnings.push('The Greenhouse layout could not be identified.');
  return { ...scope, layout: 'unrecognized' };
}
