import type { AnswerOverride, AutofillPlan, PlanEntry } from '../../models/classification';
import type { FillOperation, FillValue, ExecutionRow } from '../../models/execution';
import { fillKinds } from '../../models/execution';
import type { ScannedField } from '../../models/field';
import type { ScanResult } from '../../models/scanner';
import { blockedFields } from '../classification/SemanticFieldRegistry';
import { manualOnly } from './ElementResolver';
import { adapterFor } from '../ats/AdapterRegistry';
import { isMultiline, validateFreeText } from '../classification/FreeText';
import { callingCode } from '../ats/GreenhouseOptions';
import { isProfessionalUrl, professionalUrlForLabel, professionalUrlWarning } from '../classification/ProfessionalUrl';
import { aiEligible } from '../classification/ApplicationQuestions';
import { attachmentCategory } from '../documents/Attachment';

export interface PreparedOperation { operation: FillOperation; row: ExecutionRow; field: ScannedField }

export function approvedOperation(entry: PlanEntry, field: ScannedField, override?: AnswerOverride, phoneCode?: string,
  automaticTextarea = false): PreparedOperation | null {
  const kind = fillKinds.find((candidate) => candidate === entry.operation);
  const reviewed = entry.reviewStatus === 'approved';
  const ref = { id: field.id, fieldId: field.id, frameId: field.frameId };
  const row = { ...ref, label: field.label ?? field.question ?? 'Unlabelled field', semantic: entry.semantic, required: field.required };
  if (kind === 'ATTACH_FILE') {
    const attachment = entry.attachment;
    if (!attachment || !field.file?.native || !field.interactable || attachmentCategory(field) !== attachment.category ||
      entry.status !== 'READY' || entry.validation !== 'valid' || !entry.selected || entry.scanId !== field.scanId ||
      entry.fieldId !== field.id || entry.frameId !== field.frameId) return null;
    return { operation: { ...ref, kind, reviewed: true, overwrite: field.hasValue === true, attachment,
      value: { type: 'document', reference: attachment } }, field, row };
  }
  const automatic = automaticTextarea && entry.source === 'ai-generated' &&
    (kind === 'SET_TEXTAREA' || kind === 'SET_CONTENTEDITABLE') && aiEligible(field, entry);
  if ((entry.source === 'ai-generated' || entry.source === 'imported') && (!aiEligible(field, entry) || !reviewed && !automatic)) return null;
  if (!kind || !entry.selected || entry.status !== 'READY' || entry.validation !== 'valid' || entry.formatted === null ||
    entry.scanId !== field.scanId || entry.fieldId !== field.id || entry.frameId !== field.frameId ||
    (entry.semantic === 'UNKNOWN' && !(field.dropdown && reviewed) && (!isMultiline(field) || !reviewed && !automatic && entry.source !== 'saved-answer')) ||
    blockedFields.has(entry.original.semantic) || blockedFields.has(entry.semantic) || manualOnly(field) ||
    (!field.interactable && !(entry.optionDiscovery && field.visible && field.tagName === 'select' && !field.readOnly)) ||
    ((entry.review || entry.classification.sensitive || field.hasValue) && !reviewed) ||
    (field.hasValue && !override?.overwrite && !field.dropdown?.multiple)) return null;
  if (isMultiline(field) && entry.formatted !== '' && validateFreeText(entry.formatted, field.constraints)) return null;
  const linkSemantic = professionalUrlForLabel(field.label) ?? (isProfessionalUrl(entry.original.semantic) ? entry.original.semantic : entry.semantic);
  if (entry.formatted && professionalUrlWarning(entry.formatted, linkSemantic)) return null;
  let value: FillValue;
  if (entry.optionIds.length) {
    if (entry.optionIds.some((id) => !field.options.some((option) => option.id === id && !option.disabled))) return null;
    value = { type: 'options', ids: entry.optionIds, ...(entry.partialOptions ? { partial: true } : {}) };
  } else if (kind === 'SET_CHECKBOX' && typeof entry.raw === 'boolean') {
    value = { type: 'checked', checked: entry.raw };
  } else if (['SELECT_CUSTOM_OPTION', 'SELECT_OPTION', 'SELECT_MULTIPLE'].includes(kind) && reviewed &&
    (entry.optionDiscovery || kind === 'SELECT_CUSTOM_OPTION' && field.optionsStatus === 'deferred')) {
    const answers = (Array.isArray(entry.raw) ? entry.raw : [entry.raw]).flatMap((item) =>
      typeof item === 'string' || typeof item === 'number' ? [String(item)] :
        typeof item === 'boolean' && field.adapter?.control === 'associated-combobox' ? [item ? 'Yes' : 'No'] : []);
    if (!answers.length || answers.length > 8 || answers.some((item) => !item.length || item.length > 180)) return null;
    value = { type: 'search', answer: answers[0]!, semantic: entry.semantic, country: entry.optionCountry?.slice(0, 80),
      ...(answers.length > 1 ? { additional: answers.slice(1) } : {}) };
  } else if (kind.startsWith('SET_') && kind !== 'SET_CHECKBOX' && entry.formatted.length <= 16000) {
    const code = field.adapter?.control === 'telephone' ? callingCode(phoneCode ?? '') : null;
    if (field.adapter?.control === 'telephone' && !code) return null;
    value = { type: 'text', text: entry.formatted, ...(code ? { expectedCallingCode: code } : {}),
      ...(entry.source === 'ai-generated' ? { documentContextRevision: entry.proposal?.documentRevision ?? '' } : {}),
      ...(entry.savedAnswerId && entry.savedMatch && entry.savedAnswerRevision ? {
        savedAnswer: { id: entry.savedAnswerId, match: entry.savedMatch, revision: entry.savedAnswerRevision },
      } : {}) };
  } else return null;
  return { operation: { ...ref, kind, value, reviewed, overwrite: Boolean(field.hasValue && override?.overwrite && reviewed) },
    field, row };
}

const prerequisites: Record<string, string[]> = {
  STATE: ['COUNTRY'], CITY: ['COUNTRY', 'STATE'],
  CURRENT_LOCATION: ['COUNTRY', 'STATE'],
  FIELD_OF_STUDY: ['EDUCATION_DEGREE'],
  EMPLOYMENT_END_DATE: ['EMPLOYMENT_START_DATE', 'CURRENTLY_EMPLOYED'],
  EMPLOYMENT_END_MONTH: ['EMPLOYMENT_START_YEAR', 'EMPLOYMENT_START_MONTH', 'CURRENTLY_EMPLOYED'],
  EMPLOYMENT_END_YEAR: ['EMPLOYMENT_START_YEAR', 'EMPLOYMENT_START_MONTH', 'CURRENTLY_EMPLOYED'],
  EDUCATION_END_DATE: ['EDUCATION_START_DATE', 'CURRENTLY_STUDYING'],
  EDUCATION_END_MONTH: ['EDUCATION_START_YEAR', 'EDUCATION_START_MONTH', 'CURRENTLY_STUDYING'],
  EDUCATION_END_YEAR: ['EDUCATION_START_YEAR', 'EDUCATION_START_MONTH', 'CURRENTLY_STUDYING'],
};

export function orderOperations(operations: PreparedOperation[]) {
  const ordered: PreparedOperation[] = [];
  const pending = operations.toSorted((left, right) => Number(left.operation.kind === 'ATTACH_FILE') -
    Number(right.operation.kind === 'ATTACH_FILE') || left.field.order - right.field.order);
  while (pending.length) {
    const index = pending.findIndex((item) => {
      const local = prerequisites[item.row.semantic] ?? [];
      const specialized = adapterFor(item.field.adapter?.id).dependencies?.(item.field) ?? [];
      return !pending.some((other) => item.field.frameId === other.field.frameId && item.field.formId === other.field.formId &&
        (local.includes(other.row.semantic) && (item.field.sectionId === other.field.sectionId ||
          ['STATE', 'CITY', 'CURRENT_LOCATION'].includes(item.row.semantic) && Boolean(item.field.formId)) ||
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
