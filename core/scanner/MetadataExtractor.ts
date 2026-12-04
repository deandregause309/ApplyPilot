import type { FieldOption, ScannedField, Visibility } from '../../models/field';
import { attr, authoredText, references } from './DOM';
import type { DetectedField, FieldCandidate } from './FieldDetector';
import type { LogicalField } from './FieldGroupDetector';
import { containerLabel, createLabelExtractor } from './LabelExtractor';
import { optionSignature } from './OptionIdentity';
import { fieldIdentity } from './FieldIdentity';
import type { SectionContext } from './SectionDetector';
import type { createLocatorGenerator } from './SelectorGenerator';

function selection(element: Element): boolean | null {
  if (element.localName === 'option') return (element as HTMLOptionElement).selected;
  if (element.matches('input[type="radio"],input[type="checkbox"]')) {
    const checked = (element as HTMLInputElement).checked;
    return typeof checked === 'boolean' ? checked : null;
  }
  const value = element.getAttribute('aria-selected') ?? element.getAttribute('aria-checked');
  return value === 'true' ? true : value === 'false' ? false : null;
}

function valuePresence(field: DetectedField, selected: boolean): boolean | null {
  const element = field.backing ?? field.element;
  if (field.type === 'file') return element.localName === 'input' ? Boolean((element as HTMLInputElement).files?.length) : null;
  if (field.type === 'radio' || field.type === 'checkbox') return selected || selection(element);
  if (element.matches('input,textarea')) return (element as HTMLInputElement | HTMLTextAreaElement).value.length > 0;
  if (element.localName === 'select' || field.type === 'listbox') return selected;
  if (field.type === 'editable' || element.hasAttribute('contenteditable')) return element.firstChild ? null : false;
  return null;
}

function restrictedOptionValue(element: Element, label: string | null) {
  if (!element.matches('option,input[type="radio"],input[type="checkbox"]')) return null;
  const value = element.getAttribute('value');
  // Only emit readable choice codes or values already displayed as an option label.
  return value && value.length <= 48 && (/^(yes|no|true|false|on|off|none|\d{1,3}|\+[1-9]\d{0,2})$/i.test(value) || value === label) ? value : null;
}

const disabled = (element: Element) => element.matches(':disabled,[aria-disabled="true"]') ||
  Boolean(element.closest('[aria-disabled="true"],optgroup[disabled]'));
const required = (element: Element) => element.hasAttribute('required') || element.getAttribute('aria-required') === 'true';
const readOnly = (element: Element) => element.hasAttribute('readonly') || element.getAttribute('aria-readonly') === 'true';

function optionsFor(field: DetectedField): Element[] {
  if (field.element.localName === 'select') return [...field.element.querySelectorAll('option')].slice(0, 80);
  if (field.type === 'combobox' || field.type === 'listbox' || field.type === 'multiselect') {
    const included = new Set<Element>();
    for (const parent of [field.element, ...references(field.element, 'aria-controls'), ...references(field.element, 'aria-owns')]) {
      if (parent.matches('[role="option"]')) included.add(parent);
      for (const option of parent.querySelectorAll('[role="option"]')) {
        included.add(option);
        if (included.size >= 80) return [...included];
      }
    }
    return [...included];
  }
  return [];
}

export function createMetadataExtractor({ vision, idFor, getLocators, byElement }: {
  vision: (element: Element) => Visibility;
  idFor: (element: Element) => string;
  getLocators: ReturnType<typeof createLocatorGenerator>;
  byElement: ReadonlyMap<Element, FieldCandidate>;
}) {
  const getLabels = createLabelExtractor();
  return (logical: LogicalField, section: SectionContext | null, scanId: string, order: number, documentGroup: Element | null = null) => {
    const { candidate, members, groupContainer, choiceGroupId } = logical;
    const { element, owner, form, type, source } = candidate;
    const sectionId = section ? idFor(section.element) : null;
    const mainLabel = getLabels(element, groupContainer);
    const containerName = groupContainer && containerLabel(groupContainer);
    const identity = fieldIdentity(element, mainLabel, containerName, section, form);
    if (containerName) {
      mainLabel.label = containerName;
      mainLabel.question = containerName;
      mainLabel.labelSource = groupContainer?.getAttribute('aria-labelledby') ? 'aria-labelledby' :
        groupContainer?.hasAttribute('aria-label') ? 'aria-label' : 'legend';
    } else if (members.length > 1) {
      mainLabel.label = mainLabel.question ?? attr(element, 'name');
      mainLabel.labelSource = mainLabel.question ? 'question' : mainLabel.label ? 'attribute' : 'unknown';
      mainLabel.warnings.push('The choice group has no explicit question label.');
    }
    if (!mainLabel.label && type === 'file') {
      mainLabel.label = authoredText(element) ?? (candidate.backing ? getLabels(candidate.backing).label : null);
      if (mainLabel.label) mainLabel.labelSource = 'question';
    }
    if (documentGroup) {
      mainLabel.label = containerLabel(documentGroup) ?? mainLabel.label;
      mainLabel.labelSource = 'aria-labelledby';
    }
    const visibility = vision(documentGroup ?? element);
    const visible = visibility === 'visible' || visibility === 'offscreen';
    if (['hidden', 'backing'].includes(visibility) &&
      (!form || ['unknown', 'attribute', 'placeholder'].includes(mainLabel.labelSource) ||
        (visibility === 'backing' && !element.matches('input[type="radio"],input[type="checkbox"]')))) return null;
    if (!form && !section && ['search', 'unsupported'].includes(type) && source === 'native') return null;
    if (type === 'search' && /(?:^|\b)search(?:\b|$)/i.test(mainLabel.label ?? '') && !element.hasAttribute('aria-controls')) return null;

    const optionElements = (members.length ? members.map((item) => item.element) : optionsFor(candidate)).slice(0, 80);
    const options: FieldOption[] = optionElements.map((option) => {
      const label = option.matches('input,[role="radio"],[role="checkbox"]') ?
        getLabels(option).label ?? authoredText(option) : attr(option, 'aria-label') ?? attr(option, 'label') ?? authoredText(option);
      const backing = byElement.get(option)?.backing;
      return { id: idFor(option), label, value: restrictedOptionValue(backing ?? option, label),
        disabled: disabled(option) || Boolean(backing && disabled(backing)),
        selected: selection(option) ?? (backing ? selection(backing) : null),
        locator: getLocators(option, owner.shadowPath, form, section?.element ?? null)[0] ?? null };
    });
    const selectedOptionIds = options.filter((option) => option.selected === true).map((option) => option.id);
    const hasSelectedValue = options.some((option, index) => {
      const element = optionElements[index];
      return option.selected === true && !(element?.localName === 'option' && (element as HTMLOptionElement).value === '') &&
        !/^(select|choose|please select|please choose)(?: an?)?(?: one| option| value)?$/i.test(option.label ?? '');
    });
    const control = candidate.backing ?? element;
    const isRequired = required(control) || required(element) || (groupContainer ? required(groupContainer) : false) ||
      Boolean(documentGroup && required(documentGroup)) ||
      members.some((field) => required(field.element));
    const isDisabled = disabled(control) || disabled(element) || (options.length > 0 && options.every((option) => option.disabled));
    const isReadOnly = readOnly(element) || readOnly(control);
    const id = choiceGroupId ?? idFor(element);
    const target = documentGroup ?? (groupContainer?.matches('[role="radiogroup"],[role="group"]') ? groupContainer :
      (members.find((item) => ['visible', 'offscreen'].includes(vision(item.element)))?.element ?? element));
    const choices = choiceGroupId !== null || ['select', 'multiselect', 'combobox', 'listbox'].includes(type);
    const optionsStatus = options.length ? 'available' : choices ? 'unresolved' : 'not-applicable';
    if (optionsStatus === 'unresolved') mainLabel.warnings.push('Options are not present in the DOM.');
    if (type === 'unsupported') mainLabel.warnings.push('This control type is not supported.');
    const constraints: ScannedField['constraints'] = {};
    for (const name of ['min', 'max', 'step', 'minlength', 'maxlength', 'pattern', 'accept'] as const) {
      const value = attr(control, name);
      if (value) constraints[name] = value;
    }
    const field: ScannedField = {
      ...mainLabel, id, scanId, frameId: owner.frameId,
      type: (type === 'listbox' || type === 'combobox') && [element, ...references(element, 'aria-controls')]
        .some((node) => node.getAttribute('aria-multiselectable') === 'true') ? 'multiselect' : type,
      tagName: element.localName, inputType: control.localName === 'input' ? (control as HTMLInputElement).type || 'text' : null,
      role: attr(element, 'role'), name: attr(control, 'name'), htmlId: attr(element, 'id'), placeholder: attr(control, 'placeholder'),
      autocomplete: attr(control, 'autocomplete'), required: isRequired, disabled: isDisabled, readOnly: isReadOnly, visible, visibility,
      interactable: visible && !isDisabled && !isReadOnly,
      hasValue: options.length ? hasSelectedValue : valuePresence(candidate, false), optionsStatus, options, selectedOptionIds,
      groupId: choiceGroupId ?? (section?.element.hasAttribute('data-repeat') ? sectionId : null),
      section: section?.label ?? null, sectionId, formId: form ? idFor(form) : null, constraints,
      locators: getLocators(element, owner.shadowPath, form, section?.element ?? null), order, source,
      confidence: ['aria-labelledby', 'aria-label', 'explicit-label', 'wrapped-label', 'legend'].includes(mainLabel.labelSource)
        ? mainLabel.warnings.length ? 0.75 : 1
        : mainLabel.labelSource === 'unknown' || mainLabel.labelSource === 'attribute' || source === 'heuristic' ? 0.5 : 0.75,
    };
    return { field, target, element, optionElements,
      optionSignatures: optionElements.map((node, index) => optionSignature(node, options[index]?.label)), groupContainer, identity };
  };
}
