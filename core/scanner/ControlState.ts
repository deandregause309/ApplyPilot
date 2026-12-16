import { browserId } from '../../lib/browser-id';
import { selectedGreenhouseValue } from '../ats/GreenhouseFields';
import { leverLocationWidget } from '../ats/LeverLocation';
import type { ScannedField } from '../../models/field';
import { authoredText, editableText } from './DOM';
import { committedLabels, isPlaceholderOption } from './Dropdown';
import { optionLabel, optionSignature } from './OptionIdentity';

const fileIds = new WeakMap<File, string>();
export function fileState(input: HTMLInputElement) {
  return JSON.stringify(Array.from(input.files ?? [], (file) => {
    const id = fileIds.get(file) ?? browserId();
    fileIds.set(file, id);
    return id;
  }));
}

export function readControlState({ element, field, optionElements, fileInput }: {
  element: Element; field: ScannedField; optionElements: Element[]; fileInput?: HTMLInputElement | null;
}): string | null {
  if (field.type === 'file' && fileInput) return fileState(fileInput);
  if (field.type === 'file' || field.type === 'unsupported' || field.adapter?.manual) return null;
  if (field.adapter?.control === 'search-location' && field.adapter.id === 'lever') {
    const widget = leverLocationWidget(element);
    if (widget) return JSON.stringify([widget.input.value, widget.selected.value]);
  }
  if (field.type === 'combobox' && field.adapter?.id === 'greenhouse') {
    const choice = selectedGreenhouseValue(element);
    if (choice !== null) return choice;
  }
  if (field.dropdown && !['native', 'native-multiple', 'listbox', 'unknown'].includes(field.dropdown.kind)) {
    const values = committedLabels(element);
    if (values.length) return JSON.stringify(values.sort());
  }
  if (element.localName === 'select') {
    return JSON.stringify(Array.from((element as HTMLSelectElement).selectedOptions ?? []).flatMap((option) => {
      const label = optionLabel(option);
      return isPlaceholderOption(option, label) ? [] : [optionSignature(option, label)];
    }).sort());
  }
  if (optionElements.length) return JSON.stringify(optionElements.map((option) =>
    option.matches('option') ? (option as HTMLOptionElement).selected :
      option.matches('input') ? (option as HTMLInputElement).checked :
        option.getAttribute('aria-selected') ?? option.getAttribute('aria-checked')));
  if (element.matches('input[type="checkbox"],input[type="radio"]')) return String((element as HTMLInputElement).checked);
  if (element.matches('input,textarea,select')) return (element as HTMLInputElement).value;
  if (field.multiline && field.type === 'editable') return editableText(element);
  return element.getAttribute('aria-valuetext') ?? element.getAttribute('aria-checked') ??
    (element.matches('[contenteditable]') ? element.textContent : authoredText(element));
}
