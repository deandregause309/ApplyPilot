import type { ScannedField } from '../../models/field';
import { applicationDocumentUrl } from '../applications/identity';
import { attr, rootOf } from './DOM';
import { containerLabel, createLabelExtractor } from './LabelExtractor';
import { formFor, sectionFor, type SectionContext } from './SectionDetector';

export function fieldIdentity(element: Element, labels: Pick<ScannedField, 'label' | 'question' | 'instructions' | 'accessibleDescription'>,
  groupLabel: string | null, section: SectionContext | null, form: Element | null) {
  return {
    root: rootOf(element), documentUrl: element.ownerDocument.URL, form, section: section?.element ?? null,
    label: groupLabel || labels.label, question: groupLabel || labels.question, sectionLabel: section?.label ?? null,
    instructions: labels.instructions,
    tag: element.localName, type: attr(element, 'type'), role: attr(element, 'role'),
    id: attr(element, 'id'), name: attr(element, 'name'), autocomplete: attr(element, 'autocomplete'),
  };
}

export function sameFieldIdentity(original: ReturnType<typeof fieldIdentity>, current: ReturnType<typeof fieldIdentity>) {
  return (Object.keys(original) as (keyof typeof original)[]).every((key) => original[key] === current[key] || key === 'documentUrl' &&
    applicationDocumentUrl(original.documentUrl) === applicationDocumentUrl(current.documentUrl));
}

export function captureFieldIdentity(element: Element, group: Element | null) {
  return fieldIdentity(element, createLabelExtractor()(element, group), group && containerLabel(group), sectionFor(element), formFor(element));
}
