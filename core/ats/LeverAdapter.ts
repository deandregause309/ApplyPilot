import type { AdapterField } from '../../models/ats';
import type { ScannedField } from '../../models/field';
import type { SemanticField } from '../classification/SemanticFieldRegistry';
import { normalizeText } from '../classification/TextNormalizer';
import { createCustomCombobox } from '../execution/CustomCombobox';
import { ControlError } from '../execution/ElementResolver';
import { attr, authoredText, references } from '../scanner/DOM';
import { detectLever } from './LeverDetection';
import type { ATSAdapter } from './ATSAdapter';
import { matchLocation } from '../classification/LocationMatcher';
import { hasLeverLocationSelection, leverLocationWidget, structuredLeverLocation } from './LeverLocation';

const standardFields: Record<string, SemanticField> = {
  name: 'FULL_NAME', first_name: 'FIRST_NAME', last_name: 'LAST_NAME', preferred_name: 'PREFERRED_NAME',
  email: 'EMAIL', phone: 'PHONE', org: 'CURRENT_COMPANY', title: 'CURRENT_TITLE',
  location: 'CURRENT_LOCATION', resume: 'RESUME', comments: 'ADDITIONAL_INFORMATION',
  'urls[linkedin]': 'LINKEDIN_URL', 'urls[github]': 'GITHUB_URL', 'urls[gitlab]': 'GITLAB_URL',
  'urls[portfolio]': 'PORTFOLIO_URL', 'urls[website]': 'PERSONAL_WEBSITE_URL',
  'urls[blog]': 'PROFESSIONAL_BLOG_URL', 'urls[other]': 'OTHER_PROFESSIONAL_URL',
};

function fieldHint(field: ScannedField): SemanticField | undefined {
  if (field.adapter?.id !== 'lever' || field.adapter.custom) return undefined;
  const key = field.name?.toLowerCase() ?? '';
  if (!Object.hasOwn(standardFields, key)) return undefined;
  const meaning = standardFields[key];
  const wording = normalizeText(field.question ?? field.label ?? field.accessibleName);
  if (meaning === 'CURRENT_COMPANY' && /\b(previous|former|recent|prior|desired|applying to|prospective)\b/.test(wording)) return undefined;
  if (meaning === 'CURRENT_LOCATION' && /\b(desired|preferred|relocat\w*|applying (?:for|to)|office)\b/.test(wording)) return undefined;
  if (key.startsWith('urls[') && (wording.match(/\b(linkedin|github|gitlab|portfolio|blog)\b/g)?.length ?? 0) > 1) return undefined;
  return meaning;
}

function accessibleLocation(element: Element) {
  return element.matches('input[role="combobox"],[role="combobox"] input') &&
    Boolean(element.getAttribute('aria-controls') || element.getAttribute('aria-owns'));
}

const location = createCustomCombobox({ query: (answer) => answer.split(',')[0]?.trim() ?? answer, match: matchLocation });

function documentGroup(element: Element) {
  const group = element.closest('.application-question');
  return element.matches('input[type="file"]') && group?.querySelectorAll('input[type="file"]').length === 1 &&
    group.querySelector('.application-label') ? group : null;
}

export const leverAdapter: ATSAdapter = {
  id: 'lever', version: '1.0.0',
  capabilities: ['form-discovery', 'field-evidence', 'option-matching', 'execution-handlers', 'dynamic-forms', 'validation', 'readiness'],
  detect: detectLever,
  classificationHint: fieldHint,
  documentGroup,
  sectionFor(element) {
    const card = element.closest('.additional-cards,.eeo-section');
    const label = card && authoredText(card.querySelector(':scope > :is(h4,[data-qa="card-name"])'));
    return card && label ? { element: card, label } : null;
  },
  matchOptions: (field, answer) => {
    if (field.adapter?.id !== 'lever' || field.adapter.control !== 'search-location' || typeof answer !== 'string') return null;
    const id = matchLocation(field.options, answer);
    return id ? { ids: [id], confidence: 1, reason: null } :
      { ids: [], confidence: null, reason: 'No unique location option matches the approved location.' };
  },
  enhanceField(field, candidate) {
    const { element, backing } = candidate;
    const control = backing ?? element;
    const data: Extract<AdapterField, { id: 'lever' }> = { id: 'lever' };
    field.adapter = data;
    const key = field.name?.toLowerCase() ?? '';
    const custom = /^(?:cards|questions)\[/.test(key) || Boolean(element.closest('[data-question],.application-question'));
    if (custom && !Object.hasOwn(standardFields, key)) data.custom = true;
    const wording = normalizeText([field.question, field.label, field.accessibleName, field.section].join(' '));
    const currentLocation = fieldHint(field) === 'CURRENT_LOCATION' || [field.label, field.question, field.accessibleName]
      .some((label) => normalizeText(label) === 'current location');
    const widget = currentLocation ? leverLocationWidget(element) : null;
    if (widget) {
      field.type = 'combobox';
      field.optionsStatus = 'deferred';
      data.control = 'search-location';
      if (field.hasValue && !hasLeverLocationSelection(widget)) data.invalid = true;
    } else if (currentLocation && field.type === 'combobox' && accessibleLocation(element)) data.control = 'search-location';
    if (currentLocation && !data.control && control.matches('[aria-autocomplete]:not([aria-autocomplete="none"]),input[list],.location-input')) {
      data.manual = true;
      field.warnings.push('This location suggestion control requires manual selection on the website.');
    }
    const protectedContext = element.closest('.eeo-section,.eeo-questions,[data-eeo]') || /^eeo\[/.test(key) ||
      /\b(?:pronouns|equal employment opportunity|self identification|demographics|privacy policy|data processing|background check|legal declaration|electronic signature|verify your identity|can contact me|confirm that all information|confirmation of information provided|authorize sharing)\b/.test(wording);
    if (protectedContext || field.options.some(({ label }) =>
      /\b(?:i agree|i consent|i hereby|can contact me|authorize sharing|decline to self identify)\b/.test(normalizeText(label)))) data.manual = true;
    if (field.type === 'file') {
      const label = normalizeText([field.label, field.question].join(' '));
      const wrapper = documentGroup(control) ?? element.closest('[data-question]');
      if (wrapper?.querySelector('.application-label .required') || /[*✱]\s*$/.test(authoredText(wrapper?.querySelector('.application-label') ?? null) ?? '')) {
        field.required = true;
      }
      const limit = authoredText(wrapper?.querySelector('.resume-upload-oversize') ?? null);
      const megabytes = /\bmaximum upload size of (\d+)\s*MB\b/i.exec(limit ?? '')?.[1];
      const max = Number(attr(control, 'data-max-file-size') ?? (wrapper && attr(wrapper, 'data-max-file-size')) ??
        (megabytes ? Number(megabytes) * 1_000_000 : null));
      data.document = {
        category: /\bcover letter\b/.test(label) ? 'cover-letter' :
          key === 'resume' || /\b(resume|cv)\b/.test(label) ? 'resume' : 'attachment',
        attached: field.hasValue,
        ...(Number.isSafeInteger(max) && max > 0 ? { maxBytes: max } : {}),
      };
    }
    if (field.visible && [element, control].some((node) => node.getAttribute('aria-invalid') === 'true' ||
      Boolean(field.hasValue && 'validity' in node && !(node as HTMLInputElement).validity?.valid) ||
      references(node, 'aria-errormessage').some((error) => error.getClientRects?.().length && authoredText(error)))) data.invalid = true;
  },
  handlers: [{ id: 'lever-location', create(live, original, operation, deadline) {
    if (original.field.adapter?.id !== 'lever' || original.field.adapter.control !== 'search-location' ||
      operation.kind !== 'SELECT_CUSTOM_OPTION') return null;
    if (live.field.adapter?.id !== 'lever') throw new ControlError('STALE_PLAN');
    const structured = structuredLeverLocation(live, original, operation, deadline);
    if (structured) return structured;
    if (!accessibleLocation(live.element)) throw new ControlError('STALE_PLAN');
    return location(live, original, operation, deadline);
  } }],
};
