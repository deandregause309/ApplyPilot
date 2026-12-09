import type { DropdownMetadata } from '../../models/field';
import { attr, authoredText, references } from './DOM';

export const searchInputSelector = 'input:not([type]):not([readonly]),input[type="text"]:not([readonly]),input[type="search"]:not([readonly])';
export const dropdownTrigger = '[role="combobox"],button[aria-haspopup="listbox"][aria-expanded],[role="button"][aria-haspopup="listbox"][aria-expanded]';
export const classSuffixSelector = (suffix: string) => `[class$="${suffix}"],[class*="${suffix} "]`;
export const protectedDropdown = (wording: string) =>
  /\b(?:citizenship|nationality|national origin|ethnicity|gender|pronouns|veteran|disability|work authori[sz]ation|authori[sz]ed to work|right to work|eligible to work|permission to work|visa|sponsor(?:ship|ed)?|identification number|identity verification|security clearance|criminal record|minimum age|at least 1[68])\b/i.test(wording);
export const placeholderLabel = (label: string | null) => /^(?:(?:please\s+)?(?:select|choose|pick)(?:\s|$)|no (?:selection|option selected)$)/iu
  .test((label ?? '').trim());

export function isPlaceholderOption(node: Element, label: string | null) {
  return node.hasAttribute('data-placeholder') || placeholderLabel(label) ||
    node.localName === 'option' && (node.getAttribute('value') === '' || !label && !(node as HTMLOptionElement).value);
}

// React Select exposes generated IDs and documented classNamePrefix hooks in the DOM.
export function reactSelectScope(element: Element) {
  if (!element.matches('input[role="combobox"]')) return null;
  const recognized = /^react-select-.+-input$/.test(element.id);
  const wrapper = element.closest(`${classSuffixSelector('__input-container')},${classSuffixSelector('-Input')}`) ?? element.parentElement;
  const scope = wrapper?.parentElement;
  if (!scope || (!recognized && !Array.from(scope.classList).some((name) => name.endsWith('__value-container')))) return null;
  return scope.querySelectorAll('[role="combobox"]').length === 1 ? scope : null;
}

export function selectionScope(element: Element) {
  const explicit = element.closest('[data-dropdown],[data-combobox]');
  if (explicit && [...explicit.querySelectorAll(dropdownTrigger)].filter((node) => node !== element).length === 0) return explicit;
  return reactSelectScope(element) ?? element;
}

const genericSelection = '[data-selected-label],[data-selected-value]';
const reactMultiLabels = ['__multi-value__label', '-multiValueLabel'].map(classSuffixSelector).join(',');
const reactSelection = ['__single-value', '-singleValue'].map(classSuffixSelector).join(',') + ',' + reactMultiLabels;
export function committedLabels(element: Element) {
  const scope = selectionScope(element);
  const selectionMarker = reactSelectScope(element) ? `${genericSelection},${reactSelection}` : genericSelection;
  const marker = (...nodes: Element[]) => nodes.flatMap((node) => {
    if (node.closest('[role="listbox"]')) return [];
    const label = attr(node, 'data-selected-label') ?? authoredText(node) ?? attr(node, 'data-selected-value');
    return label && !placeholderLabel(label) ? [label] : [];
  });
  const values = marker(...(scope.matches(selectionMarker) ? [scope] : []), ...Array.from(scope.querySelectorAll(selectionMarker)).slice(0, 24));
  if (values.length) return values;
  const aria = attr(element, 'aria-valuetext');
  if (aria && !placeholderLabel(aria)) return [aria];
  return [];
}

export function describeDropdown(element: Element, fieldOptions: Element[]): DropdownMetadata | undefined {
  const native = element.localName === 'select';
  const standalone = element.getAttribute('role') === 'listbox';
  const custom = element.matches(dropdownTrigger);
  const datalist = element.matches('input[list]') && !custom;
  if (!native && !standalone && !custom && !datalist) return;
  const links = [...references(element, 'aria-controls'), ...references(element, 'aria-owns')];
  const react = custom && reactSelectScope(element);
  const scope = react || selectionScope(element);
  const multiple = native ? (element as HTMLSelectElement).multiple :
    [element, scope, ...links].some((item) => item.getAttribute('aria-multiselectable') === 'true' || item.hasAttribute('data-multiselect')) ||
    Boolean(react && Array.from(react.classList).some((name) => name.endsWith('__value-container--is-multi')) ||
      react && react.querySelector(reactMultiLabels));
  const editable = custom && (element.matches(searchInputSelector) ||
    element.querySelectorAll(searchInputSelector).length === 1 || Boolean(react));
  const autocomplete = Boolean(datalist || editable && /^(list|both|inline)$/i.test(element.getAttribute('aria-autocomplete') ?? ''));
  const available = native || standalone || fieldOptions.length > 0 || custom &&
    (Boolean(react) || links.length > 0 || element.hasAttribute('aria-controls') || element.hasAttribute('aria-owns') ||
      element.hasAttribute('aria-expanded') || Boolean(element.querySelector('[role="listbox"]')));
  const select = element as HTMLSelectElement;
  const selected = native ? Array.from(select.selectedOptions ?? []).flatMap((node) => {
    const label = node.label?.trim() || authoredText(node);
    return label && !isPlaceholderOption(node, label) ? [label.slice(0, 180)] : [];
  }) : standalone ? fieldOptions.filter((node) => node.getAttribute('aria-selected') === 'true')
    .flatMap((node) => authoredText(node) ?? []) : committedLabels(element);
  return { kind: datalist || !available ? 'unknown' : native ? multiple ? 'native-multiple' : 'native' :
    react ? 'react-select' : standalone ? 'listbox' : autocomplete ? 'autocomplete' : editable ? 'searchable' :
      element.getAttribute('role') === 'combobox' ? 'aria-combobox' : 'custom',
  multiple, searchable: Boolean(editable), autocomplete, expanded: element.getAttribute('aria-expanded') === 'true',
  selected: selected.slice(0, 24) };
}
