import type { AnalysisSettings, AnswerOverride, ApprovedMapping, AutofillPlan, Classification, RecordBinding } from '../../models/classification';
import type { ScannedField } from '../../models/field';
import { profileContextRevision, type ApplicantProfile } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import { classifyField, selectSemantic } from './FieldClassifier';
import { recordKey, suggestRecordBinding } from './ProfileFieldMapper';
import { resolveAnswer } from './AnswerResolver';
import { applicationId, scopedOverride } from './ApplicationQuestions';
import { applicationBlocksAI, questionBlocksAI } from './ApplicationAIPolicy';
import { normalizeText } from './TextNormalizer';
import { contextOf, referenceContext } from './AliasRegistry';
import { activeDocument } from '../../models/document';
import { defaultSavedAnswerPreferences } from '../../models/saved-answer';
import { profileAnswerContext, resumeAnswerContext } from './SavedAnswerContext';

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
  documents?: Parameters<typeof resolveAnswer>[0]['documents'] & { loaded?: boolean };
  documentRevision?: string;
  jobRevision?: string;
  savedResumeContext?: string;
}

interface ReviewInputs {
  overrides?: Partial<Record<string, AnswerOverride>>;
  bindings?: Partial<Record<string, RecordBinding | null>>;
  automaticTextarea?: string;
}


function classifyScan(scan: ScanResult, settings: AnalysisSettings, mappings: ApprovedMapping[]) {
  let origin: string | null = null;
  try {
    const url = new URL(scan.application.url ?? '');
    if (url.protocol === 'https:' || url.protocol === 'http:') origin = url.origin;
  } catch { /* No trustworthy origin is available for mapping reuse. */ }
  const scopeContext = new Map<string, Set<string>>();
  const contacts = new Map<string, { bareNames: number; email: boolean; otherName: boolean }>();
  const contextKey = (field: ScanResult['fields'][number]) => {
    const boundary = field.sectionId ?? field.groupId;
    return boundary ? [field.frameId, field.formId ?? '', boundary].join(':') : null;
  };
  const fields = scan.fields.filter((field) => field.scanId === scan.id && scan.frames.some((frame) => frame.id === field.frameId && frame.access === 'accessible'));
  const contactKey = (field: ScanResult['fields'][number]) => field.formId || field.sectionId
    ? JSON.stringify([field.frameId, field.formId, field.formId ? null : field.sectionId]) : null;
  const mappingScope = scan.mappingScope;
  if ((scan.platform.id === 'greenhouse' || scan.platform.id === 'lever') && !mappingScope) origin = null;
  for (const field of fields) {
    const formKey = contactKey(field);
    const applicantSection = ['general', 'preferences'].includes(contextOf(field.section));
    if (formKey && field.visible && applicantSection && !referenceContext.test(normalizeText([field.section, field.label, field.name].join(' ')))) {
      const contact = contacts.get(formKey) ?? { bareNames: 0, email: false, otherName: false };
      const wording = normalizeText(field.label ?? field.accessibleName);
      if (field.type === 'text' && wording === 'name') contact.bareNames++;
      if (field.type === 'email' || /^(?:email|email address|contact email|applicant email)$/.test(wording)) contact.email = true;
      if (/^(?:(?:(?:legal|applicant|candidate|your) )?(?:(?:first|last|given|family|full) name|surname|forename)|(?:applicant|candidate|your|legal|full legal|legal full) name)$/.test(wording)) {
        contact.otherName = true;
      }
      contacts.set(formKey, contact);
    }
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
    const formKey = contactKey(field);
    const contact = formKey ? contacts.get(formKey) : undefined;
    const original = classifyField(field, { origin, platform: scan.platform.id, settings, mappings, mappingScope, company: scan.application.company,
      applicantContactName: scan.application.status === 'detected' && contact?.bareNames === 1 && contact.email && !contact.otherName,
      neighborContext: neighbors?.size === 1 ? [...neighbors][0] : undefined });
    return { field, original };
  });
}

function assemblePlan({ scan, tabId, documentId, profile, settings, documents, documentRevision, jobRevision, savedResumeContext }: PlanInputs,
  classified: { field: ScannedField; original: Classification }[], classificationMs: number,
  { overrides = {}, bindings = {}, automaticTextarea }: ReviewInputs): AutofillPlan {
  const scope = planScope(scan, tabId, documentId, profile);
  const started = performance.now();
  const appId = applicationId(scan, documentId);
  const aiBlocked = applicationBlocksAI(scan);
  const manualProfile = profile && { ...profile, savedAnswers: profile.savedAnswers.filter((answer) => answer.library?.source !== 'AI_GENERATED') };
  const savedContext = profile ? {
    preferences: settings.savedAnswers ?? defaultSavedAnswerPreferences,
    profileContext: profileAnswerContext(profile),
    resumeContext: documents?.loaded === false ? undefined :
      savedResumeContext ?? resumeAnswerContext(documents && activeDocument(documents.snapshot, profile.id, 'RESUME')),
  } : undefined;
  const entries = classified.map(({ field, original }) => {
    const blocksAI = aiBlocked || questionBlocksAI(field);
    const draft = overrides[field.id];
    const override = blocksAI && (draft?.source === 'ai-generated' || draft?.source === 'imported') ? undefined :
      scopedOverride(draft, field, appId, scope.profileId, profile ? profileContextRevision(profile) : null, documentRevision, jobRevision);
    const classification = override?.semantic ? selectSemantic(original, override.semantic) : original;
    const key = recordKey(field, classification.semantic);
    const binding = key && Object.hasOwn(bindings, key) ? bindings[key] ?? null :
      field.adapter?.id === 'greenhouse' ? null : suggestRecordBinding(field, classification.semantic, profile);
    const parent = classification.semantic === 'STATE' ? 'COUNTRY' : classification.semantic === 'CITY' ? 'STATE' :
      classification.semantic === 'FIELD_OF_STUDY' ? 'EDUCATION_DEGREE' : null;
    const dependent = Boolean(parent && field.dropdown && field.formId && !classification.sensitive &&
      classified.some((candidate) => candidate.field.id !== field.id && candidate.field.frameId === field.frameId &&
        candidate.field.formId === field.formId && (parent !== 'EDUCATION_DEGREE' || candidate.field.sectionId === field.sectionId) &&
        candidate.original.semantic === parent && candidate.field.dropdown && candidate.field.visible));
    const answer = resolveAnswer({ field, original, classification, profile: blocksAI ? manualProfile : profile,
      scan, settings, binding, override, documents, savedContext, dependent, automaticTextarea: field.id === automaticTextarea });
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

export function buildAutofillPlan({ overrides, bindings, automaticTextarea, ...inputs }: PlanInputs & ReviewInputs): AutofillPlan {
  return prepareAutofillPlan(inputs)({ overrides, bindings, automaticTextarea });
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
