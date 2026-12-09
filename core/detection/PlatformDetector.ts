import type { Platform, PlatformDetection } from '../../models/platform';
import { greenhouseUrl } from '../ats/GreenhouseDetection';
import { leverUrl } from '../ats/LeverDetection';

const platformHosts: [Platform, string[]][] = [
  ['ashby', ['ashbyhq.com']],
  ['workday', ['myworkdayjobs.com', 'myworkdaysite.com']], ['workable', ['workable.com']],
  ['smartrecruiters', ['smartrecruiters.com']], ['icims', ['icims.com']], ['taleo', ['taleo.net']],
  ['linkedin', ['linkedin.com']],
];

function platformOf(url: URL) {
  if (greenhouseUrl(url.href)) return 'greenhouse';
  if (leverUrl(url.href)) return 'lever';
  const host = url.hostname.toLowerCase();
  return platformHosts.find(([platform, hosts]) => hosts.some((domain) => host === domain || host.endsWith('.' + domain)) &&
    (platform !== 'linkedin' || /^\/jobs(?:\/|$)/i.test(url.pathname)))?.[0];
}

export function detectPlatform(document: Document, frames: readonly HTMLIFrameElement[]): PlatformDetection {
  const url = new URL(document.URL);
  const direct = platformOf(url);
  if (direct) return { id: direct, confidence: 'high', evidence: ['Recognized platform hostname and URL.'] };
  for (const frame of frames) {
    try {
      const platform = platformOf(new URL(frame.getAttribute('src') ?? '', document.URL));
      if (platform) return { id: platform, confidence: 'medium', evidence: ['Recognized a platform URL in an embedded frame.'] };
    } catch { /* Invalid frame URLs provide no evidence. */ }
  }
  const markers: [Platform, string][] = [
    ['ashby', 'form[action*="jobs.ashbyhq.com"],[data-ashby-job-posting-id]'],
    ['workday', '[data-automation-id="jobApplication"],[data-automation-id="applyFlowMyExperience"]'],
    ['workable', 'form[action*="apply.workable.com"]'],
    ['smartrecruiters', 'form[action*="jobs.smartrecruiters.com"]'],
    ['icims', 'form[action*=".icims.com"],iframe[src*=".icims.com"]'],
    ['taleo', 'form[action*=".taleo.net"]'],
  ];
  for (const [id, marker] of markers) {
    if (document.querySelector(marker)) return { id, confidence: 'medium', evidence: ['Recognized a platform-specific form or embed marker.'] };
  }
  return { id: 'generic', confidence: 'low', evidence: [] };
}
