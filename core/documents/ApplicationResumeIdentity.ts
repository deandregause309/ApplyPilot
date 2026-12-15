import { normalizeApplicationUrl, trackedJob } from '../applications/identity';
import type { ApplicationResumeScope } from '../../models/application-resume';
import type { ScanResult } from '../../models/scanner';

export function applicationResumeIdentity(scan: ScanResult, pageUrl: string): ApplicationResumeScope['identity'] {
  if (scan.application.status !== 'detected') return;
  const identity = trackedJob(scan, pageUrl, false)?.identity;
  if (identity?.canonicalUrl && identity.platform !== 'generic') return { key: identity.key, canonicalUrl: identity.canonicalUrl };
  const canonicalUrl = normalizeApplicationUrl(pageUrl);
  if (!canonicalUrl) return;

  // Generic forms can reuse a route across vacancies. Keep the visible vacancy identity when available.
  const title = scan.job?.title?.value ?? scan.application.title;
  const company = scan.job?.company?.value ?? scan.application.company;
  return { key: JSON.stringify(['generic', canonicalUrl, title?.trim().toLowerCase(), company?.trim().toLowerCase()]), canonicalUrl };
}
