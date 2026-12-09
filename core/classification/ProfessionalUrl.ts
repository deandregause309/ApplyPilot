import { aliases } from './AliasRegistry';
import { semanticFields, type SemanticField } from './SemanticFieldRegistry';
import { normalizeText } from './TextNormalizer';

const professionalFields = {
  LINKEDIN_URL: 'LinkedIn profile',
  GITHUB_URL: 'GitHub profile',
  PORTFOLIO_URL: 'portfolio',
  PERSONAL_WEBSITE_URL: 'personal website',
} as const satisfies Partial<Record<SemanticField, string>>;

const githubSections = new Set(['about', 'apps', 'collections', 'community', 'enterprise', 'events', 'explore', 'features',
  'join', 'login', 'marketplace', 'organizations', 'orgs', 'pricing', 'search', 'security', 'settings', 'sponsors', 'topics', 'trending']);

export function isProfessionalUrl(semantic: SemanticField): semantic is keyof typeof professionalFields {
  return Object.hasOwn(professionalFields, semantic);
}

const linkLabels = new Map(Object.keys(professionalFields).flatMap((key) => {
  const semantic = key as keyof typeof professionalFields;
  return [semanticFields[semantic].name, ...aliases[semantic] ?? []].map((label) => [normalizeText(label), semantic] as const);
}));

export const professionalUrlForLabel = (label: string | null) => linkLabels.get(normalizeText(label));

function onDomain(host: string, domain: string) {
  return host === domain || host.endsWith('.' + domain);
}

function parseUrl(value: string) {
  try { return new URL(value); } catch { return null; }
}

function applicationLink(url: URL, applicationUrl?: string | null) {
  const host = url.hostname;
  const path = url.pathname;
  const current = applicationUrl && parseUrl(applicationUrl);
  return Boolean(current && current.hostname === host && current.pathname.replace(/\/$/, '') === path.replace(/\/$/, '')) ||
    ['boards.greenhouse.io', 'job-boards.greenhouse.io', 'job-boards.eu.greenhouse.io', 'boards-api.greenhouse.io',
      'jobs.ashbyhq.com', 'jobs.lever.co', 'jobs.eu.lever.co', 'jobs.smartrecruiters.com', 'apply.workable.com'].includes(host) ||
    onDomain(host, 'myworkdayjobs.com') ||
    onDomain(host, 'linkedin.com') && /^\/jobs(?:\/|$)/i.test(path) ||
    /\/(?:job[-_]application|job_app)(?:\/|$)|\/(?:careers|jobs?)\/.*\/apply(?:\/|$)/i.test(path);
}

export function professionalUrlWarning(value: string, semantic: SemanticField, applicationUrl?: string | null, fromProfile = false): string | null {
  if (!isProfessionalUrl(semantic)) return null;
  const label = professionalFields[semantic];
  const correction = fromProfile ? `Update the ${label} URL in the active profile or edit this proposal.` : `Enter a valid ${label} URL.`;
  const url = /^https?:\/\//i.test(value) && !/\s/.test(value) ? parseUrl(value) : null;
  if (!url || url.username || url.password) return correction;
  if (applicationLink(url, applicationUrl)) return `This points to a job application. ${correction}`;
  if (semantic === 'LINKEDIN_URL' && (!onDomain(url.hostname, 'linkedin.com') || url.port ||
    !/^\/(?:in\/[\w%.-]+|pub\/[\w%.-]+(?:\/[\da-f]{1,8}){3})\/?$/i.test(url.pathname))) return correction;
  if (semantic === 'GITHUB_URL') {
    const account = /^\/([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/?$/i.exec(url.pathname)?.[1];
    if (!['github.com', 'www.github.com'].includes(url.hostname) || url.port || !account || githubSections.has(account.toLowerCase())) return correction;
  }
  return null;
}
