import type { ScannedField } from '../../models/field';
import type { PlatformDetection } from '../../models/platform';
import type { ApplicationDetection } from '../../models/scanner';
import { attr, authoredText, cleanText } from '../scanner/DOM';
import { containerLabel } from '../scanner/LabelExtractor';

export const applicationWords = /\b(job application|employment application|apply (?:for|to|now)|submit application|application form|apply for this (?:job|position|role))\b/i;
const alternativePurpose = /\b(sign[ -]?in|log[ -]?in|newsletter|subscribe|checkout|payment|contact us|contact form|search)\b/i;
export function unrelatedForm(form: Element) {
  if (form.matches('[role="search"]') || form.querySelector('input[type="password"],input[autocomplete="cc-number"]')) return true;
  const purpose = [attr(form, 'aria-label'), containerLabel(form), attr(form, 'id')?.replace(/[-_]/g, ' '),
    attr(form, 'action')?.replace(/[-_/]/g, ' ')].filter(Boolean).join(' ');
  if (!applicationWords.test(purpose) && alternativePurpose.test(purpose)) return true;
  const types = [...form.querySelectorAll('input:not([type="hidden"]),textarea,select')].slice(0, 5);
  const submit = [...form.querySelectorAll('button:not([type="button"]),input[type="submit"]')].slice(0, 5)
    .map((button) => authoredText(button) ?? attr(button, 'value')).join(' ');
  return types.length <= 4 && alternativePurpose.test(submit) && !applicationWords.test(submit);
}

function applicationUrl(document: Document) {
  try {
    const url = new URL(document.URL);
    return /^https?:$/.test(url.protocol) ? url.origin + url.pathname : null;
  } catch { return null; }
}

function jobPosting(document: Document) {
  for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 8)) {
    if (!script.textContent || script.textContent.length > 50_000) continue;
    try {
      const data: unknown = JSON.parse(script.textContent);
      const entries = Array.isArray(data) ? data : data && typeof data === 'object' && '@graph' in data && Array.isArray(data['@graph']) ? data['@graph'] : [data];
      const posting = entries.find((entry) => entry && (entry['@type'] === 'JobPosting' || Array.isArray(entry['@type']) && entry['@type'].includes('JobPosting')));
      if (!posting) continue;
      const addresses = [posting.jobLocation].flat().flatMap((place) => {
        const address = place?.address;
        if (typeof address === 'string') return [address];
        const country = address?.addressCountry;
        const city = [address?.addressLocality, address?.addressRegion, typeof country === 'string' ? country : country?.name]
          .filter((part) => typeof part === 'string' && part.trim()).join(', ');
        return city ? [city] : [];
      });
      return {
        title: typeof posting.title === 'string' ? cleanText(posting.title) : null,
        company: typeof posting.hiringOrganization?.name === 'string' ? cleanText(posting.hiringOrganization.name) : null,
        location: cleanText(addresses.join(' / ')),
      };
    } catch { /* Malformed structured markup is common. */ }
  }
  return { title: null, company: null, location: null };
}

export function detectApplication(document: Document, fields: ScannedField[], platform: PlatformDetection): ApplicationDetection {
  const headings = [...document.querySelectorAll('h1,h2,[role="heading"]')].slice(0, 25);
  const headingEvidence = headings.some((heading) => applicationWords.test(authoredText(heading) ?? ''));
  const submitEvidence = [...document.querySelectorAll('button:not([type="button"]),input[type="submit"]')].slice(0, 35)
    .some((button) => applicationWords.test(authoredText(button) ?? attr(button, 'value') ?? ''));
  const visible = fields.filter((field) => field.visible);
  const contact = visible.filter((field) => field.type === 'email' || field.type === 'tel' ||
    /\b(?:first name|last name|full name|name|email|phone)\b/i.test(field.label ?? '')).length;
  const resume = visible.some((field) => field.type === 'file' && /\b(resume|résumé|cv|cover letter)\b/i.test(field.label ?? ''));
  const employment = visible.some((field) => /\b(sponsorship|work authori[sz]ation|employ(?:er|ment)|work experience|education|salary)\b/i.test(field.label ?? ''));
  const signals = Number(headingEvidence) * 2 + Number(submitEvidence) * 2 + Number(contact >= 2) +
    Number(resume) * 2 + Number(employment) * 2 + Number(platform.id !== 'generic');
  const explicit = headingEvidence || submitEvidence || resume || employment;
  const page = new URL(document.URL);
  const screening = platform.id === 'smartrecruiters' && page.origin === 'https://jobs.smartrecruiters.com' &&
    /^\/oneclick-ui\/company\/[^/]+\/publication\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/screening\/?$/i.test(page.pathname) &&
    visible.filter(({ type, interactable, labelSource }) => type === 'textarea' && interactable &&
      labelSource !== 'attribute' && labelSource !== 'unknown').length >= 2;
  const status = screening || visible.length >= 2 && explicit && signals >= 4 ? 'detected' :
    (explicit && (visible.length > 0 || headingEvidence) ? 'possible' : 'none');
  const confidence = status === 'detected' ? 'high' : status === 'possible' ? 'medium' : 'low';
  const url = applicationUrl(document);
  const structured = jobPosting(document);
  const greenhouse = platform.id === 'greenhouse';
  const titleMarker = document.querySelector('[data-job-title],[itemprop="title"][data-job-posting],[data-automation-id="jobPostingHeader"]' +
    (greenhouse ? ',#header .app-title,.job__title h1' : ''));
  const companyMarker = document.querySelector('[data-company-name],[itemprop="hiringOrganization"] [itemprop="name"]' +
    (greenhouse ? ',#header .company-name' : ''));
  const locationMarker = greenhouse ? document.querySelector('#header .location,.job__location') : null;
  return {
    status, confidence, title: structured.title ?? authoredText(titleMarker), company: structured.company ?? authoredText(companyMarker), url,
    location: structured.location ?? authoredText(locationMarker),
  };
}
