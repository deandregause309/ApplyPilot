import type { AnalysisSettings, AnswerOverride, ApprovedMapping, AutofillPlan, Classification, RecordBinding } from '../../models/classification';
import type { ScannedField } from '../../models/field';
import type { ApplicantProfile } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import { classifyField, selectSemantic } from './FieldClassifier';
import { recordKey, suggestRecordBinding } from './ProfileFieldMapper';
import { resolveAnswer } from './AnswerResolver';

export function planScope(scan: ScanResult, tabId: number, documentId: string, profile: ApplicantProfile | null): AutofillPlan['scope'] {
  return { tabId, documentId, scanId: scan.id, profileId: profile?.id ?? null, profileUpdatedAt: profile?.updatedAt ?? null };
}

export const planKey = (scope: AutofillPlan['scope']) =>
  JSON.stringify([scope.tabId, scope.documentId, scope.scanId, scope.profileId, scope.profileUpdatedAt]);

interface PlanInputs {
  scan: ScanResult;
  tabId: number;
  documentId: string;
  profile: ApplicantProfile | null;
  settings: AnalysisSettings;
  mappings: ApprovedMapping[];
}

interface ReviewInputs {
  overrides?: Partial<Record<string, AnswerOverride>>;
  bindings?: Partial<Record<string, RecordBinding | null>>;
}

function classifyScan(scan: ScanResult, settings: AnalysisSettings, mappings: ApprovedMapping[]) {
  let origin: string | null = null;
  try {
    const url = new URL(scan.application.url ?? '');
    if (url.protocol === 'https:' || url.protocol === 'http:') origin = url.origin;
  } catch { /* No trustworthy origin is available for mapping reuse. */ }
  const scopeContext = new Map<string, Set<string>>();
  const contextKey = (field: ScanResult['fields'][number]) => {
    const boundary = field.sectionId ?? field.groupId;
    return boundary ? [field.frameId, field.formId ?? '', boundary].join(':') : null;
  };
  const fields = scan.fields.filter((field) => field.scanId === scan.id && scan.frames.some((frame) => frame.id === field.frameId && frame.access === 'accessible'));
  const mappingScope = scan.mappingScope;
  if (scan.platform.id === 'greenhouse' && !mappingScope) origin = null;
  for (const field of fields) {
    const key = contextKey(field);
    if (!key) continue;
    const label = field.label ?? '';
    const group = scopeContext.get(key) ?? new Set<string>();
    if (/\b(school|university|degree|graduation|field of study)\b/i.test(label)) group.add('education');
    if (/\b(previous employer|employer name|employment title|job duties|work experience)\b/i.test(label)) group.add('work experience');
    scopeContext.set(key, group);
  }
  return fields.map((field) => {
    const key = contextKey(field);
    const neighbors = key ? scopeContext.get(key) : undefined;
    const original = classifyField(field, { origin, platform: scan.platform.id, settings, mappings, mappingScope,
      neighborContext: neighbors?.size === 1 ? [...neighbors][0] : undefined });
    return { field, original };
  });
}

function assemblePlan({ scan, tabId, documentId, profile, settings }: PlanInputs,
  classified: { field: ScannedField; original: Classification }[], classificationMs: number,
  { overrides = {}, bindings = {} }: ReviewInputs): AutofillPlan {
  const scope = planScope(scan, tabId, documentId, profile);
  const started = performance.now();
  const entries = classified.map(({ field, original }) => {
    const override = overrides[field.id];
    const classification = override?.semantic ? selectSemantic(original, override.semantic) : original;
    const key = recordKey(field, classification.semantic);
    const binding = key && Object.hasOwn(bindings, key) ? bindings[key] ?? null :
      field.adapter?.id === 'greenhouse' ? null : suggestRecordBinding(field, classification.semantic, profile);
    const answer = resolveAnswer({ field, original, classification, profile, scan, settings, binding, override });
    const reviewStatus = override?.review === 'rejected' || override?.skip ? 'rejected' as const :
      answer.status === 'READY' && override?.review === 'approved' ? 'approved' as const :
      answer.review ? 'pending' as const : 'not-required' as const;
    return { ...answer, frameId: field.frameId, scanId: scan.id, original, classification, recordKey: key, binding, reviewStatus,
      selected: answer.status === 'READY' };
  });
  const count = (status: typeof entries[number]['status']) => entries.filter((entry) => entry.status === status).length;
  const counts = { total: entries.length,
    classified: entries.filter(({ semantic }) => !['UNKNOWN', 'CUSTOM_QUESTION', 'UNSUPPORTED'].includes(semantic)).length,
    ready: count('READY'), review: entries.filter(({ reviewStatus }) => reviewStatus === 'pending').length,
    missing: count('MISSING_PROFILE_DATA'), unknown: count('UNKNOWN_FIELD'), unsupported: count('UNSUPPORTED_FIELD'), populated: count('ALREADY_FILLED') };
  return { schemaVersion: 1, id: crypto.randomUUID(), scope, entries, counts, classificationMs, resolutionMs: performance.now() - started };
}

export function prepareAutofillPlan(inputs: PlanInputs) {
  const started = performance.now();
  const classified = classifyScan(inputs.scan, inputs.settings, inputs.mappings);
  const classificationMs = performance.now() - started;
  return (review: ReviewInputs = {}) => assemblePlan(inputs, classified, classificationMs, review);
}

export function buildAutofillPlan({ overrides, bindings, ...inputs }: PlanInputs & ReviewInputs): AutofillPlan {
  return prepareAutofillPlan(inputs)({ overrides, bindings });
}

export function planDiagnostics(plan: AutofillPlan) {
  return {
    schemaVersion: plan.schemaVersion,
    counts: plan.counts,
    classificationMs: plan.classificationMs,
    resolutionMs: plan.resolutionMs,
    entries: plan.entries.map(({ semantic, status, reviewStatus, operation, classification }) =>
      ({ semantic, status, reviewStatus, operation, confidence: classification.confidence, strategy: classification.strategy })),
  };
}
