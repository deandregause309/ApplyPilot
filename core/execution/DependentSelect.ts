import type { FieldOption } from '../../models/field';
import { matchOptions } from '../classification/OptionMatcher';
import { isPlaceholderOption } from '../scanner/Dropdown';
import { optionLabel, optionSignature } from '../scanner/OptionIdentity';
import { ControlError, isInteractable, manualOnly } from './ElementResolver';
import { liveValid, notify, sameState, setNative, type HandlerFactory } from './NativeControls';
import { untilChanged } from './Waiting';

const maxNativeOptions = 320;

export const dependentNativeSelect: HandlerFactory = (live, original, operation, deadline) => {
  const { element } = live;
  const { value } = operation;
  if (element.localName !== 'select' || value.type !== 'search' || !operation.reviewed ||
    !['SELECT_OPTION', 'SELECT_MULTIPLE'].includes(operation.kind)) return null;
  const select = element as HTMLSelectElement;
  const { semantic, country } = value;
  if (select.multiple !== (operation.kind === 'SELECT_MULTIPLE')) throw new ControlError('STALE_PLAN');
  const answer = (item: string) => ['YEARS_OF_EXPERIENCE', 'RELEVANT_EXPERIENCE'].includes(value.semantic) &&
    /^\d+(?:\.\d+)?$/.test(item) ? Number(item) : item;
  const intended = [value.answer, ...value.additional ?? []].map(answer);
  if (intended.length > 1 && !select.multiple) throw new ControlError('UNSUPPORTED');
  const read = () => Array.from(select.selectedOptions, (item) => optionSignature(item)).sort();
  const existing = select.multiple && !operation.overwrite ? original.field.options.flatMap(({ id, placeholder }, index) =>
    !placeholder && original.field.selectedOptionIds.includes(id) ? original.optionSignatures[index] ?? [] : []) : [];
  const owner = select.ownerDocument;
  const url = owner.URL;
  const check = () => {
    if (!select.isConnected || owner.URL !== url || select.form !== original.identity.form) throw new ControlError('STALE_PLAN');
  };
  function choices() {
    if (select.options.length > maxNativeOptions) throw new ControlError('UNSUPPORTED');
    const nodes = Array.from(select.options);
    const options: FieldOption[] = nodes.map((node, index) => {
      const label = optionLabel(node);
      return { id: String(index), label, value: node.value, placeholder: isPlaceholderOption(node, label),
        selected: node.selected, disabled: node.matches(':disabled') || Boolean(node.closest('optgroup[disabled]')), locator: null };
    });
    const ids = new Set<number>();
    for (const item of intended) {
      const found = matchOptions(options, item, semantic, country ?? '', false);
      if (found.type === 'ambiguous') return 'ambiguous' as const;
      if (found.ids[0] === undefined) return null;
      ids.add(Number(found.ids[0]));
    }
    const targets = Array.from(ids, (index) => nodes[index]!);
    if (targets.some((node) => manualOnly(live.field, optionLabel(node) ?? ''))) throw new ControlError('SKIPPED_REVIEW_REQUIRED');
    const signatures = [...new Set([...existing, ...targets.map((node) => optionSignature(node))])].sort();
    return signatures;
  }
  function write(state: string[], restoring = false) {
    check();
    if (!isInteractable(select)) throw new ControlError('TARGET_NOT_INTERACTABLE');
    const options = Array.from(select.options);
    const choices = state.map((item) => {
      const matches = options.filter((node) => optionSignature(node) === item);
      if (matches.length !== 1) throw new ControlError('AMBIGUOUS_OPTION');
      const node = matches[0]!;
      if ((node.matches(':disabled') || node.closest('optgroup[disabled]')) &&
        !(restoring && isPlaceholderOption(node, optionLabel(node)))) throw new ControlError('OPTIONS_UNAVAILABLE');
      return node;
    });
    if (select.multiple) options.forEach((node) => setNative(node, 'selected', choices.includes(node)));
    else setNative(select, 'selectedIndex', choices[0]?.index ?? -1);
    notify(select);
  }
  return { read, desired: [], matches(state) {
    const current = choices();
    return Array.isArray(current) && sameState(state, current);
  }, populated: () => Array.from(select.selectedOptions).some((node) => !isPlaceholderOption(node, optionLabel(node))),
  additive: select.multiple && !operation.overwrite, valid: () => liveValid(select),
  labels: () => Array.from(select.selectedOptions).filter((node) => !isPlaceholderOption(node, optionLabel(node))).map((node) => optionLabel(node) ?? ''),
  async apply(signal) {
    let previous = '';
    let ambiguous = false;
    const start = performance.now();
    const selected = () => Array.from(select.selectedOptions).filter((node) => !isPlaceholderOption(node, optionLabel(node)))
      .map((node) => optionSignature(node)).sort();
    const initialSelection = selected();
    const state = await untilChanged(select.form ?? select, () => {
      check();
      if (!sameState(selected(), initialSelection)) throw new ControlError('TARGET_VALUE_CHANGED');
      if (!isInteractable(select) || select.closest('[aria-busy="true"]')) return null;
      const result = choices();
      ambiguous = result === 'ambiguous';
      if (!Array.isArray(result)) { previous = ''; return null; }
      const snapshot = JSON.stringify(result);
      if (snapshot !== previous || performance.now() - start < 30) { previous = snapshot; return null; }
      return result;
    }, deadline, signal);
    if (!state) throw new ControlError(ambiguous ? 'AMBIGUOUS_OPTION' : 'OPTIONS_UNAVAILABLE');
    signal.throwIfAborted();
    if (!sameState(selected(), initialSelection)) throw new ControlError('TARGET_VALUE_CHANGED');
    write(state);
  }, restore(state, signal) {
    signal.throwIfAborted();
    if (!Array.isArray(state)) throw new ControlError('UNDO_CONFLICT');
    write(state, true);
  } };
};
