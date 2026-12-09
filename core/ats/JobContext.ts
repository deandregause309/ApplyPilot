import { jobTextLimit, type JobMetadata, type JobTextMetadata } from '../../models/ats';
import type { Platform } from '../../models/platform';
import type { ScanResult } from '../../models/scanner';
import { authoredText, cleanText } from '../scanner/DOM';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function structuredPosting(document: Document | null) {
  const matches: Record<string, unknown>[] = [];
  for (const script of Array.from(document?.querySelectorAll('script[type="application/ld+json"]') ?? []).slice(0, 8)) {
    if (!script.textContent || script.textContent.length > 50_000) continue;
    try {
      const parsed: unknown = JSON.parse(script.textContent);
      const graph = object(parsed)['@graph'];
      const data = Array.isArray(parsed) ? parsed : Array.isArray(graph) ? graph : [parsed];
      matches.push(...data.map(object).filter((item) => [item['@type']].flat().includes('JobPosting')));
    } catch { /* Ignore malformed page metadata. */ }
  }
  return matches.length === 1 ? matches[0]! : {};
}

export function enrichJobMetadata(document: Document, platform: Platform, adapter?: JobMetadata, onReadError?: (error: unknown) => void) {
  const job = { ...adapter };
  const jobContext: JobTextMetadata = {};
  const structured = structuredPosting(document);
  const set = <Key extends string>(target: Partial<Record<Key, NonNullable<JobMetadata['title']>>>,
    key: Key, value: string | null, source: 'structured-data' | 'page-markup') => {
    if (value) target[key] ??= { value, source, confidence: source === 'structured-data' ? 'high' : 'medium' };
  };
  const plain = (value: unknown) => typeof value === 'string' ? cleanText(value, 600) : null;
  set(job, 'title', plain(structured.title), 'structured-data');
  set(job, 'company', plain(object(structured.hiringOrganization).name), 'structured-data');
  const location = [structured.jobLocation].flat().map((item) => {
    const address = object(object(item).address);
    return [plain(address.addressLocality), plain(address.addressRegion), plain(address.addressCountry)].filter(Boolean).join(', ');
  }).filter(Boolean).join(' / ');
  set(job, 'location', cleanText(location, 600), 'structured-data');
  const employment = [structured.employmentType].flat().map(plain).filter(Boolean).join(', ');
  set(job, 'employmentType', plain(employment), 'structured-data');
  set(job, 'workplaceType', plain(structured.jobLocationType), 'structured-data');
  if (platform === 'ashby') {
    set(job, 'title', authoredText(document.querySelector('h1[class*="job-posting-heading"],h1[data-testid="job-title"]'), 600), 'page-markup');
    set(job, 'company', authoredText(document.querySelector('[data-company-name]'), 600) ??
      plain(document.querySelector('a[class*="job-board-header"] img')?.getAttribute('alt')), 'page-markup');
  }
  const htmlText = (value: unknown) => {
    if (typeof value !== 'string' || !value) return null;
    try {
      const template = document.createElement('template');
      template.innerHTML = value;
      return authoredText(template.content, jobTextLimit);
    } catch (error) {
      // A page can forbid string-to-HTML parsing. Continue with its existing DOM.
      onReadError?.(error);
      return null;
    }
  };
  set(jobContext, 'description', htmlText(structured.description), 'structured-data');
  set(jobContext, 'responsibilities', htmlText(structured.responsibilities), 'structured-data');
  set(jobContext, 'requiredQualifications', htmlText(structured.qualifications), 'structured-data');
  set(jobContext, 'preferredQualifications', htmlText(structured.preferredQualifications), 'structured-data');
  set(jobContext, 'companyDescription', htmlText(object(structured.hiringOrganization).description), 'structured-data');
  const selector = platform === 'greenhouse' ? '#content:not(form),[data-job-description],.job__description' :
    platform === 'lever' ? '.posting-page .section.page-centered,[data-job-description]' : '[data-job-description],[itemprop="description"]';
  const candidates = [...document.querySelectorAll(selector)].filter((node) => !node.closest('form') && !node.querySelector('form,textarea,input[type="email"]'));
  const description = candidates.length === 1 ? candidates[0]! : null;
  set(jobContext, 'description', authoredText(description, jobTextLimit), 'page-markup');
  if (description) {
    for (const heading of description.querySelectorAll('h2,h3,h4,h5,strong')) {
      const title = authoredText(heading, 100)?.replace(/[:.]$/, '').toLowerCase();
      const key = title && /^(responsibilities|what you.ll do)$/.test(title) ? 'responsibilities' :
        title && /^(required qualifications|minimum qualifications|requirements)$/.test(title) ? 'requiredQualifications' :
          title && /^(preferred qualifications|nice to have)$/.test(title) ? 'preferredQualifications' :
            title && /^(about us|about the company|company overview)$/.test(title) ? 'companyDescription' : null;
      if (key) {
        const next = heading.parentElement?.matches('p') ? heading.parentElement.nextElementSibling : heading.nextElementSibling;
        if (next?.matches('ul,ol,p')) set(jobContext, key, authoredText(next, jobTextLimit), 'page-markup');
      }
    }
  }
  return { job, jobContext };
}

export interface JobContext {
  title: string | null;
  company: string | null;
  location: string | null;
  description: string | null;
  responsibilities: string | null;
  requiredQualifications: string | null;
  preferredQualifications: string | null;
  companyDescription: string | null;
  applicationUrl: string | null;
  platform: Platform;
}

export function buildJobContext(scan: ScanResult): JobContext {
  const { job, jobContext, application, platform } = scan;
  let applicationUrl: string | null = null;
  try {
    const url = new URL(job?.applicationUrl?.value ?? application.url ?? '');
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      // The scan scope retains the original URL. Prompt data needs no tracking or session parameters.
      applicationUrl = url.origin + url.pathname;
    }
  } catch { /* A reliable application URL is unavailable. */ }
  return {
    title: job?.title?.value ?? application.title, company: job?.company?.value ?? application.company,
    location: job?.location?.value ?? application.location ?? null, description: jobContext?.description?.value ?? job?.description?.value ?? null,
    responsibilities: jobContext?.responsibilities?.value ?? job?.responsibilities?.value ?? null,
    requiredQualifications: jobContext?.requiredQualifications?.value ?? job?.requiredQualifications?.value ?? null,
    preferredQualifications: jobContext?.preferredQualifications?.value ?? job?.preferredQualifications?.value ?? null,
    companyDescription: jobContext?.companyDescription?.value ?? null, applicationUrl, platform: platform.id,
  };
}
