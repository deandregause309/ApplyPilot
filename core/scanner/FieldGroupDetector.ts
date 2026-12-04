import type { ScannedField } from '../../models/field';
import { attr } from './DOM';
import type { FieldCandidate } from './FieldDetector';

type GroupId = (owner: Element, key: string) => string;

export interface LogicalField {
  candidate: FieldCandidate;
  members: FieldCandidate[];
  groupContainer: Element | null;
  choiceGroupId: string | null;
}

export function* groupFields(candidates: FieldCandidate[], idFor: (element: Element) => string, groupId: GroupId): Generator<LogicalField> {
  const groups = new Map<string, { container: Element | null; items: FieldCandidate[]; anchor: FieldCandidate }>();
  const membership = new Map<Element, string>();
  for (const field of candidates) {
    if (field.type !== 'radio' && field.type !== 'checkbox') continue;
    const { element, form } = field;
    const semantic = element.closest(field.type === 'radio' ? '[role="radiogroup"]' : '[role="group"]');
    const fieldset = element.closest('fieldset');
    const name = attr(element, 'name');
    const container = semantic ?? fieldset;
    const scope = container ?? form ?? field.owner.root;
    if (!semantic && !name) continue;
    const owner = scope.nodeType === 9 ? (scope as Document).documentElement : scope.nodeType === 11 ? (scope as ShadowRoot).host : scope as Element;
    const key = groupId(owner, [form ? idFor(form) : '-', field.type, semantic ? 'semantic' : name].join(':'));
    const group = groups.get(key) ?? { container, items: [], anchor: field };
    if (semantic === element) group.anchor = field;
    else group.items.push(field);
    groups.set(key, group);
    membership.set(element, key);
  }

  const emitted = new Set<string>();
  for (const original of candidates) {
    const key = membership.get(original.element);
    const group = key ? groups.get(key) : undefined;
    const grouped = Boolean(group && (group.items.length > 1 || group.anchor.element.matches('[role="radiogroup"]')));
    if (grouped && key && emitted.has(key)) continue;
    if (grouped && key) emitted.add(key);
    const candidate = grouped && group ? group.anchor : original;
    const members = grouped ? group?.items ?? [] : [];
    const groupContainer = grouped ? group?.container ?? null : null;
    yield { candidate, members, groupContainer, choiceGroupId: grouped ? key ?? null : null };
  }
}

export function groupDateRanges(fields: ScannedField[], sections: ReadonlyMap<string, Element>, groupId: GroupId) {
  const ranges = new Map<string, { fields: ScannedField[]; keys: Set<string> }>();
  for (const field of fields) {
    if (field.type !== 'date' && field.type !== 'month') continue;
    const section = field.sectionId ? sections.get(field.sectionId) : undefined;
    const date = /^(start|end|from|to)\b/i.exec(field.label ?? '')?.[1]?.toLowerCase();
    if (!section || !date) continue;
    const id = groupId(section, 'date-range');
    const range = ranges.get(id) ?? { fields: [], keys: new Set() };
    range.fields.push(field);
    range.keys.add(date === 'start' || date === 'from' ? 'start' : 'end');
    ranges.set(id, range);
  }
  for (const [id, range] of ranges) {
    if (range.fields.length === 2 && range.keys.size === 2) {
      for (const field of range.fields) field.groupId = id;
    }
  }
}
