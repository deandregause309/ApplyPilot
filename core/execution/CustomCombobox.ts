import type { FieldOption } from '../../models/field';
import { matchOptions } from '../classification/OptionMatcher';
import { normalizeText } from '../classification/TextNormalizer';
import { authoredText, cssString, rootOf, unique } from '../scanner/DOM';
import { optionLabel, optionSignature } from '../scanner/OptionIdentity';
import { ControlError, isInteractable, manualOnly } from './ElementResolver';
import { liveValid, notify, realm, safeClick, setNative, type HandlerFactory } from './NativeControls';
import { until } from './Waiting';

function popup(control: Element) {
  const root = rootOf(control);
  const ids = [control.getAttribute('aria-controls'), control.getAttribute('aria-owns')].join(' ').trim().split(/\s+/);
  const found = new Set<Element>();
  for (const id of ids.filter(Boolean).slice(0, 12)) {
    const scope = root.getElementById(id) ?? (root === control.ownerDocument ? null : control.ownerDocument.getElementById(id));
    if (!scope) continue;
    if (!unique(rootOf(scope), '[id=' + cssString(id) + ']', scope)) throw new ControlError('AMBIGUOUS_TARGET');
    if (scope.matches('[role="listbox"]')) found.add(scope);
    else for (const node of scope.querySelectorAll('[role="listbox"]')) found.add(node);
  }
  for (const node of control.querySelectorAll('[role="listbox"]')) found.add(node);
  if (found.size > 1) throw new ControlError('AMBIGUOUS_TARGET');
  return [...found][0] ?? null;
}

function press(element: Element, key: string) {
  const Keyboard = realm(element)?.KeyboardEvent;
  if (Keyboard) element.dispatchEvent(new Keyboard('keydown', { key, bubbles: true, composed: true }));
}

interface ComboboxOptions {
  popup?: (element: Element) => Element | null;
  read?: (element: Element) => string | null;
  query?: (answer: string) => string;
  skipQuery?: boolean;
  match?: (options: FieldOption[], answer: string) => string | undefined;
}

export const createCustomCombobox = (config: ComboboxOptions = {}): HandlerFactory => ({ element, field }, original, operation, deadline) => {
  if (operation.kind !== 'SELECT_CUSTOM_OPTION' || !element.matches('[role="combobox"]')) return null;
  if (!isInteractable(element)) throw new ControlError('TARGET_NOT_INTERACTABLE');
  if (field.type === 'multiselect') throw new ControlError('UNSUPPORTED');
  const { value } = operation;
  if (value.type !== 'options' && value.type !== 'search') throw new ControlError('OPTION_NOT_FOUND');
  const originalIndex = value.type === 'options' && value.ids.length === 1 ?
    original.field.options.findIndex(({ id }) => id === value.ids[0]) : -1;
  const signature = original.optionSignatures[originalIndex];
  const targetLabel = value.type === 'search' ? value.answer : original.field.options[originalIndex]?.label;
  if (!targetLabel) throw new ControlError('OPTION_NOT_FOUND');
  const desired = targetLabel;
  const searchValue = value.type === 'search' ? value : null;
  const query = config.query?.(desired) ?? desired;
  const listbox = () => popup(element) ?? config.popup?.(element) ?? null;
  const inputSelector = 'input:not([type]),input[type="text"],input[type="search"]';
  const inputs = element.matches(inputSelector) ? [element] :
    [...element.querySelectorAll(inputSelector)].filter(isInteractable);
  const search = inputs.length === 1 ? inputs[0] as HTMLInputElement : null;
  const label = (node: Element) => optionLabel(node) ?? '';
  const selected = () => listbox()?.querySelector('[role="option"][aria-selected="true"]');
  function read() {
    if (config.read) return config.read(element) ?? '';
    const option = selected();
    if (option) return label(option);
    return element.getAttribute('aria-expanded') === 'true' ? '' :
      search?.value ?? authoredText(element) ?? '';
  }
  const matches = (state: unknown) => typeof state === 'string' && (value.type === 'search' && config.match ?
    config.match([{ id: 'choice', label: state, value: null, locator: null, selected: true, disabled: false }], desired) === 'choice' :
    normalizeText(state) === normalizeText(desired) ||
    (value.type === 'search' && matchOptions([{ id: 'choice', label: state, value: null, locator: null, selected: true, disabled: false }],
      desired, value.semantic, '', false).ids.length === 1));
  const populated = (state: unknown) => typeof state === 'string' && Boolean(normalizeText(state)) &&
    !/^(?:please )?(?:select|choose|search)(?:$| (?:an?|your|one|for|option|value)\b)/.test(normalizeText(state));
  async function apply(signal: AbortSignal) {
    const owner = element.ownerDocument;
    const frame = owner.defaultView?.frameElement as HTMLIFrameElement | null | undefined;
    const url = owner.URL;
    const samePage = () => element.isConnected && owner.URL === url && (!frame || frame.isConnected && frame.contentDocument === owner);
    const heldFocus = element.ownerDocument.activeElement as HTMLElement | null;
    const expanded = element.getAttribute('aria-expanded') === 'true';
    const previousSearch = search?.value;
    let typed = false;
    let chosen = false;
    try {
      signal.throwIfAborted();
      if (!expanded && !listbox()?.getClientRects().length) {
        if (search === element) {
          search.focus({ preventScroll: true });
          press(search, 'ArrowDown');
        } else safeClick(element);
      }
      signal.throwIfAborted();
      if (search && value.type === 'search' && !config.skipQuery && search.value !== query) {
        if (!isInteractable(search)) throw new ControlError('TARGET_NOT_INTERACTABLE');
        setNative(search, 'value', query);
        notify(search);
        typed = true;
      }
      const match = await until(() => {
        if (!samePage()) throw new ControlError('STALE_PLAN');
        const container = listbox();
        if (!container) return null;
        if (container.getAttribute('aria-multiselectable') === 'true') throw new ControlError('UNSUPPORTED');
        const optionsInList = container.querySelectorAll('[role="option"]');
        if (optionsInList.length > 320) throw new ControlError('UNSUPPORTED');
        const nodes = [...optionsInList].filter((node) =>
          node.closest('[role="listbox"]') === container && isInteractable(node));
        if (value.type === 'options') {
          const options = nodes.filter((node) => optionSignature(node) === signature);
          if (options.length > 1) throw new ControlError('AMBIGUOUS_TARGET');
          return options[0] ?? null;
        }
        const options: FieldOption[] = nodes.map((node, index) => ({
          id: String(index), label: label(node), value: null, disabled: false, locator: null, selected: null,
        }));
        const id = config.match ? config.match(options, desired) :
          searchValue ? matchOptions(options, searchValue.answer, searchValue.semantic, '', false).ids[0] : undefined;
        return id === undefined ? null : nodes[Number(id)] ?? null;
      }, deadline, signal);
      if (!match) throw new ControlError('OPTION_NOT_FOUND');
      signal.throwIfAborted();
      if (performance.now() >= deadline) throw new ControlError('TIMEOUT');
      if (!samePage()) throw new ControlError('STALE_PLAN');
      if (manualOnly(field, label(match))) throw new ControlError('SKIPPED_REVIEW_REQUIRED');
      safeClick(match);
      chosen = true;
    } finally {
      if (samePage() && !chosen && typed && search?.isConnected && search.value === query && previousSearch !== undefined) {
        setNative(search, 'value', previousSearch);
        notify(search);
      }
      if (samePage() && !expanded && element.getAttribute('aria-expanded') === 'true' && (!chosen || selected())) {
        press(search ?? element, 'Escape');
      }
      if (samePage() && heldFocus?.isConnected && [element, search].includes(element.ownerDocument.activeElement)) heldFocus.focus({ preventScroll: true });
    }
  }
  return { read, desired, matches, populated, apply, valid: () => liveValid(element) };
};

export const customCombobox = createCustomCombobox();
