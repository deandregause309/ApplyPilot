import type { FillOperation } from '../../models/execution';
import type { FieldOption } from '../../models/field';
import { matchLocation } from '../classification/LocationMatcher';
import { matchOptions } from '../classification/OptionMatcher';
import { cssString, rootOf, unique, authoredText } from '../scanner/DOM';
import { classSuffixSelector, committedLabels, dropdownTrigger, isPlaceholderOption, placeholderLabel, reactSelectScope, searchInputSelector, selectionScope } from '../scanner/Dropdown';
import { optionLabel, optionSignature } from '../scanner/OptionIdentity';
import { ControlError, isInteractable, manualOnly } from './ElementResolver';
import { liveValid, realm, safeClick, sameState, setNative, type HandlerFactory } from './NativeControls';
import { until, untilChanged } from './Waiting';

const popupSelector = '[role="listbox"]';
const marker = '\u0000unverified-input';
const maxOptions = 320;
const reactClear = classSuffixSelector('__clear-indicator');
function press(node: Element, key: string) {
  const KeyboardEvent = realm(node)?.KeyboardEvent;
  if (KeyboardEvent) node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
}
const visibleList = (node: Element) => Boolean(node.getClientRects().length) && isInteractable(node);

function linkedLists(control: Element) {
  const root = rootOf(control);
  const lists = new Set<Element>(control.querySelectorAll(popupSelector));
  const related = [control.getAttribute('aria-controls'), control.getAttribute('aria-owns')].join(' ').trim().split(/\s+/).filter(Boolean).slice(0, 12);
  if (reactSelectScope(control) && /-input$/.test(control.id)) related.push(control.id.replace(/-input$/, '-listbox'));
  for (const id of related) {
    const local = root.getElementById(id);
    const shared = root === control.ownerDocument ? local : control.ownerDocument.getElementById(id);
    if (local && shared && local !== shared) throw new ControlError('AMBIGUOUS_TARGET');
    const scope = local ?? shared;
    if (!scope) continue;
    if (!unique(rootOf(scope), '[id=' + cssString(id) + ']', scope)) throw new ControlError('AMBIGUOUS_TARGET');
    if (scope.matches(popupSelector)) lists.add(scope);
    else for (const node of scope.querySelectorAll(popupSelector)) lists.add(node);
  }
  return [...lists].filter(visibleList);
}

interface Evidence { clicked?: { label: string; before: string; query: string; typed: boolean }; expected?: string[]; partial?: boolean }
const evidence = new WeakMap<FillOperation, Evidence>();

export const observableDropdown: HandlerFactory = (live, original, operation, deadline) => {
  const { element, field } = live;
  const { value } = operation;
  if (operation.kind !== 'SELECT_CUSTOM_OPTION' || !element.matches(dropdownTrigger)) return null;
  if (value.type !== 'options' && value.type !== 'search') return null;
  const metadata = field.dropdown ?? original.field.dropdown;
  if (!metadata || metadata.kind === 'unknown' || manualOnly(field)) throw new ControlError('UNSUPPORTED');
  const multiple = metadata.multiple;
  const scope = selectionScope(element);
  const editable = element.matches(searchInputSelector) ? [element] : Array.from(scope.querySelectorAll(searchInputSelector)).filter(isInteractable);
  const search = editable.length === 1 ? editable[0] as HTMLInputElement : null;
  const isLocation = value.type === 'search' && metadata.autocomplete && ['CITY', 'CURRENT_LOCATION', 'PREFERRED_LOCATION'].includes(value.semantic);
  const intended = value.type === 'search' ? [...new Set([value.answer, ...value.additional ?? []])].map((answer) => ({ answer, signature: undefined })) :
    value.ids.map((id) => {
      const index = original.field.options.findIndex((item) => item.id === id);
      const option = original.field.options[index];
      if (!option?.label || option.disabled || option.placeholder) throw new ControlError('OPTION_NOT_FOUND');
      return { answer: option.label, signature: original.optionSignatures[index] };
    });
  if (!intended.length || intended.length > 8 || !multiple && intended.length !== 1) throw new ControlError('UNSUPPORTED');
  if (isLocation && intended.some(({ answer }) => !answer.includes(','))) throw new ControlError('OPTION_NOT_FOUND');
  const record = evidence.get(operation) ?? {};
  evidence.set(operation, record);
  const document = element.ownerDocument;
  const address = document.URL;
  const boundary = document.defaultView?.frameElement as HTMLIFrameElement | null | undefined;
  const active = () => element.isConnected && document.URL === address && document.visibilityState !== 'hidden' &&
    (!boundary || boundary.isConnected && boundary.contentDocument === document);
  const expanded = () => element.getAttribute('aria-expanded') === 'true';
  const labels = () => {
    const selected = committedLabels(element);
    if (selected.length) return selected.sort();
    if (record.clicked && search && !expanded() && !linkedLists(element).length &&
      search.value === record.clicked.label && search.value !== record.clicked.query && search.value !== record.clicked.before) {
      return [record.clicked.label];
    }
    if (!search && !expanded()) {
      const label = authoredText(element);
      if (label && !placeholderLabel(label) && label !== field.label && label !== field.accessibleName) return [label];
    }
    return [];
  };
  const read = () => {
    const result = labels();
    return result.length ? result : search?.value && !placeholderLabel(search.value) ? [marker, search.value] : [];
  };
  function popup(before: ReadonlySet<Element>) {
    const direct = linkedLists(element);
    const others = Array.from(rootOf(element).querySelectorAll(dropdownTrigger)).filter((node) =>
      node !== element && node.getAttribute('aria-expanded') === 'true');
    if (direct.length > 1 || direct[0] && others.some((other) => linkedLists(other).includes(direct[0]!))) {
      throw new ControlError('AMBIGUOUS_TARGET');
    }
    if (direct[0]) return direct[0];
    // A portal with delayed ARIA linkage can be associated only with one actively opened control.
    if (!expanded() || others.length || ![element, search].includes(document.activeElement)) return null;
    const added = Array.from(document.querySelectorAll(popupSelector)).filter((node) => !before.has(node) && visibleList(node));
    if (added.length > 1) throw new ControlError('AMBIGUOUS_TARGET');
    return added[0] ?? null;
  }

  async function choose(answer: string, signature: string | undefined, limit: number, signal: AbortSignal) {
    if (!active() || !isInteractable(element)) throw new ControlError('TARGET_NOT_INTERACTABLE');
    const previousFocus = document.activeElement as HTMLElement | null;
    const baseline = new Set(Array.from(document.querySelectorAll(popupSelector)).filter(visibleList));
    const wasOpen = expanded() || linkedLists(element).length > 0;
    const before = search?.value ?? '';
    const query = isLocation ? answer.split(',')[0]!.trim() : answer.slice(0, 100);
    let typedQuery: string | undefined;
    let clicked = false;
    let foundPopup = false;
    let previousOption: Element | undefined;
    let firstSeen = 0;
    let ambiguous = false;
    try {
      signal.throwIfAborted();
      if (!wasOpen) {
        if (search) {
          search.focus({ preventScroll: true });
          if (!expanded()) press(search, 'ArrowDown');
        } else {
          (element as HTMLElement).focus?.({ preventScroll: true });
          if (!expanded()) safeClick(element);
        }
      }
      if (search && (value.type === 'search' || !signature)) {
        if (!active() || !isInteractable(search)) throw new ControlError('STALE_PLAN');
        // Avoid writing an exact suggestion as a query. Text alone must never satisfy verification.
        const input = !isLocation && query === answer && query.length >= 4 ? query.slice(0, -1) : query;
        if (search.value !== input) {
          typedQuery = input;
          setNative(search, 'value', input);
          search.dispatchEvent(new (realm(search)!.Event)('input', { bubbles: true, composed: true }));
        }
      }
      const option = await untilChanged(document, () => {
        if (!active()) throw new ControlError('STALE_PLAN');
        if (typedQuery !== undefined && search?.value !== typedQuery) throw new ControlError('TARGET_VALUE_CHANGED');
        const list = popup(baseline);
        if (!list || list.getAttribute('aria-busy') === 'true' || list.closest('[aria-busy="true"]')) {
          previousOption = undefined;
          return null;
        }
        foundPopup = true;
        if (list.getAttribute('aria-multiselectable') === 'true' && !multiple) throw new ControlError('STALE_PLAN');
        const entries = list.querySelectorAll('[role="option"]');
        if (entries.length > maxOptions) throw new ControlError('UNSUPPORTED');
        const nodes = Array.from(entries).filter((node) => node.closest(popupSelector) === list && isInteractable(node));
        const available: FieldOption[] = nodes.map((node, index) => {
          const label = optionLabel(node);
          return { id: String(index), label, value: null, placeholder: isPlaceholderOption(node, label),
            selected: null, disabled: false, locator: null };
        });
        const semantic = value.type === 'search' ? value.semantic : 'UNKNOWN';
        const match = signature ? { ids: available.filter((item) => !item.placeholder && optionSignature(nodes[Number(item.id)]!) === signature)
          .map(({ id }) => id), type: undefined } : isLocation ?
          { ids: available.filter((item) => !item.placeholder && matchLocation([item], answer) !== undefined).map(({ id }) => id), type: undefined } :
          matchOptions(available, answer, semantic, value.type === 'search' ? value.country ?? '' : '', false);
        ambiguous = match.type === 'ambiguous' || match.ids.length > 1;
        const target = match.ids.length === 1 ? nodes[Number(match.ids[0])] : undefined;
        if (!target || target !== previousOption) { previousOption = target; firstSeen = performance.now(); return null; }
        return performance.now() - firstSeen >= 32 ? target : null;
      }, limit, signal);
      if (!option) throw new ControlError(ambiguous ? 'AMBIGUOUS_OPTION' : foundPopup ? 'OPTION_NOT_FOUND' : 'OPTIONS_UNAVAILABLE');
      const label = optionLabel(option);
      if (!label || manualOnly(field, label)) throw new ControlError('SKIPPED_REVIEW_REQUIRED');
      signal.throwIfAborted();
      if (!active() || !option.isConnected) throw new ControlError('STALE_PLAN');
      if (performance.now() >= limit) throw new ControlError('TIMEOUT');
      record.clicked = { label, before, query: typedQuery ?? before, typed: typedQuery !== undefined };
      safeClick(option);
      clicked = true;
      return label;
    } finally {
      if (active() && !wasOpen && expanded()) press(search ?? element, 'Escape');
      if (!clicked && active() && typedQuery !== undefined && search?.isConnected && search.value === typedQuery) {
        setNative(search, 'value', before);
        search.dispatchEvent(new (realm(search)!.Event)('input', { bubbles: true, composed: true }));
      }
      if (active() && previousFocus?.isConnected && [element, search].includes(document.activeElement) && previousFocus !== document.body) {
        previousFocus.focus({ preventScroll: true });
      }
    }
  }

  function removeButton(label: string) {
    const candidates = Array.from(scope.querySelectorAll('[data-remove-option],[role="button"][aria-label],button[aria-label]'))
      .filter((node) => isInteractable(node) && (node.getAttribute('data-remove-option') === label ||
        node.getAttribute('aria-label')?.trim().toLowerCase() === ('remove ' + label).toLowerCase()));
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  function clearButton() {
    const react = reactSelectScope(element)?.parentElement;
    const candidates = [...scope.querySelectorAll('[data-clear-selection],button[aria-label="Clear selection" i]'),
      ...react?.querySelectorAll(reactClear) ?? []].filter(isInteractable);
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  const remove = (node: Element) => {
    if (node.matches(reactClear) && reactSelectScope(element) &&
      !node.closest('a[href],button,input,[inert],[aria-disabled="true"]')) {
      const MouseEvent = realm(node)?.MouseEvent;
      if (MouseEvent) node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    } else safeClick(node);
  };
  const selectedNow = () => labels().sort();
  const canRestore = (state: unknown) => {
    if (!Array.isArray(state) || state.includes(marker)) return false;
    if (!multiple) return state.length > 0 || Boolean(clearButton() || selectedNow().every(removeButton));
    return selectedNow().filter((label) => !state.includes(label)).every(removeButton);
  };

  return { read, desired: intended.map(({ answer }) => answer), populated: (state) => Array.isArray(state) && state.length > 0,
    matches: (state) => Array.isArray(state) && !state.includes(marker) &&
      (record.expected ? sameState(state, record.expected) : value.type === 'search' && !multiple && state.length === 1 &&
        (isLocation ? Boolean(matchLocation([{ id: 'selected', label: state[0]!, value: null, selected: true, disabled: false, locator: null }], value.answer)) :
          state[0] === value.answer)),
    valid: () => liveValid(element), labels: selectedNow, additive: multiple && !operation.overwrite,
    partial: () => Boolean(record.partial || value.type === 'options' && value.partial), canRestore,
    async apply(signal) {
      if (multiple && operation.overwrite && selectedNow().length) throw new ControlError('UNSUPPORTED');
      let expected = multiple ? selectedNow() : [];
      let missing = 0, selected = 0;
      for (const [index, { answer, signature }] of intended.entries()) {
        if (multiple && expected.includes(answer)) { selected++; continue; }
        if (multiple && !sameState(selectedNow(), expected)) throw new ControlError('TARGET_VALUE_CHANGED');
        const budget = deadline - performance.now();
        const limit = deadline - Math.min(90, budget / 5);
        try {
          const label = await choose(answer, signature, multiple && index < intended.length - 1 ?
            Math.min(limit, performance.now() + budget / (intended.length - index)) : limit, signal);
          const wanted = multiple ? [...new Set([...expected, label])].sort() : [label];
          const settled = await until(() => active() && sameState(selectedNow(), wanted) ? wanted : null,
            deadline, signal);
          if (!settled) throw new ControlError('VERIFICATION_FAILED');
          expected = settled;
          record.expected = expected;
          selected++;
        } catch (error) {
          const attempted = record.clicked;
          if (attempted?.typed && active() && search?.isConnected && search.value === attempted.query &&
            sameState(committedLabels(element).sort(), expected)) {
            setNative(search, 'value', attempted.before);
            search.dispatchEvent(new (realm(search)!.Event)('input', { bubbles: true, composed: true }));
          }
          if (!multiple || !(error instanceof ControlError) || !['OPTION_NOT_FOUND', 'OPTIONS_UNAVAILABLE', 'AMBIGUOUS_OPTION'].includes(error.status)) throw error;
          missing++;
        }
      }
      if (!selected) throw new ControlError('OPTION_NOT_FOUND');
      record.expected = expected;
      record.partial = missing > 0;
    },
    async restore(state, signal) {
      if (!Array.isArray(state) || !active() || !canRestore(state)) throw new ControlError('UNDO_CONFLICT');
      signal.throwIfAborted();
      if (!multiple && state.length === 1) {
        await choose(state[0]!, undefined, deadline - 65, signal);
        return;
      }
      const unwanted = selectedNow().filter((label) => !state.includes(label));
      const actions = unwanted.map(removeButton);
      if (!multiple && unwanted.length && actions.some((item) => !item)) {
        const clear = clearButton();
        if (!clear) throw new ControlError('UNDO_CONFLICT');
        remove(clear);
      } else {
        for (const label of unwanted) {
          const button = removeButton(label);
          if (!button || !active()) throw new ControlError('UNDO_CONFLICT');
          remove(button);
          if (!await until(() => !selectedNow().includes(label) ? true : null, deadline, signal)) throw new ControlError('UNDO_CONFLICT');
        }
      }
    } };
};
