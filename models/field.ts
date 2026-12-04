import type { AdapterField } from './ats';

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
  required: boolean;
  disabled: boolean;
  readOnly: boolean;
  // An offscreen control is still rendered and can usually be scrolled into view.
  visible: boolean;
  visibility: Visibility;
  interactable: boolean;
  hasValue: boolean | null;
  optionsStatus: 'available' | 'unresolved' | 'not-applicable';
  options: FieldOption[];
  selectedOptionIds: string[];
  groupId: string | null;
  section: string | null;
  sectionId: string | null;
  formId: string | null;
  constraints: Partial<Record<'min' | 'max' | 'step' | 'minlength' | 'maxlength' | 'pattern' | 'accept', string>>;
  locators: Locator[];
  order: number;
  source: 'native' | 'aria' | 'editable' | 'heuristic';
  /** Strength of structural detection, independent of applicant profiles. */
  confidence: FieldConfidence;
  warnings: string[];
  adapter?: AdapterField;
}
