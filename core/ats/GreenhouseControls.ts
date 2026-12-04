import { createCustomCombobox } from '../execution/CustomCombobox';
import { textHandler, type HandlerFactory } from '../execution/NativeControls';
import { ControlError } from '../execution/ElementResolver';
import { cssString, rootOf, unique } from '../scanner/DOM';
import { greenhouseSelect, hasGreenhouseError, pairedCode, selectedGreenhouseValue } from './GreenhouseFields';
import { callingCode as parseCode, matchCallingCode, matchLocation } from './GreenhouseOptions';
import { semanticFields } from '../classification/SemanticFieldRegistry';
import { matchOptions } from '../classification/OptionMatcher';

function associatedPopup(element: Element) {
  const select = greenhouseSelect(element);
  if (!select || element.getAttribute('aria-expanded') !== 'true') return null;
  const id = select.prefix + '-listbox';
  const popup = rootOf(element).getElementById(id) ?? element.ownerDocument.getElementById(id);
  return popup?.matches('[role="listbox"]') && unique(rootOf(popup), '[id=' + cssString(id) + ']', popup) ? popup : null;
}

const reactSelect = createCustomCombobox({ read: selectedGreenhouseValue, popup: associatedPopup });
const eligibility = createCustomCombobox({ read: selectedGreenhouseValue, popup: associatedPopup, skipQuery: true,
  match: (options, answer) => matchOptions(options, answer, 'WORK_AUTHORIZATION', '', false).ids[0] });
const callingCode = createCustomCombobox({ read: selectedGreenhouseValue, popup: associatedPopup, skipQuery: true, match: matchCallingCode });
const location = createCustomCombobox({ read: selectedGreenhouseValue, popup: associatedPopup, match: matchLocation,
  query: (answer) => answer.split(',')[0]?.trim() ?? answer });
const accessibleLocation = createCustomCombobox({ match: matchLocation, query: (answer) => answer.split(',')[0]?.trim() ?? answer });
const accessibleCode = createCustomCombobox({ skipQuery: true, match: matchCallingCode });

export const greenhouseCombobox: HandlerFactory = (field, original, operation, deadline) => {
  if (field.field.type !== 'combobox' || !original.field.adapter || operation.kind !== 'SELECT_CUSTOM_OPTION') return null;
  const verified = greenhouseSelect(field.element);
  const control = original.field.adapter.control;
  let handler;
  if (operation.value.type === 'search' && semanticFields[operation.value.semantic].category === 'Employment eligibility') {
    if (!operation.reviewed || !/^(?:Yes|No)$/.test(operation.value.answer) || !verified) throw new ControlError('SKIPPED_REVIEW_REQUIRED');
    handler = eligibility;
  } else if (control === 'search-location') handler = verified ? location : accessibleLocation;
  else if (control === 'calling-code') handler = verified ? callingCode : accessibleCode;
  else if (verified) handler = reactSelect;
  const result = handler?.(field, original, operation, deadline);
  return result ? { ...result, valid: () => result.valid() && !hasGreenhouseError(field.element) } : null;
};

export const greenhousePhone: HandlerFactory = (field, original, operation, deadline) => {
  if (original.field.adapter?.control !== 'telephone' || operation.kind !== 'SET_TEXT') return null;
  const expected = operation.value.type === 'text' ? operation.value.expectedCallingCode : null;
  if (!expected) throw new ControlError('SKIPPED_REVIEW_REQUIRED');
  const native = textHandler(field, original, operation, deadline);
  if (!native) return null;
  const correctCode = () => {
    const control = pairedCode(field.element);
    const selected = control?.localName === 'select' ?
      (control as HTMLSelectElement).selectedOptions[0] : null;
    return control && (selected ? parseCode(selected.label) ?? parseCode(selected.value) :
      parseCode(selectedGreenhouseValue(control) ?? '')) === expected && !hasGreenhouseError(control);
  };
  return { ...native, valid: () => Boolean(correctCode() && native.valid() && !hasGreenhouseError(field.element)),
    apply: (signal) => {
      if (!correctCode()) throw new ControlError('VALIDATION_FAILED');
      return native.apply(signal);
    },
    restore: (state, signal) => {
      if (!correctCode()) throw new ControlError('UNDO_CONFLICT');
      return native.restore?.(state, signal);
    } };
};
