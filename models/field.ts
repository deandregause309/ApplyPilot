import type { AdapterField } from './ats';

export const incompleteQuestionWarning = 'The employer’s question appears truncated. Check the wording before answering.';

export const fieldTypes = [
  'text', 'email', 'tel', 'number', 'url', 'date', 'month', 'time', 'search', 'radio', 'checkbox', 'file',
  'textarea', 'select', 'multiselect', 'editable', 'combobox', 'listbox', 'unsupported',
] as const;
export type FieldType = (typeof fieldTypes)[number];
export type Visibility = 'visible' | 'offscreen' | 'hidden' | 'collapsed' | 'inactive' | 'backing';
export type LabelSource = 'explicit-label' | 'wrapped-label' | 'aria-labelledby' | 'aria-label' | 'legend' |
  'question' | 'heading' | 'adjacent' | 'placeholder' | 'title' | 'attribute' | 'unknown';
export type Confidence = 'high' | 'medium' | 'low';
export type FieldConfidence = 1 | 0.75 | 0.5;
export interface Locator {
  strategy: 'id' | 'name' | 'label' | 'test-attribute' | 'form' | 'section' | 'structure';
  selector: string;
  shadowPath: string[];
}

export interface FieldOption {
  id: string;
  label: string | null;
  value: string | null;
  disabled: boolean;
  selected: boolean | null;
  locator: Locator | null;
  placeholder?: boolean;
  group?: string;
}

export const dropdownKinds = ['native', 'native-multiple', 'aria-combobox', 'custom', 'listbox', 'searchable', 'autocomplete',
  'react-select', 'unknown'] as const;
export interface DropdownMetadata {
  kind: typeof dropdownKinds[number];
  multiple: boolean;
  searchable: boolean;
  autocomplete: boolean;
  expanded: boolean;
  selected: string[];
}

export interface ScannedField {
  id: string;
  scanId: string;
  frameId: string;
  type: FieldType;
  tagName: string;
  inputType: string | null;
  role: string | null;
  label: string | null;
  labelSource: LabelSource;
  question: string | null;
  name: string | null;
  htmlId: string | null;
  placeholder: string | null;
  autocomplete: string | null;
  accessibleName: string | null;
  accessibleDescription: string | null;
  instructions?: string;
  required: boolean;
  disabled: boolean;
  readOnly: boolean;
  // An offscreen control is still rendered and can usually be scrolled into view.
  visible: boolean;
  visibility: Visibility;
  interactable: boolean;
  hasValue: boolean | null;
  /** Opaque revision for an existing value. The value itself stays in the content script. */
  valueRevision?: string;
  optionsStatus: 'available' | 'deferred' | 'unresolved' | 'not-applicable';
  options: FieldOption[];
  dropdown?: DropdownMetadata;
  selectedOptionIds: string[];
  groupId: string | null;
  section: string | null;
  sectionId: string | null;
  formId: string | null;
  constraints: Partial<Record<'min' | 'max' | 'step' | 'minlength' | 'maxlength' | 'maxwords' | 'maxsentences' | 'pattern' | 'accept', string>>;
  invalid?: true;
  multiline?: true;
  file?: { native: boolean; multiple: boolean; maxBytes?: number };
  locators: Locator[];
  order: number;
  source: 'native' | 'aria' | 'editable' | 'heuristic';
  /** Strength of structural detection, independent of applicant profiles. */
  confidence: FieldConfidence;
  warnings: string[];
  adapter?: AdapterField;
}
