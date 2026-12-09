import type { FillOperation } from '../../models/execution';
import { attr, authoredText, editableText, parentOf, references, rootOf } from '../scanner/DOM';
import { createLabelExtractor } from '../scanner/LabelExtractor';
import { optionLabel, optionSignature } from '../scanner/OptionIdentity';
import { ControlError, isInteractable, manualOnly, type LiveField } from './ElementResolver';
import { until, wait } from './Waiting';
import { isMultiline, normalizeMultiline, validateFreeText } from '../classification/FreeText';
import { multilineConstraints } from '../scanner/MetadataExtractor';
import { professionalUrlForLabel, professionalUrlWarning } from '../classification/ProfessionalUrl';
import { isPlaceholderOption } from '../scanner/Dropdown';

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type State = string | { checked: boolean; indeterminate: boolean } | string[];
export interface Handler {
  read(): State;
  desired: State;
  matches(state: State): boolean;
  populated(state: State): boolean;
  apply(signal: AbortSignal): void | Promise<void>;
  restore?(state: State, signal: AbortSignal): void | Promise<void>;
  valid(): boolean;
  labels?(): string[];
  additive?: boolean;
  partial?(): boolean;
  canRestore?(state: State): boolean;
}
export type HandlerFactory = (field: LiveField, original: LiveField, operation: FillOperation, deadline: number) => Handler | null;
export const sameState = (left: State, right: State) => JSON.stringify(left) === JSON.stringify(right);
export const realm = (element: Element) => element.ownerDocument.defaultView as (Window & typeof globalThis) | null;

export function setNative(element: Element, property: 'value' | 'checked' | 'indeterminate' | 'selected' | 'selectedIndex', value: string | number | boolean) {
  const view = realm(element);
  const constructors = { input: view?.HTMLInputElement, textarea: view?.HTMLTextAreaElement,
    select: view?.HTMLSelectElement, option: view?.HTMLOptionElement };
  const constructor = constructors[element.localName as keyof typeof constructors];
  const setter = constructor && Object.getOwnPropertyDescriptor(constructor.prototype, property)?.set;
  if (!setter) throw new ControlError('UNSUPPORTED');
  setter.call(element, value);
}

export function notify(element: Element) {
  const EventType = realm(element)?.Event;
  if (!EventType) throw new ControlError('TARGET_NOT_FOUND');
  element.dispatchEvent(new EventType('input', { bubbles: true, composed: true }));
  if (element.isConnected) element.dispatchEvent(new EventType('change', { bubbles: true }));
}

export const liveValid = (element: Element) => element.getAttribute('aria-invalid') !== 'true' &&
  !references(element, 'aria-errormessage').some((error) => error.getClientRects().length &&
    !error.closest('[hidden],[aria-hidden="true"]') && Boolean(authoredText(error))) &&
  (!element.matches('input,select,textarea') || (element as Control).validity.valid);

const textKinds = new Set(['SET_TEXT', 'SET_TEXTAREA', 'SET_CONTENTEDITABLE', 'SET_NUMBER', 'SET_DATE']);
export const textHandler: HandlerFactory = ({ element, field }, _original, operation) => {
  if (!textKinds.has(operation.kind)) return null;
  if (!isInteractable(element)) throw new ControlError('TARGET_NOT_INTERACTABLE');
  if (operation.value.type !== 'text') throw new ControlError('UNSUPPORTED');
  const multiline = isMultiline(field);
  const desired = multiline ? normalizeMultiline(operation.value.text) : operation.value.text;
  const input = element as HTMLInputElement;
  const editable = element as HTMLElement;
  const isEditor = operation.kind === 'SET_CONTENTEDITABLE';
  if (isEditor) {
    if (!editable.isContentEditable || editable.querySelector(':scope > :not(br)')) throw new ControlError('UNSUPPORTED');
  } else if (operation.kind === 'SET_TEXTAREA' ? element.localName !== 'textarea' :
    element.localName !== 'input' || !(operation.kind === 'SET_NUMBER' ? input.type === 'number' :
      operation.kind === 'SET_DATE' ? ['date', 'month', 'time'].includes(input.type) : ['text', 'search', 'email', 'tel', 'url'].includes(input.type))) {
    throw new ControlError('UNSUPPORTED');
  }
  const read = () => {
    if (!isEditor) return input.value;
    return multiline ? editableText(editable) : (editable.innerText ?? editable.textContent ?? '').replace(/\r\n/g, '\n');
  };
  const linkSemantic = professionalUrlForLabel(field.label);
  const invalidLink = (value: string) => value !== '' && linkSemantic &&
    professionalUrlWarning(value.trim(), linkSemantic, element.ownerDocument.URL);
  function restore(value: State) {
    if (typeof value !== 'string' || !isInteractable(element)) throw new ControlError('TARGET_NOT_INTERACTABLE');
    if (isEditor) editable.innerText = value;
    else setNative(element, 'value', value);
    notify(element);
  }
  function apply() {
    if (invalidLink(desired)) throw new ControlError('VALIDATION_FAILED');
    if (multiline) {
      const labels = createLabelExtractor()(element);
      if (manualOnly({ ...field, ...labels, placeholder: attr(element, 'placeholder', Infinity) })) {
        throw new ControlError('SKIPPED_REVIEW_REQUIRED');
      }
      if ((desired === '' && (!operation.overwrite || field.required || element.matches('[required],[aria-required="true"]'))) ||
        (desired !== '' && validateFreeText(desired, multilineConstraints(element, labels)))) throw new ControlError('VALIDATION_FAILED');
    }
    if (!isEditor) {
      const probe = input.cloneNode(false) as HTMLInputElement;
      setNative(probe, 'value', desired);
      const rawMax = input.getAttribute('maxlength');
      const rawMin = input.getAttribute('minlength');
      if (probe.value !== desired || !probe.validity.valid ||
        (rawMax && /^\d+$/.test(rawMax) && desired.length > Number(rawMax)) ||
        (rawMin && /^\d+$/.test(rawMin) && desired.length > 0 && desired.length < Number(rawMin))) {
        throw new ControlError('VALIDATION_FAILED');
      }
    }
    restore(desired);
  }
  return { read, desired, apply, restore, valid: () => liveValid(element) && !invalidLink(read()), populated: (value) => value !== '',
    matches: (value) => {
      if (typeof value !== 'string') return false;
      if (value === desired) return true;
      if (field.type === 'tel') return value.replace(/[\s().-]/g, '') === desired.replace(/[\s().-]/g, '');
      return field.type === 'number' && value !== '' && desired !== '' && Number(value) === Number(desired);
    },
  };
};

function checked(node: Element) {
  return node.localName === 'input' ? (node as HTMLInputElement).checked : node.getAttribute('aria-checked') === 'true';
}
function canClickChoice(node: Element) {
  if (node.matches(':disabled,[aria-disabled="true"]') || node.closest('[aria-disabled="true"],[inert],a[href]')) return false;
  if (isInteractable(node)) return true;
  return node.matches('input[type="radio"],input[type="checkbox"]') &&
    [...(node as HTMLInputElement).labels ?? []].some(isInteractable);
}
export function safeClick(node: Element) {
  if (!node.isConnected || node.matches(':disabled,input:not([type="checkbox"]):not([type="radio"])')) {
    throw new ControlError('UNSUPPORTED');
  }
  for (let element: Element | null = node; element; element = parentOf(element)) {
    if (element.matches('a[href],nav,[role="navigation"],[inert],[aria-disabled="true"],input:is([type="submit"],[type="reset"],[type="image"])') ||
      (element.localName === 'button' && (element as HTMLButtonElement).form && (element as HTMLButtonElement).type !== 'button')) {
      throw new ControlError('UNSUPPORTED');
    }
  }
  const click = (node as HTMLElement).click;
  if (typeof click !== 'function') throw new ControlError('UNSUPPORTED');
  click.call(node);
}
function setChecked(node: Element, desired: boolean) {
  if (checked(node) === desired) return;
  if (!canClickChoice(node)) throw new ControlError('TARGET_NOT_INTERACTABLE');
  safeClick(node);
}
function safeChoice(field: LiveField, node: Element) {
  const label = createLabelExtractor()(node).label;
  if (manualOnly(field.field, [label, attr(node, 'name'), attr(node, 'value')].join(' '))) throw new ControlError('SKIPPED_REVIEW_REQUIRED');
}

const checkboxHandler: HandlerFactory = (live, _original, operation) => {
  const node = live.element;
  if (operation.kind !== 'SET_CHECKBOX' || operation.value.type !== 'checked') return null;
  if (!node.matches('input[type="checkbox"],[role="checkbox"]')) throw new ControlError('UNSUPPORTED');
  if (!canClickChoice(node)) throw new ControlError('TARGET_NOT_INTERACTABLE');
  safeChoice(live, node);
  const read = () => ({ checked: checked(node),
    indeterminate: node.localName === 'input' ? (node as HTMLInputElement).indeterminate : node.getAttribute('aria-checked') === 'mixed' });
  const desired = { checked: operation.value.checked, indeterminate: false };
  function apply() {
    if (read().indeterminate && node.localName === 'input' && checked(node) === desired.checked) {
      setNative(node, 'indeterminate', false);
      notify(node);
    } else setChecked(node, desired.checked);
  }
  function restore(state: State) {
    if (typeof state !== 'object' || Array.isArray(state)) throw new ControlError('UNSUPPORTED');
    if (!canClickChoice(node)) throw new ControlError('TARGET_NOT_INTERACTABLE');
    setChecked(node, state.checked);
    if (node.localName === 'input' && read().indeterminate !== state.indeterminate) setNative(node, 'indeterminate', state.indeterminate);
  }
  return { read, desired, apply, restore, valid: () => liveValid(node),
    matches: (state) => sameState(state, desired),
    populated: (state) => typeof state === 'object' && !Array.isArray(state) && (state.checked || state.indeterminate) };
};

type ChoiceState = { node: Element; index: number; signature: string };
const choiceHandler: HandlerFactory = (live, original, operation) => {
  if (!['SELECT_OPTION', 'SELECT_RADIO', 'SELECT_MULTIPLE', 'SET_CHECKBOX'].includes(operation.kind) || operation.value.type !== 'options') return null;
  const { element } = live;
  const select = element.localName === 'select' ? element as HTMLSelectElement : null;
  const listbox = element.matches('[role="listbox"]') ? element : null;
  const nativeRadio = live.field.type === 'radio' && live.optionElements.every((node) => node.matches('input[type="radio"]'));
  const group = live.field.type === 'radio' || live.field.type === 'checkbox';
  if (!select && !listbox && !group) return null;
  if (select && !isInteractable(select) || listbox && !isInteractable(listbox)) throw new ControlError('TARGET_NOT_INTERACTABLE');
  if (select && (select.multiple ? operation.kind !== 'SELECT_MULTIPLE' : operation.kind !== 'SELECT_OPTION') ||
    live.field.type === 'radio' && operation.kind !== 'SELECT_RADIO' ||
    live.field.type === 'checkbox' && operation.kind !== 'SET_CHECKBOX') throw new ControlError('UNSUPPORTED');
  const nodes = select ? [...select.options] : listbox ? [...listbox.querySelectorAll('[role="option"]')] : live.optionElements;
  if (!nodes.length || nodes.length > 320) throw new ControlError('OPTION_NOT_FOUND');
  if (nativeRadio) {
    const target = nodes[0] as HTMLInputElement;
    const members = [...rootOf(target).querySelectorAll<HTMLInputElement>('input[type="radio"]')]
      .filter((node) => node.name === target.name && node.form === target.form);
    if (!target.name || members.some((node) => !nodes.includes(node))) throw new ControlError('AMBIGUOUS_TARGET');
  }
  for (const node of nodes) {
    if (!node.isConnected || (group && live.groupContainer && !live.groupContainer.contains(node))) throw new ControlError('STALE_PLAN');
    if (group) safeChoice(live, node);
  }
  const byKey = new Map<string, ChoiceState[]>();
  for (const [index, node] of nodes.entries()) {
    const signature = optionSignature(node);
    const entries = byKey.get(signature) ?? [];
    entries.push({ node, index, signature });
    byKey.set(signature, entries);
  }
  const keys = operation.value.ids.map((id) => {
    const index = original.field.options.findIndex((option) => option.id === id);
    const option = original.field.options[index];
    const originalNode = original.optionElements[index];
    if (!option || !originalNode || option.disabled) throw new ControlError('OPTION_NOT_FOUND');
    const key = original.optionSignatures[index];
    const matched = key ? byKey.get(key) : undefined;
    if (matched && matched.length > 1) throw new ControlError('AMBIGUOUS_TARGET');
    const node = matched?.[0]?.node;
    if (!key || !node || node.matches(':disabled,[aria-disabled="true"]') || node.closest('optgroup[disabled]') ||
      (select && isPlaceholderOption(node, optionLabel(node))) || operation.kind !== 'SET_CHECKBOX' && manualOnly(live.field, optionLabel(node) ?? '')) throw new ControlError('OPTION_NOT_FOUND');
    return key;
  });
  const additive = Boolean((select?.multiple || listbox && live.field.dropdown?.multiple) && !operation.overwrite);
  if (additive) for (const [index, item] of original.field.options.entries()) {
    const signature = original.optionSignatures[index];
    if (signature && !item.placeholder && original.field.selectedOptionIds.includes(item.id) && !keys.includes(signature)) keys.push(signature);
  }
  keys.sort();
  if ((operation.kind === 'SELECT_OPTION' || operation.kind === 'SELECT_RADIO') && keys.length !== 1) throw new ControlError('OPTION_NOT_FOUND');
  const selected = (node: Element) => select ? (node as HTMLOptionElement).selected :
    listbox ? node.getAttribute('aria-selected') === 'true' : checked(node);
  const read = () => nodes.filter(selected).map((node) => optionSignature(node)).sort();
  const matches = (state: State) => Array.isArray(state) && (live.field.type === 'checkbox'
    ? keys.every((key) => state.includes(key)) : sameState(state, keys));
  function write(state: State, restore = false) {
    if (!Array.isArray(state)) throw new ControlError('UNSUPPORTED');
    const next = state.map((key) => {
      const entries = byKey.get(key);
      if (entries?.length !== 1) throw new ControlError('AMBIGUOUS_TARGET');
      return entries[0]!;
    });
    if (select) {
      if (!isInteractable(select) || next.some(({ node }) => node.matches(':disabled,[aria-disabled="true"]') &&
        !(restore && isPlaceholderOption(node, optionLabel(node))) && !(additive && (node as HTMLOptionElement).selected))) throw new ControlError('TARGET_NOT_INTERACTABLE');
      if (select.multiple) for (const option of select.options) {
        const wanted = next.some(({ node }) => node === option);
        if (wanted !== option.selected) setNative(option, 'selected', wanted);
      }
      else setNative(select, 'selectedIndex', next[0]?.index ?? -1);
      notify(select);
    } else if (live.field.type === 'checkbox') {
      if (restore) for (const node of nodes) setChecked(node, next.some((item) => item.node === node));
      else for (const { node } of next) setChecked(node, true);
    } else if (listbox && live.field.dropdown?.multiple) {
      for (const node of nodes) {
        if (selected(node) === next.some((choice) => choice.node === node)) continue;
        if (!canClickChoice(node)) throw new ControlError('TARGET_NOT_INTERACTABLE');
        safeClick(node);
      }
    } else if (next[0]) {
      if (!selected(next[0].node)) {
        if (!canClickChoice(next[0].node)) throw new ControlError('TARGET_NOT_INTERACTABLE');
        safeClick(next[0].node);
      }
    } else if (restore && nativeRadio) {
      for (const node of nodes.filter(selected)) {
        setNative(node, 'checked', false);
        notify(node);
      }
    } else throw new ControlError('UNSUPPORTED');
  }
  return {
    read, desired: keys, matches, apply: () => write(keys), valid: () => liveValid(element) && nodes.every((node) => node.getAttribute('aria-invalid') !== 'true'),
    additive, partial: () => operation.value.type === 'options' && operation.value.partial === true,
    labels: select || listbox ? () => nodes.filter((node) => selected(node) && !isPlaceholderOption(node, optionLabel(node)))
      .map((node) => optionLabel(node) ?? '') : undefined,
    populated: (state) => Array.isArray(state) && state.some((key) => {
      const node = byKey.get(key)?.[0]?.node;
      return node && (!select || !isPlaceholderOption(node, optionLabel(node)));
    }),
    restore: listbox && !live.field.dropdown?.multiple || (!select && live.field.type === 'radio' && !nativeRadio && !read().length) ?
      undefined : (state) => write(state, true),
  };
};

export const nativeHandlers: readonly HandlerFactory[] = [textHandler, checkboxHandler, choiceHandler];

export async function verifyHandler(resolve: () => Handler, deadline: number, signal: AbortSignal, matches?: (state: State) => boolean) {
  let consecutive = 0;
  // Two observations in separate tasks allow controlled inputs to commit or revert.
  await wait(Math.min(20, Math.max(0, deadline - performance.now())), signal);
  return until(() => {
    try {
      const handler = resolve();
      if ((matches ?? handler.matches)(handler.read())) {
        if (++consecutive < 2) return null;
        return handler.valid() || matches ? 'verified' as const : 'invalid' as const;
      }
    } catch (error) {
      if (error instanceof ControlError && ['STALE_PLAN', 'AMBIGUOUS_TARGET'].includes(error.status)) throw error;
    }
    consecutive = 0;
    return null;
  }, deadline, signal);
}
