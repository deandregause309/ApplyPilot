import type { AnswerOverride, AutofillPlan, PlanEntry } from '../../models/classification';
import type { FillOperation, FillValue, ExecutionRow } from '../../models/execution';
import { fillKinds } from '../../models/execution';
import type { ScannedField } from '../../models/field';
import type { ScanResult } from '../../models/scanner';
import { blockedFields } from '../classification/SemanticFieldRegistry';
import { manualOnly } from './ElementResolver';
import { adapterFor } from '../ats/AdapterRegistry';
import { callingCode } from '../ats/GreenhouseOptions';

export interface PreparedOperation { operation: FillOperation; row: ExecutionRow; field: ScannedField }

export function approvedOperation(entry: PlanEntry, field: ScannedField, override?: AnswerOverride, phoneCode?: string): PreparedOperation | null {
  const kind = fillKinds.find((candidate) => candidate === entry.operation);
  const reviewed = entry.reviewStatus === 'approved';
  if (!kind || !entry.selected || entry.status !== 'READY' || entry.validation !== 'valid' || entry.formatted === null ||
    entry.scanId !== field.scanId || entry.fieldId !== field.id || entry.frameId !== field.frameId ||
    entry.semantic === 'UNKNOWN' || blockedFields.has(entry.original.semantic) || blockedFields.has(entry.semantic) || manualOnly(field) ||
    !field.interactable || ((entry.review || entry.classification.sensitive || field.hasValue) && !reviewed) ||
    (field.hasValue && !override?.overwrite)) return null;
  let value: FillValue;
  if (entry.optionIds.length) {
    if (entry.optionIds.some((id) => !field.options.some((option) => option.id === id && !option.disabled))) return null;
    value = { type: 'options', ids: entry.optionIds };
  } else if (kind === 'SET_CHECKBOX' && typeof entry.raw === 'boolean') {
    value = { type: 'checked', checked: entry.raw };
  } else if (kind === 'SELECT_CUSTOM_OPTION' && reviewed && field.optionsStatus === 'unresolved' &&
    (typeof entry.raw === 'string' && entry.raw.length <= 180 ||
      typeof entry.raw === 'boolean' && entry.classification.category === 'Employment eligibility' && field.adapter?.control === 'associated-combobox')) {
    value = { type: 'search', answer: typeof entry.raw === 'boolean' ? entry.raw ? 'Yes' : 'No' : entry.raw, semantic: entry.semantic };
  } else if (kind.startsWith('SET_') && kind !== 'SET_CHECKBOX' && entry.formatted.length <= 16000) {
    const code = field.adapter?.control === 'telephone' ? callingCode(phoneCode ?? '') : null;
    if (field.adapter?.control === 'telephone' && !code) return null;
    value = { type: 'text', text: entry.formatted, ...(code ? { expectedCallingCode: code } : {}) };
  } else return null;
  const ref = { id: field.id, fieldId: field.id, frameId: field.frameId };
  return { operation: { ...ref, kind, value, reviewed, overwrite: Boolean(field.hasValue && override?.overwrite && reviewed) },
    field, row: { ...ref, label: field.label ?? field.question ?? 'Unlabelled field', semantic: entry.semantic, required: field.required } };
}

const prerequisites: Record<string, string[]> = {
  STATE: ['COUNTRY'], CITY: ['COUNTRY', 'STATE'],
  EMPLOYMENT_END_DATE: ['EMPLOYMENT_START_DATE', 'CURRENTLY_EMPLOYED'],
  EMPLOYMENT_END_MONTH: ['EMPLOYMENT_START_YEAR', 'EMPLOYMENT_START_MONTH', 'CURRENTLY_EMPLOYED'],
  EMPLOYMENT_END_YEAR: ['EMPLOYMENT_START_YEAR', 'EMPLOYMENT_START_MONTH', 'CURRENTLY_EMPLOYED'],
  EDUCATION_END_DATE: ['EDUCATION_START_DATE', 'CURRENTLY_STUDYING'],
  EDUCATION_END_MONTH: ['EDUCATION_START_YEAR', 'EDUCATION_START_MONTH', 'CURRENTLY_STUDYING'],
  EDUCATION_END_YEAR: ['EDUCATION_START_YEAR', 'EDUCATION_START_MONTH', 'CURRENTLY_STUDYING'],
};

export function orderOperations(operations: PreparedOperation[]) {
  const ordered: PreparedOperation[] = [];
  const pending = operations.toSorted((left, right) => left.field.order - right.field.order);
  while (pending.length) {
    const index = pending.findIndex((item) => {
      const local = prerequisites[item.row.semantic] ?? [];
      const specialized = adapterFor(item.field.adapter?.id).dependencies?.(item.field) ?? [];
      return !pending.some((other) => item.field.frameId === other.field.frameId && item.field.formId === other.field.formId &&
        (local.includes(other.row.semantic) && item.field.sectionId === other.field.sectionId ||
        specialized.includes(other.row.semantic)));
    });
    if (index < 0) return [...ordered, ...pending];
    ordered.push(pending.splice(index, 1)[0]!);
  }
  return ordered;
}

export function preflight(plan: AutofillPlan, scan: ScanResult, tabId: number, pageId: string, profile: { id: string; updatedAt: string }) {
  const { scope } = plan;
  if (scope.tabId !== tabId || scope.documentId !== pageId || scope.scanId !== scan.id ||
    scope.profileId !== profile.id || scope.profileUpdatedAt !== profile.updatedAt) return null;
  try {
    const url = new URL(scan.application.url ?? '');
    return ['https:', 'http:'].includes(url.protocol) ? url.origin : null;
  } catch { return null; }
}
