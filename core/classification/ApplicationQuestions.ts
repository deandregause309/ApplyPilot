import type { AnswerOverride, AutofillPlan, PlanEntry } from '../../models/classification';
import { incompleteQuestionWarning, type ScannedField } from '../../models/field';
import type { ScanResult } from '../../models/scanner';
import { manualOnly } from '../execution/ElementResolver';
import { referenceContext } from './AliasRegistry';
import { isMultiline, questionCategory } from './FreeText';
import { normalizeText } from './TextNormalizer';
import { traceScan } from '../../lib/messaging/ScanTrace';
import { protectedQuestion } from './SavedAnswerContext';
import { questionBlocksAI } from './ApplicationAIPolicy';
import { ollamaPipelineRevision } from '../../models/ai';

export const questionId = (fieldId: string) => fieldId;
export const applicationId = (scan: ScanResult, pageId: string) => JSON.stringify([
  pageId, scan.application.url, scan.platform.id, scan.mappingScope, scan.job?.postingId?.value,
  ...(!scan.mappingScope && !scan.job?.postingId ? [scan.application.title, scan.application.company] : []),
]);

function questionDetails(field: ScannedField) {
  const wording = field.question ?? field.label ?? field.accessibleName;
  const text = normalizeText(wording ?? '');
  const helper = field.accessibleDescription && !text.includes(normalizeText(field.accessibleDescription)) ?
    field.accessibleDescription : undefined;
  const instructions = field.instructions && ![text, normalizeText(helper ?? '')].some((part) =>
    part.includes(normalizeText(field.instructions!))) ? field.instructions : undefined;
  return { wording, helper, instructions };
}

export function questionText(field: ScannedField) {
  const { wording, helper, instructions } = questionDetails(field);
  return [wording, helper, instructions].filter(Boolean).join('\n');
}

export function readableQuestion(field: ScannedField) {
  const wording = field.question ?? field.label ?? field.accessibleName;
  if (!wording || !field.warnings.includes(incompleteQuestionWarning)) return wording;
  // A complete preceding request can be answered without reconstructing an unfinished instruction.
  const complete = wording.replace(/(?:\.{3}|…)(?:\s*(?:read|show|see) more)?\s*$/i, '').trim();
  let lastRequest = 0;
  for (const match of complete.matchAll(/[?](?=\s|$)|[.!](?=\s+(?:[A-Z]|$)|$)/g)) lastRequest = match.index + 1;
  const request = complete.slice(0, lastRequest).trim();
  return /\?|^(?:describe|explain|tell|share|give|provide|list|walk)\b/i.test(request) ? request : null;
}

export function textareaExclusion(field: ScannedField, entry?: Pick<PlanEntry, 'original' | 'classification'>) {
  const text = normalizeText([questionText(field), field.section, field.name, field.htmlId, field.placeholder, field.autocomplete].join(' '));
  if (!isMultiline(field) || !['textarea', 'editable'].includes(field.type) || field.dropdown) return 'Unsupported control';
  if (!field.visible) return 'Hidden field';
  if (field.disabled) return 'Disabled field';
  if (field.readOnly) return 'Read-only field';
  if (!field.interactable) return 'Field is unavailable';
  if (field.hasValue !== false) return field.hasValue ? 'Existing answer' : 'Value could not be checked';
  // A required field can already show a missing-value error.
  if (field.invalid && !field.required || field.adapter?.invalid) return 'Field needs website validation';
  if (questionBlocksAI(field)) return 'Employer restricts AI assistance';
  if (manualOnly(field) || entry?.original.sensitive || entry?.classification.sensitive ||
    entry?.original.category === 'Personal' || entry?.classification.category === 'Personal' ||
    protectedQuestion(text) || referenceContext.test(text) ||
    /\b(salary|compensation|email address|phone number|(?:street|mailing) address|postal code|first name|last name|full name|permission|signature|disclose|(?:verify|confirm) (?:your )?identity|(?:i|you) (?:agree|declare|attest))\b/.test(text)) return 'Requires a manual answer';
  if (!readableQuestion(field) || field.labelSource === 'unknown' || field.labelSource === 'attribute' || !questionText(field)) {
    return 'Employer question wording is unavailable or incomplete';
  }
}

export function aiEligible(field: ScannedField, entry?: Pick<PlanEntry, 'original' | 'classification'>) {
  return textareaExclusion(field, entry) === undefined;
}

export function questionRevision(field: ScannedField) {
  return JSON.stringify([field.frameId, field.formId, field.sectionId, field.type, field.tagName, field.role,
    field.name, field.htmlId, field.label, field.question, field.accessibleName, field.accessibleDescription,
    field.instructions, field.required, field.warnings.includes(incompleteQuestionWarning),
    Object.entries(field.constraints).sort(([a], [b]) => a.localeCompare(b))]);
}

export interface ApplicationQuestion {
  id: string;
  fieldId: string;
  frameId: string;
  text: string;
  originalQuestion: string;
  helperText?: string;
  instructions?: string;
  category: ReturnType<typeof questionCategory>;
  required: boolean;
  constraints: ScannedField['constraints'];
  section: string | null;
  status: PlanEntry['status'] | 'unanswered';
  approvedAnswer?: string;
  aiEligible: boolean;
  hasValue: boolean;
  revision: string;
  answerablePrompt?: string;
}

export function collectApplicationQuestions(scan: ScanResult, plan?: AutofillPlan): ApplicationQuestion[] {
  if (plan && plan.scope.scanId !== scan.id) return [];
  const entries = new Map(plan?.entries.map((entry) => [entry.fieldId, entry]));
  const frames = new Set(scan.frames.filter(({ access }) => access === 'accessible').map(({ id }) => id));
  return scan.fields.flatMap((field) => {
    if (field.scanId !== scan.id || !frames.has(field.frameId) || !isMultiline(field) ||
      !field.visible || !field.interactable || field.disabled || field.readOnly || field.hasValue !== false) return [];
    try {
      const entry = entries.get(field.id);
      const text = questionText(field);
      if (!text || manualOnly(field)) return [];
      const { wording, helper, instructions } = questionDetails(field);
      return [{
        id: questionId(field.id), fieldId: field.id, frameId: field.frameId, text, category: questionCategory(text),
        originalQuestion: wording ?? text,
        helperText: helper,
        instructions, required: field.required, constraints: field.constraints,
        section: field.section, status: entry?.status ?? 'unanswered',
        approvedAnswer: entry?.reviewStatus === 'approved' ? entry.formatted ?? undefined : undefined,
        aiEligible: aiEligible(field, entry), hasValue: field.hasValue, revision: questionRevision(field),
        ...(field.warnings.includes(incompleteQuestionWarning) && { answerablePrompt: readableQuestion(field) ?? undefined }),
      }];
    } catch (error) {
      traceScan('question-collection-failed', { scanId: scan.id, frameId: field.frameId }, error);
      return [];
    }
  });
}

export function scopedOverride(override: AnswerOverride | undefined, field: ScannedField, appId: string, profileId: string | null,
  profileRevision: string | null, documentRevision?: string, jobRevision?: string) {
  const proposal = override?.proposal;
  if (proposal && (proposal.questionId !== questionId(field.id) || proposal.fieldId !== field.id ||
    proposal.applicationId !== appId || proposal.profileId !== profileId)) return undefined;
  if (override?.source === 'ai-generated' && proposal?.provider?.id === 'OLLAMA_LOCAL' && proposal.updatedAt !== proposal.createdAt) {
    // Older versions kept the AI source on drafts after the applicant changed their text.
    return { ...override, source: 'override' as const, proposal: undefined };
  }
  if ((override?.source === 'imported' || override?.source === 'ai-generated') &&
    (!proposal || proposal.profileRevision !== profileRevision || proposal.documentRevision !== documentRevision || proposal.questionRevision !== questionRevision(field) ||
      !aiEligible(field))) return undefined;
  if (override?.source === 'ai-generated' && proposal?.provider?.id === 'OLLAMA_LOCAL' &&
    (proposal.pipelineRevision !== ollamaPipelineRevision || jobRevision !== undefined && proposal.jobRevision !== jobRevision)) return undefined;
  return override;
}
