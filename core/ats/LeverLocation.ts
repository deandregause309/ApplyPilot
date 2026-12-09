import { matchLocation } from '../classification/LocationMatcher';
import { normalizeText } from '../classification/TextNormalizer';
import { ControlError, isInteractable } from '../execution/ElementResolver';
import { liveValid, realm, setNative, type HandlerFactory } from '../execution/NativeControls';
import { until } from '../execution/Waiting';
import { authoredText } from '../scanner/DOM';

const inputSelector = 'input.location-input[data-qa="location-input"][name="location"]';
const storageSelector = 'input#selected-location[type="hidden"]';

export function leverLocationWidget(element: Element) {
  if (!element.matches(inputSelector)) return null;
  const document = element.ownerDocument;
  const row = element.closest('.structured-contact-location-question .application-field');
  const selected = row?.querySelector<HTMLInputElement>(':scope > ' + storageSelector);
  const popup = row?.querySelector(':scope > .dropdown-container');
  const list = popup?.querySelector(':scope > .dropdown-results');
  // Lever's page script binds these controls at document scope.
  if (!selected || !popup || !list || document.querySelectorAll('input.location-input').length !== 1 ||
    document.querySelectorAll('#selected-location').length !== 1 || document.querySelectorAll('.dropdown-container').length !== 1) return null;
  return { input: element as HTMLInputElement, selected, popup, list };
}

function selectedName(raw: string) {
  if (!raw || raw.length > 4096) return null;
  try {
    const data: unknown = JSON.parse(raw);
    return data && typeof data === 'object' && 'name' in data && typeof data.name === 'string' ? data.name : null;
  } catch { return null; }
}

export const hasLeverLocationSelection = (widget: NonNullable<ReturnType<typeof leverLocationWidget>>) =>
  normalizeText(selectedName(widget.selected.value)) === normalizeText(widget.input.value) && Boolean(widget.input.value.trim());

export const structuredLeverLocation: HandlerFactory = (live, original, operation, deadline) => {
  const widget = leverLocationWidget(live.element);
  if (!widget || operation.kind !== 'SELECT_CUSTOM_OPTION') return null;
  const { input, selected, popup, list } = widget;
  const view = realm(input);
  if (!view || !isInteractable(input)) throw new ControlError('TARGET_NOT_INTERACTABLE');
  const { Event, KeyboardEvent, MouseEvent, FocusEvent } = view;
  const value = operation.value;
  const desired = value.type === 'search' ? value.answer :
    value.type === 'options' && value.ids.length === 1 ? original.field.options.find(({ id }) => id === value.ids[0])?.label : null;
  if (!desired) throw new ControlError('OPTION_NOT_FOUND');
  const query = desired.split(',')[0]!.trim();
  const read = () => [input.value, selected.value];
  const matches = (state: ReturnType<typeof read>) => {
    const label = selectedName(state[1] ?? '');
    return label !== null && normalizeText(label) === normalizeText(state[0]) && matchLocation(
      [{ id: 'location', label, value: null, locator: null, disabled: false, selected: true }], desired) === 'location';
  };
  const url = input.ownerDocument.URL;
  const current = () => input.isConnected && input.ownerDocument.URL === url && leverLocationWidget(input)?.list === list;
  const expanded = () => isInteractable(popup);
  function write(state: string[]) {
    setNative(input, 'value', state[0] ?? '');
    setNative(selected, 'value', state[1] ?? '');
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const apply = async (signal: AbortSignal) => {
    if (!current()) throw new ControlError('STALE_PLAN');
    if (expanded()) throw new ControlError('TARGET_NOT_INTERACTABLE');
    const before = read();
    let committed = false;
    try {
      signal.throwIfAborted();
      setNative(input, 'value', query);
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: query.slice(-1), bubbles: true }));
      const option = await until(() => {
        if (!current()) throw new ControlError('STALE_PLAN');
        if (input.value !== query) throw new ControlError('TARGET_NOT_INTERACTABLE');
        if (!expanded()) return null;
        const entries = list.querySelectorAll(':scope > .dropdown-location[id^="location-"]');
        if (entries.length > 320) throw new ControlError('UNSUPPORTED');
        const nodes = [...entries].filter((node) => /^location-\d+$/.test(node.id) && isInteractable(node));
        const id = matchLocation(nodes.map((node, index) => ({
          id: String(index), label: authoredText(node), value: null, locator: null, disabled: false, selected: null,
        })), desired);
        return id === undefined ? null : nodes[Number(id)] ?? null;
      }, deadline, signal);
      if (!option) throw new ControlError('OPTION_NOT_FOUND');
      signal.throwIfAborted();
      if (performance.now() >= deadline) throw new ControlError('TIMEOUT');
      option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      committed = matches(read());
    } finally {
      if (!committed && current() && input.value === query && selected.value === before[1]) {
        input.dispatchEvent(new FocusEvent('blur'));
        write(before);
      }
    }
  };
  return { read, desired, matches: (state) => Array.isArray(state) && matches(state),
    populated: (state) => Array.isArray(state) && state.some(Boolean), apply, valid: () => liveValid(input),
    restore(state, signal) {
      signal.throwIfAborted();
      if (!current() || expanded() || !Array.isArray(state)) throw new ControlError('UNDO_CONFLICT');
      write(state);
    } };
};
