import type { FieldType, ScannedField, Visibility } from '../../models/field';
import { maxFields } from '../../models/scanner';
import { unrelatedForm } from '../detection/ApplicationDetector';
import { attr, authoredText, multilineControl, references, rootOf } from './DOM';
import { traverse, type WalkRoot } from './DOMTraverser';
import { formFor } from './SectionDetector';
import { dropdownTrigger } from './Dropdown';

type Detection = { element: Element; type: FieldType; source: ScannedField['source']; backing?: Element };
const supportedInputs = new Set(['text', 'email', 'tel', 'number', 'url', 'date', 'month', 'time', 'search', 'radio', 'checkbox', 'file']);
const customRoles: Partial<Record<string, FieldType>> = {
  combobox: 'combobox', listbox: 'listbox', textbox: 'text', spinbutton: 'number', radio: 'radio',
  checkbox: 'checkbox', radiogroup: 'radio', switch: 'unsupported', slider: 'unsupported',
};

const sensitive = /(?:^|[\s._:[\]()-])(?:password|passwd|pwd|passcode|otp|csrf|xsrf|nonce|captcha|token|session|auth|secret|honeypot|creditcard|cardnumber)(?:$|[\s._:[\]()-]|token)/i;
export function excludedElement(element: Element) {
  const hints = ['name', 'id', 'autocomplete', 'aria-label'].map((name) => attr(element, name)?.replace(/([a-z])([A-Z])/g, '$1 $2'));
  return hints.some((hint) => hint && (sensitive.test(hint) || /\bone-time-code\b|\bcc-\w+/i.test(hint))) ||
    Boolean(element.closest('[data-applypilot-ui],[role="search"],nav,header[role="banner"],.g-recaptcha,.h-captcha,.cf-turnstile,#captcha,[data-sitekey]'));
}

export function detectField(element: Element): Detection | null {
  if (!element.matches('input,select,textarea,button,label[for],[contenteditable],[role]')) return null;
  if (excludedElement(element)) return null;
  const tag = element.localName;
  const role = attr(element, 'role')?.split(' ')[0];
  if (tag === 'input') {
    const input = element as HTMLInputElement;
    const type = input.type ?? 'text';
    if (['hidden', 'password', 'button', 'submit', 'reset', 'image'].includes(type)) return null;
    if (role === 'combobox' && type !== 'file' || (type === 'text' || type === 'search') && element.hasAttribute('list')) {
      return { element, type: 'combobox', source: role === 'combobox' ? 'aria' : 'native' };
    }
    if (type === 'text' && element.getAttribute('aria-haspopup') === 'dialog' &&
      references(element, 'aria-controls').some((control) => control.matches('[role="dialog"]') && control.querySelector('[role="grid"]'))) {
      return { element, type: 'date', source: 'heuristic' };
    }
    if (supportedInputs.has(type)) return { element, type: type as FieldType, source: 'native' };
    return { element, type: 'unsupported', source: 'native' };
  }
  if (tag === 'textarea') return { element, type: 'textarea', source: 'native' };
  if (tag === 'select') return { element, type: element.hasAttribute('multiple') ? 'multiselect' : 'select', source: 'native' };
  if (tag === 'button' && element.matches('[type="submit"],[type="reset"]')) return null;
  if (element.matches(dropdownTrigger)) return { element, type: 'combobox', source: 'aria' };
  if (element.matches(multilineControl)) {
    const plain = element.matches('[contenteditable="plaintext-only"],[contenteditable="true"],[contenteditable=""]') &&
      !element.parentElement?.closest('[contenteditable]:not([contenteditable="false"])') &&
      !element.querySelector(':scope > :not(br)');
    return { element, type: plain ? 'editable' : 'unsupported', source: role === 'textbox' ? 'aria' : 'editable' };
  }
  if (role && customRoles[role]) return { element, type: customRoles[role], source: 'aria' };
  if (element.matches('[contenteditable]:not([contenteditable="false"])') &&
      !element.parentElement?.closest('[contenteditable]:not([contenteditable="false"])') &&
      (element.closest('form,[role="form"]') || element.hasAttribute('aria-label') || element.hasAttribute('aria-labelledby'))) {
    return { element, type: 'editable', source: 'editable' };
  }
  if (element.matches('label[for],button[type="button"],[role="button"]')) {
    const controlled = references(element, 'aria-controls').filter((node) => node.matches('input[type="file"]'));
    const linked = tag === 'label' ? rootOf(element).getElementById(element.getAttribute('for') ?? '') :
      controlled.length === 1 ? controlled[0] : null;
    if (linked && linked.matches('input[type="file"]')) return { element, type: 'file', source: 'heuristic', backing: linked };
    if (tag !== 'label' && /\b(?:upload|attach|choose) (?:a |your )?(?:resume|résumé|cv|cover letter|file|document)\b/i.test(attr(element, 'aria-label') ?? authoredText(element, 80) ?? '')) {
      return { element, type: 'file', source: 'heuristic' };
    }
  }
  return null;
}

export type DetectedField = NonNullable<ReturnType<typeof detectField>>;

export interface FieldCandidate extends DetectedField { owner: WalkRoot; form: Element | null }

export function discoverFields(document: Document, idFor: (element: Element) => string, vision: (element: Element) => Visibility) {
  const candidates: FieldCandidate[] = [];
  const rejectedForms = new WeakMap<Element, boolean>();
  const controlledLists = new Set<Element>();
  const dom = traverse(document, idFor, (element, owner) => {
    if (candidates.length >= maxFields * 3) return;
    const field = detectField(element);
    if (!field) return;
    const form = formFor(element);
    if (form && !rejectedForms.has(form)) rejectedForms.set(form, unrelatedForm(form));
    if (form && rejectedForms.get(form)) return;
    if (field.type === 'combobox') {
      for (const list of [...references(element, 'aria-controls'), ...references(element, 'aria-owns')]) controlledLists.add(list);
    }
    candidates.push({ ...field, owner, form });
  });
  const byElement = new Map(candidates.map((candidate) => [candidate.element, candidate]));
  const represented = new Set<Element>();
  for (const candidate of candidates) {
    if (candidate.backing && !['hidden', 'backing'].includes(vision(candidate.element))) {
      if (['hidden', 'backing'].includes(vision(candidate.backing))) represented.add(candidate.backing);
      else represented.add(candidate.element);
    }
    if (candidate.type === 'file' && candidate.source === 'heuristic' && !candidate.backing) {
      const localFiles = candidate.element.parentElement?.querySelectorAll('input[type="file"]');
      const local = localFiles?.length === 1 ? localFiles[0] : null;
      if (local && byElement.has(local) && ['hidden', 'backing'].includes(vision(local))) {
        represented.add(local);
        candidate.backing = local;
      } else if (local && byElement.has(local)) represented.add(candidate.element);
    }
    if (candidate.type === 'combobox') {
      for (const child of candidate.element.querySelectorAll('input:not([type="hidden"]),select,[role="listbox"]')) {
        if (byElement.has(child)) {
          represented.add(child);
          if (child.matches('input,select') && !candidate.backing) candidate.backing = child;
        }
      }
    }
    if (candidate.source === 'aria' && candidate.element.matches('[role="checkbox"],[role="radio"],[role="textbox"],[role="spinbutton"]') &&
        !candidate.element.matches('input,textarea')) {
      const backing = [...candidate.element.querySelectorAll('input,textarea'), ...references(candidate.element, 'aria-controls')]
        .find((element) => byElement.get(element)?.type === candidate.type);
      if (backing) {
        represented.add(backing);
        candidate.backing = backing;
      }
    }
  }

  const usable = candidates.filter(({ element, type }) => !represented.has(element) &&
    !(type === 'listbox' && controlledLists.has(element)));
  return { candidates: usable, byElement, dom, candidateLimitReached: candidates.length === maxFields * 3 };
}
