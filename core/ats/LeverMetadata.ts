import type { JobMetadata } from '../../models/ats';
import { authoredText, cleanText } from '../scanner/DOM';
import { structuredPosting } from './JobContext';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function leverJobMetadata(document: Document | null, url: URL, board: string, posting: string): JobMetadata {
  const result: JobMetadata = {};
  const set = (key: keyof JobMetadata, raw: unknown, source: NonNullable<JobMetadata[keyof JobMetadata]>['source']) => {
    const value = typeof raw === 'string' ? cleanText(raw, 600) : null;
    if (value && value.length <= 600 && !result[key]) {
      result[key] = { value, source, confidence: source === 'page-markup' ? 'medium' : 'high' };
    }
  };
  const address = url.origin + '/' + board + '/' + posting;
  const canonical = document?.querySelector('link[rel="canonical"]')?.getAttribute('href');
  let canonicalMatch = false;
  if (canonical && document) {
    try {
      const candidate = new URL(canonical, url);
      canonicalMatch = !candidate.username && !candidate.password && candidate.origin + candidate.pathname.replace(/\/$/, '') === address;
    } catch { /* Ignore malformed canonical URLs. */ }
  }
  set('board', board, 'url');
  set('postingId', posting, 'url');
  set('canonicalUrl', address, canonicalMatch ? 'canonical' : 'url');
  set('applicationUrl', address + '/apply', 'url');
  const data = structuredPosting(document);
  const text = (selector: string) => authoredText(document?.querySelector(selector) ?? null, 600);
  const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').join(' / ') : value;
  const places = [data.jobLocation].flat().map((place) => {
    const address = object(object(place).address);
    return [address.addressLocality, address.addressRegion, address.addressCountry].filter((part) => typeof part === 'string').join(', ');
  }).filter(Boolean).join(' / ');
  set('title', data.title, 'structured-data');
  set('company', object(data.hiringOrganization).name, 'structured-data');
  set('location', places, 'structured-data');
  set('employmentType', strings(data.employmentType), 'structured-data');
  set('workplaceType', data.jobLocationType === 'TELECOMMUTE' ? 'Remote' : data.jobLocationType, 'structured-data');
  set('department', data.department, 'structured-data');
  set('team', data.team, 'structured-data');
  set('title', text('.posting-header h2,.posting-headline h1,.posting-headline h2,[data-job-title]') ?? text('main h1,main h2,h1'), 'page-markup');
  set('company', text('[data-company-name],[itemprop="hiringOrganization"] [itemprop="name"]'), 'page-markup');
  const title = result.title?.value;
  if (document && title && new URL(document.URL).origin === url.origin) {
    const tabTitle = cleanText(document.title, 600);
    for (const separator of [' - ', ' – ', ' — ']) {
      const suffix = separator + title;
      if (tabTitle?.endsWith(suffix)) set('company', tabTitle.slice(0, -suffix.length), 'page-markup');
    }
  }
  const categories = (name: string) => text(':is(.posting-header,.posting-headline) .posting-categories .' + name)
    ?.replace(/\s*\/\s*$/, '').trim();
  const department = categories('department')?.split(/\s+[–—]\s+/);
  set('location', categories('location'), 'page-markup');
  set('department', department?.[0], 'page-markup');
  set('team', categories('team') ?? department?.[1], 'page-markup');
  set('employmentType', categories('commitment'), 'page-markup');
  set('workplaceType', categories('workplaceTypes'), 'page-markup');
  return result;
}
