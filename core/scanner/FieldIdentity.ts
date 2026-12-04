import { attr, rootOf } from './DOM';
import { containerLabel, createLabelExtractor } from './LabelExtractor';
import { formFor, sectionFor, type SectionContext } from './SectionDetector';

export function fieldIdentity(element: Element, labels: { label: string | null; question: string | null },
  groupLabel: string | null, section: SectionContext | null, form: Element | null) {
  return {
    root: rootOf(element), documentUrl: element.ownerDocument.URL, form, section: section?.element ?? null,
    label: groupLabel || labels.label, question: groupLabel || labels.question, sectionLabel: section?.label ?? null,
    tag: element.localName, type: attr(element, 'type'), role: attr(element, 'role'),
    id: attr(element, 'id'), name: attr(element, 'name'), autocomplete: attr(element, 'autocomplete'),
  };
}

export function captureFieldIdentity(element: Element, group: Element | null) {
  return fieldIdentity(element, createLabelExtractor()(element, group), group && containerLabel(group), sectionFor(element), formFor(element));
}
