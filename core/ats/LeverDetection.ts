import type { AdapterContext, AdapterDetectionResult } from './ATSAdapter';
import { unrelatedForm } from '../detection/ApplicationDetector';
import { authoredText } from '../scanner/DOM';
import { leverJobMetadata } from './LeverMetadata';

const hosts = new Set(['jobs.lever.co', 'jobs.eu.lever.co']);
const postingId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function leverUrl(value: string | null, base?: string) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && hosts.has(url.hostname) ? url : null;
  } catch { return null; }
}

export function leverRoute(url: URL) {
  const match = /^\/([\w-]{1,100})(?:\/([^/]+)(\/apply)?)?\/?$/.exec(url.pathname);
  if (!match || match[2] && !postingId.test(match[2])) return null;
  return { board: match[1]!, posting: match[2] ?? null, apply: Boolean(match[3]) };
}

function applicationForm(form: Element, trustedAction: boolean) {
  if (unrelatedForm(form) || !form.querySelector('input[type="email"],input[name="email"],input[autocomplete="email"]')) return false;
  const name = form.querySelector('input[name="name"],input[name="first_name"],input[autocomplete="name"],input[autocomplete="given-name"]') ||
    [...form.querySelectorAll('label')].some((label) => /^(?:full|first|legal full) name\s*[*✱]?$/i.test(authoredText(label) ?? ''));
  const application = trustedAction || form.matches('#application-form,#application_form') ||
    Boolean(form.querySelector('input[type="file"][name="resume"]')) ||
    [...form.querySelectorAll('button[type="submit"],button:not([type]),input[type="submit"]')].some((button) =>
      /^submit (?:your )?application$/i.test(authoredText(button) ?? button.getAttribute('value') ?? ''));
  return Boolean(name && application);
}

export function detectLever({ document, roots, frames }: AdapterContext): AdapterDetectionResult | null {
  const own = leverUrl(document.URL);
  const ownRoute = own && leverRoute(own);
  const embedded = frames.flatMap(({ frame, accessible }) => {
    const url = leverUrl(frame.getAttribute('src'), frame.ownerDocument.URL);
    return url && leverRoute(url)?.apply ? [{ frame, url, accessible }] : [];
  });
  const forms = new Map<Element, { owner: Document; url: URL; embedded: boolean }>();
  for (const { root } of roots) {
    const owner = root.nodeType === 9 ? root as Document : root.ownerDocument;
    if (!owner) continue;
    const hosted = leverUrl(owner.URL);
    const hostedRoute = hosted && leverRoute(hosted);
    for (const form of root.querySelectorAll('form,[role="form"]')) {
      const action = leverUrl(form.getAttribute('action'), owner.URL);
      const actionRoute = action && leverRoute(action);
      const trustedAction = Boolean(actionRoute?.apply && (!hostedRoute?.posting ||
        actionRoute.board === hostedRoute.board && actionRoute.posting === hostedRoute.posting && action?.origin === hosted?.origin));
      const url = hostedRoute?.apply ? hosted : trustedAction ? action : null;
      if (url && applicationForm(form, trustedAction)) forms.set(form, { owner, url, embedded: owner !== document });
    }
  }
  if (!own && !embedded.length && !forms.size) return null;
  const found = forms.size === 1 ? [...forms.values()][0] : undefined;
  const url = found?.url ?? own ?? embedded[0]?.url;
  const route = url && leverRoute(url);
  const evidence: string[] = [];
  const warnings: string[] = [];
  if (own) evidence.push('Recognized exact Lever hosted hostname.');
  if (embedded.length) evidence.push('Recognized a Lever application iframe URL.');
  if (route?.posting) evidence.push('Recognized a Lever posting identifier.');
  if (forms.size) evidence.push('Application boundary and applicant contact controls agree.');
  if (embedded.some(({ accessible }) => !accessible)) {
    warnings.push('Chrome cannot read an embedded Lever application. Open the hosted application in its own tab.');
  }
  const platform = { id: 'lever' as const, confidence: own && route ? 'high' as const : 'medium' as const, evidence };
  if (forms.size > 1) {
    warnings.push('More than one Lever application was found. Open the intended application in its own tab.');
    return { platform, warnings, forms: new Set<Element>(), layout: 'unrecognized' };
  }
  const job = url && route?.posting ? leverJobMetadata(found?.owner ?? (own ? document : null), url, route.board, route.posting) : undefined;
  const mappingScope = url && route?.posting ? JSON.stringify([url.origin, route.board, route.posting]) : undefined;
  const scope = { platform, warnings, job, mappingScope };
  if (found) return { ...scope, forms: new Set(forms.keys()), layout: found.embedded ? 'embedded-application' :
    !own ? 'custom-application' : own.hostname === 'jobs.eu.lever.co' ? 'regional-application' : 'hosted-application' };
  if (!own && embedded.length) return { ...scope, forms: new Set<Element>(), layout: 'embedded-application' };
  if (ownRoute && !ownRoute.apply) return { ...scope, forms: new Set<Element>(), layout: ownRoute.posting ? 'job-detail' : 'listing' };
  warnings.push('A supported Lever application boundary could not be identified.');
  return { ...scope, layout: 'unrecognized' };
}
