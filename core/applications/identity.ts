import { greenhouseIdentifiers, greenhouseUrl } from '../ats/GreenhouseDetection';
import { buildJobContext } from '../ats/JobContext';
import type { ScanResult } from '../../models/scanner';
import { snapshotFields, type JobIdentity, type TrackedJob } from '../../models/application';

const ignored = /^(utm_.*|gclid|fbclid|msclkid|gh_src|lever-source)$/i;
const privateParameter = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|auth(?:orization)?|session(?:id|_id)?|password|email|jwt|api[_-]?key|signature)$/i;
export function safeApplicationUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 2000) return;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    return url;
  } catch { return; }
}

function normalizeUrl(value: unknown, removePrivate: boolean) {
  const url = safeApplicationUrl(value);
  if (!url) return;
  const greenhouseEmbed = Boolean(greenhouseUrl(url.href)) && /^\/embed\/job_app\/?$/.test(url.pathname) &&
    /^\d{1,24}$/.test(url.searchParams.get('token') ?? '');
  for (const key of Array.from(url.searchParams.keys())) {
    if (ignored.test(key) || removePrivate && (privateParameter.test(key) || /^token$/i.test(key) && !greenhouseEmbed)) url.searchParams.delete(key);
  }
  // Keep routing fragments and fragments that identify a job. Drop ordinary document anchors.
  if (!/^#(?:!?\/|(?:gh_jid|job(?:[-_]?id)?)=)/i.test(url.hash)) url.hash = '';
  else if (removePrivate && /(?:token|password|session|email|auth|signature)=/i.test(url.hash)) url.hash = '';
  url.searchParams.sort();
  return url.href;
}

export const normalizeApplicationUrl = (value: unknown) => normalizeUrl(value, true);

// Keep routing credentials in the content script's local comparison so an account change invalidates an execution.
export const applicationDocumentUrl = (value: string) => normalizeUrl(value, false) ?? value;

export function identifyJob(value: unknown): JobIdentity | undefined {
  const canonicalUrl = normalizeApplicationUrl(value);
  if (!canonicalUrl) return;
  const url = new URL(canonicalUrl);
  const greenhouse = greenhouseUrl(canonicalUrl);
  if (greenhouse) {
    const { board, job } = greenhouseIdentifiers(greenhouse);
    if (!job) return;
    const region = url.hostname.startsWith('job-boards.eu.') ? 'job-boards.eu' : 'job-boards';
    const organization = board?.toLowerCase();
    const canonical = organization ? `https://${region}.greenhouse.io/${organization}/jobs/${job}` : canonicalUrl;
    return { key: JSON.stringify(['greenhouse', region, organization ?? null, job]), platform: 'greenhouse', organization,
      jobId: job, canonicalUrl: canonical };
  }
  const lever = /^jobs(?:\.eu)?\.lever\.co$/.test(url.hostname);
  const ashby = url.hostname === 'jobs.ashbyhq.com';
  if (lever || ashby) {
    const match = /^\/([^/]{1,250})\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})(?:\/|$)/i.exec(url.pathname);
    if (!match) return;
    const [, board, posting] = match;
    const platform = lever ? 'lever' : 'ashby';
    let organization: string;
    try { organization = decodeURIComponent(board!).toLowerCase(); } catch { return; }
    if (!/^[\p{L}\p{N}_ .-]{1,100}$/u.test(organization) || /^\.{1,2}$/.test(organization)) return;
    const jobId = posting!.toLowerCase();
    const host = lever ? url.hostname : 'jobs.ashbyhq.com';
    return { key: JSON.stringify([platform, host, organization, jobId]), platform, organization, jobId,
      canonicalUrl: `https://${host}/${encodeURIComponent(organization)}/${jobId}${lever ? '/apply' : '/application'}` };
  }
  return { key: JSON.stringify(['generic', canonicalUrl]), platform: 'generic', canonicalUrl };
}

export const jobText = (value: unknown, limit = 600) => typeof value === 'string' ? value.trim().slice(0, limit) || undefined : undefined;

export function trackedJob(scan: ScanResult, pageUrl: string, snapshots: boolean): TrackedJob | undefined {
  if (scan.application.status !== 'detected') return;
  const applicationUrl = normalizeApplicationUrl(pageUrl);
  const pageIdentity = identifyJob(applicationUrl);
  const adapterIdentity = identifyJob(scan.job?.applicationUrl?.value);
  // Only scanner-recognized adapters can supply cross-origin ATS identity.
  const identity = pageIdentity?.platform !== 'generic' ? pageIdentity :
    adapterIdentity?.platform === scan.adapter?.id && adapterIdentity?.platform !== 'generic' ? adapterIdentity : pageIdentity;
  if (!identity || !applicationUrl || scan.adapter?.layout === 'unrecognized') return;
  const context = buildJobContext(scan);
  const jobUrl = normalizeApplicationUrl(scan.job?.canonicalUrl?.value) ?? applicationUrl;
  const company = jobText(context.company);
  const title = jobText(context.title);
  if (identity.platform === 'generic' && !title && !company) {
    // Generic forms without job metadata still need an application-specific URL.
    if (!/\/(?:job|jobs|career|careers|apply|application)(?:[/?#-]|$)/i.test(applicationUrl)) return;
  }
  return { identity, applicationUrl, jobUrl, company, title, location: jobText(context.location),
    employmentType: jobText(scan.job?.employmentType?.value), workplaceType: jobText(scan.job?.workplaceType?.value),
    snapshot: snapshots ? Object.fromEntries(snapshotFields.flatMap((key) => {
      const value = jobText(context[key], 12_000);
      return value ? [[key, value]] : [];
    })) : undefined };
}

export function manualJob(company: string, title: string, jobUrl?: string, applicationUrl?: string): TrackedJob {
  const name = jobText(company), role = jobText(title);
  if (!name || !role) throw new Error('Enter a company and job title.');
  if ([jobUrl, applicationUrl].some((value) => value && !safeApplicationUrl(value))) throw new Error('Enter a valid HTTP or HTTPS URL.');
  const posting = normalizeApplicationUrl(jobUrl), form = normalizeApplicationUrl(applicationUrl);
  const identity = identifyJob(form) ?? identifyJob(posting) ?? { key: crypto.randomUUID(), platform: 'generic' as const };
  return { identity, company: name, title: role, jobUrl: posting, applicationUrl: form };
}
