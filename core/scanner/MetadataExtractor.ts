import type { FieldOption, ScannedField, Visibility } from '../../models/field';
import { attr, authoredText, editableText, multilineControl, references } from './DOM';
import type { DetectedField, FieldCandidate } from './FieldDetector';
import type { LogicalField } from './FieldGroupDetector';
import { containerLabel, createLabelExtractor } from './LabelExtractor';
import { optionSignature } from './OptionIdentity';
import { describeDropdown, isPlaceholderOption } from './Dropdown';
import { fieldIdentity } from './FieldIdentity';
import { uploadStatus } from './UploadStatus';
import type { SectionContext } from './SectionDetector';
import type { createLocatorGenerator } from './SelectorGenerator';
import { explicitTextLimits, validateFreeText } from '../classification/FreeText';
import { professionalUrlForLabel, professionalUrlWarning } from '../classification/ProfessionalUrl';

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
  if (field.type === 'editable' && element.matches(multilineControl)) {
    return Boolean(editableText(element));
  }
  if (field.type === 'editable' || element.hasAttribute('contenteditable')) return element.firstChild ? null : false;
  return null;
}

function restrictedOptionValue(element: Element, label: string | null) {
  if (!element.matches('option,input[type="radio"],input[type="checkbox"]')) return null;
  const value = element.getAttribute('value');
  // Only emit readable choice codes or values already displayed as an option label.
  return value && value.length <= 48 && (/^(yes|no|true|false|on|off|none|[a-z]{2,3}|[a-z]{2}-[a-z0-9]{1,3}|\d{1,9}|\+[1-9]\d{0,2})$/i.test(value) ||
    value === label) ? value : null;
}

const disabled = (element: Element) => element.matches(':disabled,[aria-disabled="true"]') ||
  Boolean(element.closest('[aria-disabled="true"],optgroup[disabled]'));
const required = (element: Element) => element.hasAttribute('required') || element.getAttribute('aria-required') === 'true';
const readOnly = (element: Element) => element.hasAttribute('readonly') || element.getAttribute('aria-readonly') === 'true';

export function multilineConstraints(element: Element, labels: Pick<ScannedField, 'question' | 'label' | 'accessibleDescription' | 'instructions'>) {
  const explicit = explicitTextLimits(labels.question, labels.label, labels.accessibleDescription, labels.instructions ?? null, attr(element, 'placeholder', Infinity));
  const constraints: ScannedField['constraints'] = {};
  const min = attr(element, 'minlength');
  if (min) constraints.minlength = min;
  for (const [key, attribute] of [['maxlength', 'maxlength'], ['maxwords', 'data-max-words'], ['maxsentences', 'data-max-sentences']] as const) {
    const limits = [attr(element, attribute), explicit[key]].flatMap((item) => item && /^\d+$/.test(item) &&
      Number.isSafeInteger(Number(item)) ? [Number(item)] : []);
    if (limits.length) constraints[key] = String(Math.min(...limits));
  }
  return constraints;
}

function optionsFor(field: DetectedField): Element[] {
  if (field.element.localName === 'select') return Array.from((field.element as HTMLSelectElement).options ?? field.element.querySelectorAll('option')).slice(0, 320);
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
    const { requiredByLabel, ...mainLabel } = getLabels(element, groupContainer);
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
      if (documentGroup.hasAttribute('aria-labelledby')) mainLabel.labelSource = 'aria-labelledby';
    }
    const visibility = vision(documentGroup ?? element);
    const visible = visibility === 'visible' || visibility === 'offscreen';
    if (['hidden', 'backing'].includes(visibility) &&
      (!form || ['unknown', 'attribute', 'placeholder'].includes(mainLabel.labelSource) ||
        (visibility === 'backing' && !element.matches('input[type="radio"],input[type="checkbox"]')))) return null;
    if (!form && !section && ['search', 'unsupported'].includes(type) && source === 'native') return null;
    if (type === 'search' && /(?:^|\b)search(?:\b|$)/i.test(mainLabel.label ?? '') && !element.hasAttribute('aria-controls')) return null;

    const optionElements = (members.length ? members.map((item) => item.element) : optionsFor(candidate)).slice(0, type === 'select' || element.localName === 'select' ? 320 : 80);
    const options: FieldOption[] = optionElements.map((option) => {
      const label = option.matches('input,[role="radio"],[role="checkbox"]') ?
        getLabels(option).label ?? authoredText(option) : attr(option, 'aria-label') ?? attr(option, 'label') ?? authoredText(option);
      const backing = byElement.get(option)?.backing;
      const placeholder = option.matches('option,[role="option"]') && isPlaceholderOption(option, label);
      const group = option.closest('optgroup');
      return { id: idFor(option), label, value: restrictedOptionValue(backing ?? option, label),
        ...(placeholder ? { placeholder: true } : {}), ...(group && attr(group, 'label') ? { group: attr(group, 'label')! } : {}),
        disabled: disabled(option) || Boolean(backing && disabled(backing)),
        selected: selection(option) ?? (backing ? selection(backing) : null),
        locator: getLocators(option, owner.shadowPath, form, section?.element ?? null)[0] ?? null };
    });
    const selectedOptionIds = options.filter((option) => option.selected === true).map((option) => option.id);
    const hasSelectedValue = options.some((option, index) => {
      const element = optionElements[index];
      return option.selected === true && !option.placeholder && !(element?.localName === 'option' && (element as HTMLOptionElement).value === '');
    });
    const control = candidate.backing ?? element;
    const isRequired = requiredByLabel || required(control) || required(element) || (groupContainer ? required(groupContainer) : false) ||
      Boolean(documentGroup && required(documentGroup)) ||
      members.some((field) => required(field.element));
    const isDisabled = disabled(control) || disabled(element) || (options.length > 0 && options.every((option) => option.disabled));
    const isReadOnly = readOnly(element) || readOnly(control);
    const id = choiceGroupId ?? idFor(element);
    const target = documentGroup ?? (groupContainer?.matches('[role="radiogroup"],[role="group"]') ? groupContainer :
      (members.find((item) => ['visible', 'offscreen'].includes(vision(item.element)))?.element ?? element));
    const choices = choiceGroupId !== null || ['select', 'multiselect', 'combobox', 'listbox'].includes(type);
    const dropdown = describeDropdown(element, optionElements);
    const linkedPopup = type === 'combobox' && dropdown && dropdown.kind !== 'unknown';
    const optionsStatus = options.length ? 'available' : linkedPopup ? 'deferred' : choices ? 'unresolved' : 'not-applicable';
    if (optionsStatus === 'unresolved') mainLabel.warnings.push('Options are not present in the DOM.');
    if (type === 'unsupported') mainLabel.warnings.push('This control type is not supported.');
    const constraints: ScannedField['constraints'] = {};
    for (const name of ['min', 'max', 'step', 'minlength', 'maxlength', 'pattern', 'accept'] as const) {
      const value = attr(control, name);
      if (value) constraints[name] = value;
    }
    const multiline = ['textarea', 'editable', 'unsupported'].includes(type) && element.matches(multilineControl);
    if (multiline) Object.assign(constraints, multilineConstraints(control, mainLabel));
    const upload = type === 'file' ? uploadStatus(control, target) : null;
    const hasValue = dropdown?.selected.length ? true : options.length ? hasSelectedValue : upload === 'confirmed' || upload === 'attached' ?
      true : valuePresence(candidate, false);
    const linkSemantic = professionalUrlForLabel(mainLabel.label);
    const invalid = element.getAttribute('aria-invalid') === 'true' || control.getAttribute('aria-invalid') === 'true' ||
      hasValue === true && !isDisabled && (
        'validity' in control && (control as HTMLInputElement).validity?.valid === false ||
        multiline && type !== 'unsupported' && Boolean(validateFreeText(type === 'textarea' ? (control as HTMLTextAreaElement).value : editableText(control), constraints)) ||
        linkSemantic && control.matches('input,textarea') &&
          Boolean(professionalUrlWarning((control as HTMLInputElement).value.trim(), linkSemantic, control.ownerDocument.URL))
      );
    const field: ScannedField = {
      ...mainLabel, id, scanId, frameId: owner.frameId,
      type: (type === 'listbox' || type === 'combobox') && dropdown?.multiple ? 'multiselect' : type,
      tagName: element.localName, inputType: control.localName === 'input' ? (control as HTMLInputElement).type || 'text' : null,
      role: attr(element, 'role'), name: attr(control, 'name'), htmlId: attr(element, 'id'), placeholder: attr(control, 'placeholder'),
      autocomplete: attr(control, 'autocomplete'), required: isRequired, disabled: isDisabled, readOnly: isReadOnly, visible, visibility,
      interactable: visible && !isDisabled && !isReadOnly,
      hasValue, optionsStatus, options, selectedOptionIds, dropdown,
      groupId: choiceGroupId ?? (section?.element.hasAttribute('data-repeat') ? sectionId : null),
      section: section?.label ?? null, sectionId, formId: form ? idFor(form) : null, constraints,
      locators: getLocators(element, owner.shadowPath, form, section?.element ?? null), order, source,
      ...(multiline ? { multiline: true as const } : {}),
      ...(invalid ? { invalid: true as const } : {}),
      ...(type === 'file' ? { file: (() => {
        const max = Number(control.getAttribute('data-max-file-size') ?? documentGroup?.getAttribute('data-max-file-size'));
        return { native: control.matches('input[type="file"]') && !control.hasAttribute('webkitdirectory'),
          multiple: control.hasAttribute('multiple'), ...(Number.isSafeInteger(max) && max > 0 ? { maxBytes: max } : {}) };
      })() } : {}),
      confidence: ['aria-labelledby', 'aria-label', 'explicit-label', 'wrapped-label', 'legend'].includes(mainLabel.labelSource)
        ? mainLabel.warnings.length ? 0.75 : 1
        : mainLabel.labelSource === 'unknown' || mainLabel.labelSource === 'attribute' || source === 'heuristic' ? 0.5 : 0.75,
    };
    const fileInput = field.file?.native ? control as HTMLInputElement : null;
    return { field, target, element, optionElements, fileInput, fileForm: fileInput?.form ?? null,
      optionSignatures: optionElements.map((node, index) => optionSignature(node, options[index]?.label)), groupContainer, identity };
  };
}
