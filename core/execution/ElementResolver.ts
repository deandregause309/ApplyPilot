import type { OperationStatus } from '../../models/execution';
import type { ScannedField } from '../../models/field';
import { normalizeText } from '../classification/TextNormalizer';
import { restrictedQuestion } from '../classification/AliasRegistry';
import { excludedElement } from '../scanner/FieldDetector';
import { captureFieldIdentity, sameFieldIdentity } from '../scanner/FieldIdentity';
import type { createFormScanner } from '../scanner/FormScanner';
import { createVisibilityDetector } from '../scanner/VisibilityDetector';
import { isMultiline } from '../classification/FreeText';
import { protectedDropdown } from '../scanner/Dropdown';

export type ScanSnapshot = ReturnType<ReturnType<typeof createFormScanner>['scan']>;
export type LiveField = NonNullable<ReturnType<ScanSnapshot['liveFields']['get']>>;
export class ControlError extends Error {
  constructor(public readonly status: OperationStatus) { super(status); }
}

export const isConnected = (element: Element, document: Document) => {
  if (!element.isConnected) return false;
  let owner = element.ownerDocument;
  while (owner !== document) {
    const frame = owner.defaultView?.frameElement as HTMLIFrameElement | null | undefined;
    if (!frame?.isConnected || frame.contentDocument !== owner) return false;
    owner = frame.ownerDocument;
  }
  return true;
};

export function isInteractable(element: Element) {
  if (element.matches(':disabled,[readonly],[aria-readonly="true"],input[type="hidden"],input[type="password"]') ||
    element.closest('[aria-disabled="true"],[inert]')) return false;
  const visibility = createVisibilityDetector()(element);
  return visibility === 'visible' || visibility === 'offscreen';
}

export function unresolvedCombobox(field: ScannedField) {
  return field.dropdown?.kind === 'unknown' && !field.adapter?.control ||
    field.type === 'combobox' && field.optionsStatus === 'unresolved' && !field.adapter?.control;
}

export function manualOnly(field: ScannedField, labels = '') {
  const wording = normalizeText([field.label, field.question, field.section, field.name, field.htmlId, field.autocomplete, labels,
    ...(isMultiline(field) ? [field.accessibleName, field.accessibleDescription, field.instructions, field.placeholder] : [])].join(' '));
  return field.type === 'file' || field.type === 'unsupported' || unresolvedCombobox(field) || Boolean(field.adapter?.manual) ||
    restrictedQuestion(wording) !== null || Boolean(field.dropdown && protectedDropdown(wording)) || isMultiline(field) &&
    /\b(consent|attest|legally declare|voluntary disclosure|protected veteran|identify as|medical history|medical conditions?|diagnosis|genetic information|pregnancy status|national insurance number|taxpayer identification|alien registration)\b/.test(wording);
}

export function createElementResolver(document: Document, initial: ScanSnapshot, rescan: () => ScanSnapshot) {
  // Keep the original scope, including the actual root and form objects. A fresh
  // scan can recover a replaced control within that scope, never an unrelated form.
  const replacements = new Map<string, LiveField>();
  return {
    original: (id: string) => initial.liveFields.get(id),
    resolve(id: string): LiveField {
      const original = initial.liveFields.get(id);
      const expected = original?.identity;
      if (!original || !expected) throw new ControlError('TARGET_NOT_FOUND');
      const current = replacements.get(id) ?? original;
      if (isConnected(current.element, document)) {
        const actual = captureFieldIdentity(current.element, current.groupContainer);
        if (!sameFieldIdentity(expected, actual) || excludedElement(current.element)) throw new ControlError('STALE_PLAN');
        if (current.optionElements.every((node) => isConnected(node, document))) return current;
      }
      // Replacing an indexed record can reuse the same IDs for different rows.
      // Require another approved binding when the record's original control disappears.
      if (original.field.adapter?.record) throw new ControlError('STALE_PLAN');
      const selectors = original.field.locators.filter(({ strategy }) => ['id', 'name', 'test-attribute', 'form', 'section'].includes(strategy));
      const found = new Set<Element>();
      for (const { selector } of selectors) {
        const matches = expected.root.querySelectorAll(selector);
        if (matches.length > 1) throw new ControlError('AMBIGUOUS_TARGET');
        if (matches[0]) found.add(matches[0]);
      }
      if (found.size > 1) throw new ControlError('AMBIGUOUS_TARGET');
      const live = [...rescan().liveFields.values()].filter((candidate) =>
        (found.has(candidate.element) || candidate.element === current.element) &&
        candidate.field.frameId === original.field.frameId && candidate.field.type === original.field.type &&
        sameFieldIdentity(expected, candidate.identity));
      if (live.length !== 1) throw new ControlError(live.length ? 'AMBIGUOUS_TARGET' : 'TARGET_NOT_FOUND');
      replacements.set(id, live[0]!);
      return live[0]!;
    },
  };
}
