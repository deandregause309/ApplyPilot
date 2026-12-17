import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import { prepareAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { aiEligible, applicationId, questionId, questionRevision, questionText, scopedOverride, textareaExclusion } from '../../core/classification/ApplicationQuestions';
import { applicationBlocksAI, employerAIRestriction } from '../../core/classification/ApplicationAIPolicy';
import { isMultiline, normalizeMultiline, validateFreeText } from '../../core/classification/FreeText';
import { answerQuestion, applicationSavedAnswer, protectedQuestion, resumeAnswerContext, savedScopeWarning } from '../../core/classification/SavedAnswerContext';
import { findSavedDuplicates } from '../../core/classification/SavedAnswerMatcher';
import { autofillGenerationQuestions, canRefreshOllamaDraft, generationJobRevision, maxApplicantNotesLength, prepareGeneration } from '../../core/ai/AnswerGeneration';
import { isGeneratedExecution, retainedGenerationProgress, startGeneration, type GenerationSession } from '../../core/ai/GenerationSession';
import { readGenerationPreferences, saveGenerationSession } from '../../lib/storage/ai';
import { browser } from 'wxt/browser';
import type { AutofillPhase } from '../../core/ai/AutofillWorkflow';
import { traceAutofill } from '../../lib/messaging/AutofillTrace';
import { manualOnly } from '../../core/execution/ElementResolver';
import { approvedOperation, type PreparedOperation } from '../../core/execution/Preflight';
import { failedOperation } from '../../lib/execution/ExecutionCoordinator';
import { mappingRepository } from '../../lib/storage/classification';
import { traceScan } from '../../lib/messaging/ScanTrace';
import { profileRepository } from '../../lib/storage/profiles';
import type { AnswerOverride, AutofillPlan, PlanEntry, RecordBinding, ResolutionStatus } from '../../models/classification';
import type { ExecutionSession } from '../../models/execution';
import { fieldTypes, incompleteQuestionWarning, type ScannedField } from '../../models/field';
import { profileContextRevision, type ApplicantProfile, type SavedAnswer } from '../../models/profile';
import { defaultSavedAnswerPreferences, type AnswerScope } from '../../models/saved-answer';
import type { ScanResult } from '../../models/scanner';
import { AutofillActions, type ScanActionButton } from '../autofill/AutofillActions';
import { inputClass, secondaryButton } from '../profiles/controls';
import { ProposalCard, statusLabels } from './ProposalCard';
import { reviewAnswerIdentity, reviewFieldIdentity } from './ReviewRevision';
import type { AnalysisStorageState } from './use-analysis-storage';
import { useAnswerDrafts } from './use-answer-drafts';
import { resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { applicationResumeIdentity } from '../../core/documents/ApplicationResumeIdentity';
import { readApplicationResumes, type ApplicationResumes } from '../../lib/storage/application-resumes';
import { resumeAssociationKey, resumeAssociationRevision } from '../../lib/storage/resume-associations';
import type { ApplicationResumeScope } from '../../models/application-resume';
import { resumeCaptureTimeout } from '../../lib/messaging/application-resume';
import { documentRepository, readDocumentPreferences } from '../../lib/storage/documents';
import type { DocumentsState } from '../resumes/use-documents';
import { ResumeContextDiagnostics } from '../resumes/ResumeContextDiagnostics';
import { CurrentAnswerSave } from './SavedAnswerActions';
import type { TrackPreparation } from '../../lib/applications/preparation';
import { ollamaPipelineRevision, type TextareaAutofillMode } from '../../models/ai';
import type { GenerationPreferences } from '../../models/ai';
import { pendingApplication, registeredResumeSelection, type ApplicationQueueRow, type ApplicationRegistration } from '../../core/ai/ApplicationQueue';

const filters = ['All', 'Ready', 'Review', 'Filled', 'Manual'] as const;
const laneOrder = { Ready: 0, Review: 1, Filled: 2, All: 3, Manual: 4 };
export type AnalysisRevision = Pick<AutofillPlan, 'id' | 'counts' | 'classificationMs' | 'resolutionMs'> & { scanId: string };

function lane(entry: PlanEntry, field: ScannedField): (typeof filters)[number] {
  if (manualOnly(field) && field.type !== 'file' || entry.status === 'UNSUPPORTED_FIELD' || entry.status === 'NOT_INTERACTABLE') return 'Manual';
  if (entry.status === 'READY') return 'Ready';
  if (entry.status === 'ALREADY_FILLED') return 'Filled';
  if (entry.status === 'SKIPPED') return 'All';
  return 'Review';
}

export function AnalysisPanel({ scan, page, profile, storage, documents, execute, executing, session, newFields, onClassified,
  highlight, stop, undo, reanalyze, remaining, advanced, recovery, trackPreparation, scanButton, generation, generationBusy, refreshScan, priorUndo,
  includeResume, textareaMode = 'ALL_TEXTAREAS', applicationResumes, undoGenerated, localExecutions, pageReadOnly,
  queueJob, generationPreferences, authorizeAttachments, autoStart, clearAutoStart }: {
  scan: ScanResult;
  page: { tabId: number; windowId: number; documentId: string; browserDocumentId?: string; url?: string };
  profile: ApplicantProfile | null;
  storage: AnalysisStorageState;
  documents: DocumentsState;
  execute: (plan: AutofillPlan, operations: PreparedOperation[], verifying?: () => void, executionScan?: ScanResult) => Promise<ExecutionSession | undefined>;
  executing: boolean;
  pageReadOnly?: boolean;
  session: ExecutionSession | null;
  localExecutions: readonly ExecutionSession[];
  newFields: ReadonlySet<string>;
  onClassified: (revision: AnalysisRevision) => void;
  highlight: (id: string) => void;
  stop: () => void;
  undo: () => void;
  reanalyze: () => void;
  remaining: number;
  advanced: ReactNode;
  recovery?: { label: string; run: () => void };
  trackPreparation?: TrackPreparation;
  generation: GenerationSession | null;
  generationBusy: boolean;
  refreshScan: () => Promise<ScanResult | null>;
  priorUndo: boolean;
  scanButton: ScanActionButton;
  includeResume?: boolean;
  applicationResumes?: ApplicationResumes;
  undoGenerated?: () => Promise<ScanResult | null>;
  queueJob?: ApplicationQueueRow;
  generationPreferences?: GenerationPreferences;
  authorizeAttachments: (operations: PreparedOperation[], origin: string) => Promise<boolean | 'stale'>;
  textareaMode?: TextareaAutofillMode;
  autoStart?: boolean;
  clearAutoStart?: () => void;
}) {
  const appId = applicationId(scan, page.documentId);
  const { drafts, updateMany, storageError, loaded: draftsLoaded } = useAnswerDrafts(page.tabId, JSON.stringify([appId, profile?.id]), profile?.id);
  const [bindings, setBindings] = useState<Partial<Record<string, RecordBinding | null>>>({});
  const [filter, setFilter] = useState<(typeof filters)[number]>('All');
  const [status, setStatus] = useState<ResolutionStatus | ''>('');
  const [category, setCategory] = useState('');
  const [confidence, setConfidence] = useState('');
  const [type, setType] = useState('');
  const [required, setRequired] = useState(false);
  const [questionFilter, setQuestionFilter] = useState('');
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [excluded, setExcluded] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [generationError, setGenerationError] = useState('');
  const [verifiedFacts, setVerifiedFacts] = useState<Record<string, string>>({});
  const [captureDiagnostics, setCaptureDiagnostics] = useState(false);
  const [fillPhase, setFillPhase] = useState<AutofillPhase>('IDLE');
  const { settings, mappings } = storage.data;
  const { savedAnswers, ...classificationSettings } = settings;
  const savedSettings = savedAnswers ?? defaultSavedAnswerPreferences;
  const savedRevision = JSON.stringify(savedSettings);
  const revision = JSON.stringify([classificationSettings, mappings.map(({ id, semantic, updatedAt }) => [id, semantic, updatedAt])]);
  const profileRevision = profile ? profileContextRevision(profile) : undefined;
  const resumeDecision = profile ? resolveApplicationResume(applicationResumes ?? {}, documents.snapshot, profile.id, documents.preferences, includeResume === true) : undefined;
  const resumeSelection = resumeDecision?.available?.source === 'ATTACHED' || !resumeDecision?.available && applicationResumes?.attachment?.status !== 'removed'
    ? applicationResumes?.attachment ?? applicationResumes?.fallback : applicationResumes?.fallback;
  const diagnosticResume = resumeDecision?.available?.document ?? resumeSelection?.document;
  const savedResume = documents.loaded && profile ? resumeAnswerContext(resumeDecision?.savedResume) : undefined;
  const resumeContext = resumeDecision?.context;
  const documentRevision = resumeContext?.revision;
  const manualJobDescription = applicationResumes?.jobDescription?.text;
  const jobRevision = useMemo(() => generationJobRevision(scan, manualJobDescription), [scan, manualJobDescription]);
  const aiBlocked = useMemo(() => applicationBlocksAI(scan, manualJobDescription), [scan, manualJobDescription]);
  const fields = useMemo(() => new Map(scan.fields.map((field) => [field.id, field])), [scan]);
  const prepare = useMemo(() => {
    if (!storage.loaded) return undefined;
    try {
      return prepareAutofillPlan({ scan, tabId: page.tabId, documentId: page.documentId, profile,
        settings, mappings, documents, documentRevision, jobRevision, savedResumeContext: savedResume });
    } catch (error) {
      traceScan('classification-failed', { tabId: page.tabId, scanId: scan.id }, error);
      return null;
    }
  }, [scan, page.tabId, page.documentId, profile, settings, mappings, storage.loaded, documents, documentRevision, jobRevision, savedResume]);
  const analyzed = useMemo(() => {
    if (!prepare) return undefined;
    try {
      const overrides: Record<string, AnswerOverride> = {};
      for (const [id, field] of fields) {
        const draft = drafts[id];
        if (draft?.field === reviewFieldIdentity(field)) {
          const scoped = scopedOverride(draft.override, field, appId, profile?.id ?? null, profileRevision ?? null, documentRevision, jobRevision);
          if (scoped && !(aiBlocked && (scoped.source === 'ai-generated' || scoped.source === 'imported'))) {
            overrides[id] = { ...scoped, review: scoped.review === 'rejected' ? 'rejected' : undefined };
          }
        }
      }
      const preview = prepare({ overrides, bindings });
      let approved = false;
      for (const entry of preview.entries) {
        const draft = drafts[entry.fieldId];
        const field = fields.get(entry.fieldId);
        if (field && draft?.override.review === 'approved' && overrides[entry.fieldId] &&
          draft.approval === approvalIdentity(entry, field, revision, savedRevision, profileRevision)) {
          overrides[entry.fieldId] = { ...overrides[entry.fieldId], review: 'approved' };
          approved = true;
        }
      }
      return { plan: approved ? prepare({ overrides, bindings }) : preview, overrides };
    } catch (error) {
      traceScan('answer-analysis-failed', { tabId: page.tabId, scanId: scan.id }, error);
      return null;
    }
  }, [prepare, fields, drafts, bindings, revision, savedRevision, profileRevision, profile?.id, appId, page.tabId, scan.id, documentRevision, jobRevision, aiBlocked]);
  const plan = analyzed?.plan;
  const analysisFailed = prepare === null || analyzed === null;
  const approvalReferences = useMemo(() => (plan?.entries ?? []).flatMap((entry) => {
    const proposal = analyzed?.overrides[entry.fieldId]?.proposal;
    return entry.source === 'ai-generated' && entry.reviewStatus === 'approved' && proposal?.requestId ?
      [{ requestId: proposal.requestId, questionId: proposal.questionId }] : [];
  }), [analyzed, plan]);
  useEffect(() => {
    if (draftsLoaded && !storageError && approvalReferences.length) void recordApprovals(trackPreparation, approvalReferences);
  }, [approvalReferences, draftsLoaded, storageError, trackPreparation]);
  useEffect(() => {
    if (plan) onClassified({ id: plan.id, scanId: scan.id, counts: plan.counts,
      classificationMs: plan.classificationMs, resolutionMs: plan.resolutionMs });
  }, [plan, scan.id, onClassified]);
  useEffect(() => {
    if (!plan) return;
    const used = plan.entries.filter(({ original }) => original.strategy === 'approved');
    const ids = mappings.filter((mapping) => used.some(({ original }) => mapping.fingerprint === original.fingerprint &&
      mapping.origin === original.origin && mapping.context === original.context && mapping.semantic === original.semantic)).map(({ id }) => id);
    if (ids.length) void mappingRepository.markUsed(ids).catch(() => { /* Usage timestamps are nonessential. */ });
  }, [plan, mappings]);

  const entries = (plan?.entries ?? []).flatMap((entry) => {
    const field = fields.get(entry.fieldId);
    if (!field || !field.visible && field.type !== 'file') return [];
    const override = analyzed?.overrides[field.id];
    const identity = reviewAnswerIdentity(entry, field);
    const operation = approvedOperation(entry, field, override, profile?.personal.countryCallingCode);
    return [{ entry, field, override, identity, operation, lane: lane(entry, field) }];
  }).sort((first, second) => laneOrder[first.lane] - laneOrder[second.lane]);
  const ready = entries.filter(({ operation }) => operation !== null);
  const current = profile ? { scan, tabId: page.tabId, pageId: page.documentId, profile, plan, documents: resumeContext,
    manualJobDescription, savedResumeContext: savedResume, savedPreferences: savedSettings } : undefined;
  const selected = ready.flatMap(({ field, identity, operation }) => operation && excluded[field.id] !== identity ? [operation] : []);
  const initialExecution = session === generation?.execution ? generation?.priorExecution : undefined;
  const results = new Map([...initialExecution?.results ?? [], ...session?.results ?? []].map((item) => [item.fieldId, item]));
  const failed = new Set([...results.values()].filter(failedOperation).map(({ fieldId }) => fieldId));
  const restored = new Set([...initialExecution?.restorations ?? [], ...session?.restorations ?? []]
    .filter(({ status }) => status === 'RESTORED').map(({ fieldId }) => fieldId));
  const sameApplicantContext = Boolean(generation?.request.pipelineRevision === ollamaPipelineRevision &&
    generation.request.scope.documentRevision === documentRevision && generation.request.scope.profileRevision === profileRevision &&
    generation.request.scope.jobRevision === jobRevision);
  const currentGeneration = sameApplicantContext ? generation : null;
  const generationPhase: AutofillPhase = currentGeneration?.status === 'applying' ?
    (currentGeneration.execution?.completedAt ? 'VERIFYING' : 'FILLING_TEXTAREAS') :
    currentGeneration?.processing?.stage === 'verifying' ? 'VERIFYING' :
    currentGeneration?.status === 'prompt-ready' || currentGeneration?.processing?.stage === 'queued' ? 'QUEUED' :
    currentGeneration?.processing?.stage === 'filling' ? 'FILLING_TEXTAREAS' :
    currentGeneration?.processing?.stage === 'repairing' ? 'REPAIRING' :
    currentGeneration?.status === 'response-ready' || currentGeneration?.processing?.stage === 'validating' ? 'PARSING_RESPONSE' :
    generationBusy ? 'GENERATING_AI_ANSWERS' :
    currentGeneration?.status === 'completed' && !currentGeneration.execution?.status.includes('UNDONE') ? 'COMPLETED' :
    currentGeneration?.status === 'failed' ? (currentGeneration.failureStage === 'generation' ? 'GENERATION_FAILED' : 'FAILED') :
    currentGeneration?.status === 'needs-information' || currentGeneration?.status === 'review-required' ? 'PARTIALLY_COMPLETED' :
    currentGeneration?.status === 'cancelled' ? 'CANCELLED' : 'IDLE';
  const questionRevisions = new Map([
    ...Object.entries(generation?.priorUnresolved?.revisions ?? {}),
    ...Object.entries(generation?.lateQuestionRevisions ?? {}),
    ...generation?.request.questions.map(({ id, revision }): [string, string] => [id, revision]) ?? [],
  ]);
  const currentQuestion = (id: string) => {
    const field = fields.get(id);
    return field && questionRevisions.get(id) === questionRevision(field);
  };
  const unresolvedAnswers = sameApplicantContext ? [...new Map([
    ...generation?.priorUnresolved?.answers ?? [], ...generation?.answers ?? [],
  ].map((answer) => [answer.questionId, answer])).values()].filter(({ questionId }) => currentQuestion(questionId)) : [];
  const eligible = current ? autofillGenerationQuestions(current, textareaMode, true) : [];
  const aiCount = eligible.length;
  const aiPending = aiCount > 0;
  const summary = {
    Detected: entries.length, Ready: ready.length, 'Needs review': entries.filter(({ lane }) => lane === 'Review').length,
    'Profile answers': ready.filter(({ entry }) => entry.source === 'profile' || entry.source === 'derived').length,
    'Saved ready': ready.filter(({ entry }) => entry.source === 'saved-answer').length,
    'Similar to review': entries.filter(({ entry }) => entry.status !== 'READY' && entry.savedSuggestions?.some(({ type }) => type === 'SIMILAR' || type === 'PARTIAL')).length,
    'AI approved': ready.filter(({ entry }) => entry.source === 'ai-generated').length,
    'Manual only': entries.filter(({ lane }) => lane === 'Manual').length,
    Attachments: ready.filter(({ entry }) => entry.attachment).length,
  };
  const unresolvedIssues = sameApplicantContext ? [...generation?.priorUnresolved?.issues ?? [], ...generation?.issues ?? []]
    .filter(({ questionId }) => !questionId || currentQuestion(questionId) || currentGeneration?.request.questions.some(({ id }) => id === questionId)) : [];
  const acceptedAnswers = new Set(unresolvedAnswers.filter(({ status }) => status !== 'needs_information').map(({ questionId }) => questionId));
  const questionNotes = new Map(unresolvedAnswers.flatMap((answer): [string, string][] =>
    answer.status === 'ready' ? [] : [[answer.questionId, answer.missingInformation.join(' ')]]));
  for (const { field } of entries) {
    if (field.hasValue === false && field.warnings.includes(incompleteQuestionWarning) && !questionNotes.has(field.id)) {
      questionNotes.set(field.id, incompleteQuestionWarning);
    }
  }
  for (const issue of unresolvedIssues) {
    if (issue.questionId && (issue.code === 'execution-failed' || issue.code === 'stale-scope' ||
      !acceptedAnswers.has(issue.questionId) && !questionNotes.has(issue.questionId))) {
      questionNotes.set(issue.questionId, issue.message);
    }
  }
  if (currentGeneration?.status === 'failed' || currentGeneration?.status === 'cancelled') {
    const reason = currentGeneration.error ?? (currentGeneration.status === 'cancelled' ? 'Answer generation stopped.' : undefined);
    for (const { id } of currentGeneration.request.questions) {
      if (reason && currentQuestion(id) && !questionNotes.has(id) && !currentGeneration.answers.some(({ questionId }) => questionId === id)) {
        questionNotes.set(id, reason);
      }
    }
  }
  // A direct request may include optional questions or verified facts when no résumé is available.
  const questionRetries = new Set(current && questionNotes.size ?
    autofillGenerationQuestions({ ...current, documents: undefined }, 'ALL_TEXTAREAS', true).map(({ id }) => id) : []);
  const aiExecutions = [generation?.priorExecution, generation?.execution].filter(isGeneratedExecution);
  const aiResults = new Map(aiExecutions.flatMap((run) => run?.results ?? []).map((result) => [result.fieldId, result]));
  const aiRestored = new Set(aiExecutions.flatMap((run) => run?.restorations ?? [])
    .filter(({ status }) => status === 'RESTORED').map(({ id }) => id));
  const filledAI = (id: string) => {
    const result = aiResults.get(id);
    const field = fields.get(id);
    if (result && aiRestored.has(result.id)) return false;
    const verified = result && ['FILLED', 'ALREADY_CORRECT'].includes(result.status) && result.verification === 'verified';
    const revision = generation?.filledValueRevisions?.[id] ?? (verified ? result.valueRevision : undefined);
    return Boolean(field?.hasValue && (revision ? revision === field.valueRevision : verified && !generation?.reconciledScanId));
  };
  const reviewedByField = new Map(localExecutions.toReversed().flatMap((execution) => execution.results
    .filter(({ fieldId }) => generation && drafts[fieldId]?.override.proposal?.requestId === generation.request.requestId)
    .map((result) => [result.fieldId, result] as const)));
  const restoredIds = new Set(localExecutions.flatMap(({ restorations }) =>
    restorations.filter(({ status }) => status === 'RESTORED').map(({ id }) => id)));
  const restoredReview = new Set([...reviewedByField.values()].filter(({ id }) => restoredIds.has(id)).map(({ fieldId }) => fieldId));
  const filledReview = (id: string) => reviewedByField.get(id)?.status === 'FILLED' && reviewedByField.get(id)?.verification === 'verified' &&
    !restoredReview.has(id) && fields.get(id)?.hasValue !== false;
  const aiQuestions = currentGeneration?.request.questions ?? [];
  const canRestoreAI = [generation?.execution, generation?.priorExecution].some((execution) => isGeneratedExecution(execution) &&
    execution?.results.some(({ id, fieldId, undo }) => undo && fields.get(fieldId)?.hasValue === true &&
      !execution.restorations.some((result) => result.id === id)));
  const canRegenerate = canRestoreAI && Boolean(undoGenerated) || entries.some(({ entry, field }) =>
    entry.reviewStatus === 'pending' && aiEligible(field, entry) &&
    canRefreshOllamaDraft(entry.proposal, false, undefined, true));
  const outdatedGeneration = canRestoreAI && !sameApplicantContext;
  const outdatedDraft = (fieldId: string) => {
    const proposal = drafts[fieldId]?.override.proposal;
    const field = fields.get(fieldId);
    return Boolean(proposal?.provider?.id === 'OLLAMA_LOCAL' && (proposal.pipelineRevision !== ollamaPipelineRevision ||
      proposal.documentRevision !== documentRevision || proposal.jobRevision !== jobRevision ||
      proposal.profileRevision !== profileRevision || field && proposal.questionRevision !== questionRevision(field)));
  };
  const failedAI = new Set(unresolvedIssues.flatMap(({ questionId, code }) =>
    questionId && (code === 'execution-failed' || code !== 'stale-scope' && !acceptedAnswers.has(questionId)) ? [questionId] : []));
  if (currentGeneration) for (const [id, result] of aiResults) if (failedOperation(result)) failedAI.add(id);
  for (const [id, result] of reviewedByField) {
    if (filledReview(id)) failedAI.delete(id);
    else if (failedOperation(result) && !restoredReview.has(id)) failedAI.add(id);
  }
  if (currentGeneration?.status === 'failed' && !currentGeneration.answers.length) {
    for (const { id } of aiQuestions) if (fields.get(id)?.hasValue !== true) failedAI.add(id);
  }
  const needsInformation = unresolvedAnswers.filter(({ status, questionId }) => status === 'needs_information' && fields.get(questionId)?.hasValue !== true).length;
  const partialQuestions = new Set(unresolvedAnswers.filter(({ status }) => status === 'partial_evidence').map(({ questionId }) => questionId));
  const partialEvidence = partialQuestions.size;
  const rejectedBeforeGeneration = new Set(entries.flatMap(({ field, entry }) =>
    isMultiline(field) && field.hasValue === false &&
      field.visible && field.interactable && (aiBlocked || !aiEligible(field, entry)) ? [field.id] : []));
  if ((resumeDecision?.blocked || resumeDecision?.context?.requiresResume) && current) {
    for (const { id } of autofillGenerationQuestions({ ...current, documents: undefined }, textareaMode, true)) {
      if (eligible.some((question) => question.id === id)) continue;
      rejectedBeforeGeneration.add(id);
      if (!questionNotes.has(id)) questionNotes.set(id, 'Select a resume with readable text to answer this question.');
    }
  }
  for (const issue of currentGeneration?.batchIssues ?? []) {
    if (issue.code === 'stale-scope' && issue.questionId) rejectedBeforeGeneration.add(issue.questionId);
  }
  if (currentGeneration?.failureStage === 'preflight') {
    for (const issue of currentGeneration.issues) if (issue.code === 'stale-scope' && issue.questionId) rejectedBeforeGeneration.add(issue.questionId);
  }
  const attention = entries.filter(({ entry, field, operation }) => {
    const invalid = field.invalid || field.adapter?.invalid || entry.status === 'INVALID_ANSWER';
    if (field.hasValue === true || entry.status === 'ALREADY_FILLED') return Boolean(field.invalid || field.adapter?.invalid || outdatedDraft(field.id));
    return invalid || questionNotes.has(field.id) || failed.has(field.id) || failedAI.has(field.id) ||
      !operation && (field.required || field.type === 'file' || entry.status === 'NEEDS_REVIEW' && entry.formatted !== null);
  });
  const attentionIds = new Set(attention.map(({ field }) => field.id));
  const controlsBusy = pageReadOnly || executing || starting || generationBusy || Boolean(recovery) || !draftsLoaded || !documents.loaded || storageError;
  const retry = selected.filter(({ field }) => failed.has(field.id));
  const needle = query.trim().toLowerCase();
  const visible = entries.filter(({ entry, field, lane }) => {
    if ((filter !== 'All' && lane !== filter) || (status && entry.status !== status) ||
      (category && entry.classification.category !== category) || (type && field.type !== type) || (required && !field.required) ||
      (questionFilter && isMultiline(field) !== (questionFilter === 'questions'))) return false;
    const score = entry.classification.confidence;
    const band = score >= 0.9 ? 'high' : score >= 0.75 ? 'medium' : score >= 0.5 ? 'low' : 'unresolved';
    return (!confidence || confidence === band) && (!needle || [field.label, field.question, statusLabels[entry.status]]
      .some((value) => value?.toLowerCase().includes(needle)));
  });

  function updateDraft(entry: PlanEntry, field: ScannedField, patch: AnswerOverride | null) {
    const multiline = isMultiline(field);
    const identity = reviewFieldIdentity(field);
    const prior = analyzed?.overrides[field.id];
    if (!patch) return void updateMany({ [field.id]: null }, multiline);
    const next = { ...prior, ...patch, review: patch.review };
    if (patch.savedAnswerId !== undefined) {
      next.answer = undefined;
      next.source = undefined;
      next.proposal = undefined;
      next.skip = false;
      next.savedAnswerRevision = patch.savedAnswerRevision;
    }
    if (multiline && patch.answer !== undefined && profile) {
      const timestamp = new Date().toISOString();
      next.source = 'override';
      next.proposal = { id: crypto.randomUUID(), fieldId: field.id, questionId: questionId(field.id),
        applicationId: appId, profileId: profile.id, createdAt: timestamp, updatedAt: timestamp };
      next.clear = false;
      next.skip = false;
      next.savedAnswerId = undefined;
      next.savedAnswerRevision = undefined;
    }
    void updateMany({ [field.id]: { field: identity, override: next, approval: patch.review === 'approved' ?
      approvalIdentity(entry, field, revision, savedRevision, profileRevision) : undefined } }, multiline).then((saved) => {
      if (saved && patch.review === 'approved' && next.source === 'ai-generated' && next.answer &&
        entry.validation === 'valid' && aiEligible(field, entry)) {
        void recordApprovals(trackPreparation, next.proposal?.requestId ?
          [{ requestId: next.proposal.requestId, questionId: questionId(field.id) }] : []);
        void autoSave([{ field, answer: next.answer }]);
      }
    });
  }

  async function autofill(regenerate = false, target?: { id: string; facts: string }) {
    if (pageReadOnly) return;
    if (!plan || !profile || startingRef.current || generationBusy) return;
    startingRef.current = true;
    setStarting(true);
    setGenerationError('');
    setFillPhase(!regenerate && !target && selected.length ? 'FILLING_PROFILE_FIELDS' : 'PREPARING_PROMPT');
    const trace = { tabId: page.tabId, requestId: crypto.randomUUID(), count: selected.length };
    traceAutofill('AUTOFILL_STARTED', trace);
    try {
      if (!regenerate && !target) {
        if (!page.url) throw new Error('The original application URL is unavailable. Rescan the application.');
        const attachments = selected.filter(({ operation }) => operation.kind === 'ATTACH_FILE');
        const job: ApplicationRegistration = {
          requestId: trace.requestId, tabId: page.tabId, windowId: page.windowId, pageId: page.documentId,
          documentId: page.browserDocumentId,
          applicationId: appId, applicationUrl: page.url, applicantProfileId: profile.id, applicantProfileRevision: profile.updatedAt,
          companyName: scan.job?.company?.value ?? scan.application.company, jobTitle: scan.job?.title?.value ?? scan.application.title,
          resumeSelection: applicationResumes && registeredResumeSelection(applicationResumes),
          resumeRevision: generationPreferences && applicationResumes ? resumeContext?.revision : undefined,
          resumeExtractionPending: applicationResumes?.associations?.tailored?.status === 'extracting' ||
            [applicationResumes?.attachment, applicationResumes?.fallback].some((item) => item?.status === 'extracting' || item?.status === 'detected'),
          manualJobRevision: applicationResumes && (applicationResumes.jobDescription?.revision ?? null),
          excludedQuestionIds: entries.flatMap(({ entry, field, override }) =>
            entry.source === 'override' || entry.source === 'saved-answer' || override?.skip || override?.review === 'rejected' ? [questionId(field.id)] : []),
          preferences: generationPreferences, operations: selected, captureDiagnostics, confirmAttachment: attachments.length > 0,
        };
        const ack: unknown = await browser.runtime.sendMessage({ type: 'applypilot/application-queue', action: 'register', job });
        if (!ack || typeof ack !== 'object' || !('jobId' in ack) || typeof ack.jobId !== 'string') {
          throw new Error(ack && typeof ack === 'object' && 'error' in ack && typeof ack.error === 'string' ?
            ack.error : 'The background worker did not acknowledge registration. Retry Autofill.');
        }
        setCaptureDiagnostics(false);
        setFillPhase('QUEUED');
        if (attachments.length) {
          const approved = await authorizeAttachments(attachments, new URL(page.url).origin);
          const confirmed: unknown = await browser.runtime.sendMessage({ type: 'applypilot/application-queue',
            action: approved === 'stale' ? 'cancel' : 'authorize-attachment', jobId: ack.jobId, tabId: page.tabId,
            approved: approved === true });
          if (confirmed !== true && approved === true) {
            throw new Error('The attachment confirmation expired. Check the resume field on the original application.');
          }
        }
        return;
      }
      let fresh = scan;
      const previousExecution = generation?.execution;
      let priorExecution = previousExecution?.results.some(({ id, undo }) => undo && !previousExecution.restorations.some((row) => row.id === id)) ?
        previousExecution : generation?.priorExecution;
      if (regenerate && canRestoreAI) {
        const latest = await undoGenerated?.();
        if (!latest) throw new Error('Could not restore the earlier generated answers. Review the fields on the website.');
        fresh = latest;
        priorExecution = isGeneratedExecution(generation?.priorExecution) ? undefined : generation?.priorExecution;
      }
      const preferences = await readGenerationPreferences();
      const documentPreferences = await readDocumentPreferences();
      let scopedResumes: ApplicationResumes = {};
      let resumeScope: ApplicationResumeScope | undefined;
      let targetId = target?.id;
      if (page.url && preferences) {
        if (target || regenerate && !canRestoreAI || !regenerate && !selected.length) {
          const refreshed = await refreshScan();
          if (!refreshed && target) throw new Error('The application could not be rescanned. Open the form and try again.');
          fresh = refreshed ?? fresh;
        }
        if (applicationId(fresh, page.documentId) !== appId) throw new Error('The application changed during Autofill. Scan the current page and retry.');
        if (target) {
          const original = fields.get(target.id);
          const revision = original && questionRevision(original);
          const matches = fresh.fields.filter((field) => questionRevision(field) === revision);
          const match = matches.find(({ id }) => id === target.id) ?? (matches.length === 1 ? matches[0] : undefined);
          if (!match) throw new Error('The selected question changed. Review its current wording before generating.');
          targetId = match.id;
        }
        resumeScope = { tabId: page.tabId, pageId: page.documentId, pageUrl: page.url, applicationId: appId, profileId: profile.id,
          identity: applicationResumeIdentity(fresh, page.url) };
        scopedResumes = await readApplicationResumes(resumeScope);
        const extracting = () => {
          const upload = scopedResumes.associations?.tailored;
          return upload ? upload.status === 'extracting' && Date.now() - upload.uploadedAt < resumeCaptureTimeout :
            [scopedResumes.attachment, scopedResumes.fallback].some((item) =>
              item?.status === 'extracting' && Date.now() - item.capturedAt < resumeCaptureTimeout);
        };
        const deadline = Date.now() + resumeCaptureTimeout;
        while ((preferences.includeResume || scopedResumes.associations?.tailored) && extracting() && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          scopedResumes = await readApplicationResumes(resumeScope);
        }
      }
      const currentDocuments = scopedResumes.associations ? { ...documents, snapshot: await documentRepository.list() } : documents;
      const resolved = resolveApplicationResume(scopedResumes, currentDocuments.snapshot, profile.id, documentPreferences,
        preferences?.includeResume ?? includeResume === true);
      const nextSavedResume = resumeAnswerContext(resolved.savedResume);
      const nextJobRevision = generationJobRevision(fresh, scopedResumes.jobDescription?.text);
      const nextPlan = prepareAutofillPlan({ scan: fresh, tabId: page.tabId, documentId: page.documentId, profile,
        settings, mappings, documents: currentDocuments, documentRevision: resolved.context?.revision,
        jobRevision: nextJobRevision, savedResumeContext: nextSavedResume })({ overrides: analyzed?.overrides, bindings });
      const next = { scan: fresh, tabId: page.tabId, pageId: page.documentId, profile, plan: nextPlan,
        documents: resolved.context, manualJobDescription: scopedResumes.jobDescription?.text,
        savedResumeContext: nextSavedResume, savedPreferences: savedSettings };
      const questions = autofillGenerationQuestions(next, target ? 'ALL_TEXTAREAS' : preferences?.textareaMode ?? textareaMode, true,
        targetId, regenerate, target?.facts)
        .filter(({ id }) => !target || id === targetId);
      if (!questions.length) {
        if (target) throw new Error('The selected question is no longer empty or eligible. Review its current value on the website.');
        traceAutofill('AUTOFILL_COMPLETED', trace);
        const unresolvedTextarea = fresh.fields.some((field) => field.required && isMultiline(field) &&
          field.hasValue === false && field.interactable);
        setFillPhase(unresolvedTextarea ? 'PARTIALLY_COMPLETED' : 'COMPLETED');
        return;
      }
      if (!preferences) {
        setFillPhase('PARTIALLY_COMPLETED');
        return;
      }
      const ids = questions.map(({ id }) => id);
      const request = prepareGeneration(next, ids, preferences, target?.facts ?? '', [], target || regenerate ? { regenerate: ids } : undefined);
      if (!request) throw new Error('The unanswered questions changed. Scan the current page and retry.');
      const context = { ...trace, requestId: request.requestId, fieldIds: questions.map(({ fieldId }) => fieldId), count: questions.length };
      traceAutofill('AI_QUESTIONS_COLLECTED', context);
      await saveGenerationSession({ ...startGeneration(request), ...retainedGenerationProgress(currentGeneration, request, fresh.fields), captureDiagnostics,
        windowId: page.windowId, pageUrl: page.url, pageId: page.documentId, documentId: page.browserDocumentId,
        resumeAssociationKey: resumeScope && resumeAssociationKey(resumeScope),
        resumeAssociationRevision: resumeScope && resumeAssociationRevision(scopedResumes.associations),
        resumeRevision: nextSavedResume, priorExecution });
      setCaptureDiagnostics(false);
      traceAutofill('AI_REQUEST_PREPARED', context);
      void trackPreparation?.('AI_GENERATION_STARTED', `generation:${request.requestId}`, (record) => {
        if (record.answers.some(({ requestId }) => requestId === request.requestId)) return false;
        record.answers = [...record.answers, { requestId: request.requestId, generated: 0, approved: [],
          unresolved: request.questions.length }].slice(-500);
      }).catch(() => {});
      const acknowledged: unknown = await browser.runtime.sendMessage({ type: 'applypilot/ai-generation', action: 'generate', requestId: request.requestId,
        tabId: page.tabId, windowId: page.windowId, profileId: profile.id });
      if (acknowledged !== true) throw new Error(acknowledged && typeof acknowledged === 'object' && 'error' in acknowledged &&
        typeof acknowledged.error === 'string' ? acknowledged.error : 'The saved AI request could not be acknowledged. Check the application status.');
      setFillPhase('IDLE');
    } catch (error) {
      setFillPhase('GENERATION_FAILED');
      setGenerationError(error instanceof Error ? error.message : 'Local AI generation failed. Retry Autofill.');
    } finally { startingRef.current = false; setStarting(false); }
  }

  async function fillReviewed(plan: AutofillPlan, operations: PreparedOperation[]) {
    setFillPhase('FILLING_PROFILE_FIELDS');
    const completed = await execute(plan, operations, () => setFillPhase('VERIFYING'));
    setFillPhase(completed?.status === 'COMPLETED' ? 'COMPLETED' : completed?.status === 'COMPLETED_WITH_ERRORS' ?
      'PARTIALLY_COMPLETED' : completed?.status === 'CANCELLED' ? 'CANCELLED' : 'IDLE');
    return completed;
  }

  async function autoSave(approved: { field: ScannedField; answer: string }[]) {
    if (!savedSettings.autoSaveAI || !profile || !savedResume || !approved.length || saveBusy) return;
    const safe = approved.flatMap(({ field, answer }) => {
      const record = applicationSavedAnswer(field, normalizeMultiline(answer), profile, scan, savedResume,
        savedSettings.defaultScope, 'AI_GENERATED');
      return protectedQuestion(questionText(field)) || protectedQuestion(answer) ||
        validateFreeText(answer, field.constraints) || savedScopeWarning(record) ? [] : [record];
    });
    if (!safe.length) return;
    setSaveBusy(true);
    try {
      await profileRepository.saveAnswers(profile.id, profile.updatedAt, safe, 'auto', true);
      setMessage('Approved AI answers saved to the active profile.');
    } catch { setMessage('Automatic saving did not finish. Save the approved answer from its field.'); }
    finally { setSaveBusy(false); }
  }

  async function saveAnswer(answer: string, field: ScannedField, scope: AnswerScope, ai: boolean,
    mode: 'create' | 'update' | 'alternative', previous?: SavedAnswer) {
    if (!profile || !savedResume || saveBusy || !answerQuestion(field)) return false;
    setSaveBusy(true);
    try {
      const record = applicationSavedAnswer(field, normalizeMultiline(answer), profile, scan, savedResume,
        scope, ai ? 'AI_GENERATED' : 'MANUAL', previous);
      await profileRepository.saveAnswers(profile.id, profile.updatedAt, [record], mode, true);
      setMessage('Answer saved to the active profile.');
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save the answer. Try again.');
      return false;
    }
    finally { setSaveBusy(false); }
  }

  const queuePhase: AutofillPhase = !queueJob ? 'IDLE' : queueJob.status === 'FILLING' ? 'FILLING_PROFILE_FIELDS' :
    queueJob.status === 'VERIFYING' ? 'VERIFYING' : queueJob.status === 'FAILED' ? 'FAILED' :
    queueJob.status === 'CANCELLED' ? 'CANCELLED' : queueJob.status === 'PAUSED' ? 'REVIEW_REQUIRED' :
    pendingApplication(queueJob.status) ? 'QUEUED' : 'IDLE';
  const displayPhase = scanButton.busy ? 'SCANNING' : currentGeneration && !currentGeneration.request.questions.length &&
    !generationBusy && (currentGeneration.status === 'completed' || currentGeneration.status === 'review-required') ?
    session?.status === 'COMPLETED' ? 'COMPLETED' : 'IDLE' :
    currentGeneration && (generationBusy || fillPhase === 'QUEUED' || fillPhase === 'IDLE') ?
    generationPhase : queueJob && fillPhase !== 'GENERATION_FAILED' ? queuePhase : fillPhase;
  const processed = currentGeneration?.questionsProcessed ?? 0;
  const pendingAI = generationBusy ? generation?.status === 'generating' || generation?.status === 'prompt-ready' ?
    Math.max(0, aiQuestions.length - processed) : 0 : aiCount;
  const verifiedAI = aiQuestions.filter(({ fieldId }) => filledAI(fieldId) || filledReview(fieldId)).length;
  const validatedAI = currentGeneration?.answers.filter(({ status }) => status === 'ready').length ?? 0;
  const minorOmissions = currentGeneration?.answers.filter((answer) => answer.status === 'ready' && answer.optionalOmissions?.length).length ?? 0;
  const pendingIds = new Set(generationBusy ? aiQuestions.filter(({ id }) => !currentGeneration?.completedQuestions?.includes(id)).map(({ fieldId }) => fieldId) : []);
  const textareaStatus = entries.filter(({ field }) => isMultiline(field) && field.visible && field.interactable).map(({ entry, operation, field }) => {
    const generated = filledAI(field.id) || filledReview(field.id);
    const status = field.hasValue ? field.invalid || field.adapter?.invalid || generated && (partialQuestions.has(field.id) || !sameApplicantContext) ?
      'incomplete' : generated ? 'completeAI' : 'existing' :
      pendingIds.has(field.id) ? 'pending' : entry.status === 'SKIPPED' ||
        !operation && (aiBlocked || manualOnly(field) || !field.required && textareaMode === 'REQUIRED_ONLY') ? 'skipped' : 'empty';
    return { status, required: field.required };
  });
  const countStatus = (status: string) => textareaStatus.filter((field) => field.status === status).length;
  const completeAITextareas = countStatus('completeAI');
  const existingTextareas = countStatus('existing');
  const incompleteTextareas = countStatus('incomplete');
  const unresolvedAI = countStatus('empty');
  const needAttention = incompleteTextareas + unresolvedAI;
  const aiFieldIds = new Set([...eligible, ...aiQuestions].map(({ fieldId }) => fieldId));
  const requiredNonAiRemaining = scan.fields.filter((field) => field.visible && field.required && !aiFieldIds.has(field.id) &&
    (field.hasValue !== true || field.invalid || field.adapter?.invalid)).length;
  const unavailable = !profile ? 'Select an applicant profile to autofill.' :
    pageReadOnly ? 'Open the secure application page to autofill.' :
    scanButton.busy ? 'Waiting for the application scan.' :
    !draftsLoaded || !documents.loaded ? 'Loading answers and documents…' :
    storageError ? 'Answer drafts could not be loaded. Reopen the panel to retry.' :
    starting ? 'Preparing Autofill.' :
    executing ? 'Another action is running on this application.' :
    !plan ? 'Waiting for application analysis.' :
    !selected.length && !aiPending ? scan.application.status !== 'detected' ? 'Scan a detected job application to use Autofill.' :
      applicationResumes?.associations?.tailored?.status === 'extracting' ? 'Resume extraction is in progress.' :
      resumeDecision?.blocked ? 'Select a resume with readable text.' :
      aiBlocked ? employerAIRestriction : needsInformation ? 'Additional applicant information is required.' :
        unresolvedAI || incompleteTextareas || remaining ? 'Review the remaining application fields.' : 'All eligible fields are completed.' : undefined;

  const startAfterScan = useEffectEvent(() => {
    clearAutoStart?.();
    if (selected.length || aiPending) void autofill();
  });
  const canStartAfterScan = Boolean(plan && profile && !storageError && !pageReadOnly && !recovery &&
    draftsLoaded && documents.loaded && applicationResumes && generationPreferences && !executing && !starting && !generationBusy);
  useEffect(() => {
    if (autoStart && canStartAfterScan) startAfterScan();
  }, [autoStart, canStartAfterScan]);

  return <section aria-labelledby="analysis-heading">
    <h2 id="analysis-heading" className="sr-only">Application fields</h2>
    {aiBlocked && <p className="mb-2 text-xs font-medium text-slate-700">{employerAIRestriction}</p>}
    {storage.error && <p role="alert" className="text-sm text-rose-800">{storage.error}</p>}
    {storageError && <p role="status" className="text-xs text-amber-900">Answer drafts may be unavailable when you reopen the panel.</p>}
    {!plan && !storage.error && !analysisFailed && <p role="status" className="py-3 text-sm text-slate-600">Analyzing application…</p>}
    {!plan && (analysisFailed || storage.error) && <>
      {analysisFailed && <p role="alert" className="py-2 text-sm text-amber-950">Application fields were found, but answer suggestions could not be prepared. Rescan to try again.</p>}
      <ul aria-label="Detected application fields" className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white text-sm">
        {scan.fields.filter((field) => field.visible || field.type === 'file').map((field) =>
          <li key={field.id} className="space-y-1 px-3 py-2 wrap-anywhere">
            <p>{questionText(field) || field.name || 'Unlabelled field'} {field.required && <span className="text-xs text-slate-600">Required</span>}</p>
            {field.visible && <button type="button" className={secondaryButton} disabled={executing} onClick={() => highlight(field.id)}>Highlight field</button>}
          </li>)}
      </ul>
    </>}
    {(generationError || currentGeneration?.error || queueJob?.issue) && <p role="alert" className="mb-2 text-xs text-rose-800">
      {generationError || currentGeneration?.error || queueJob?.issue}</p>}
    {plan && <fieldset disabled={executing} className="min-w-0">
      <dl aria-label="Autofill summary" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-700">
        {Object.entries({ 'Detected textareas': textareaStatus.length,
          'Filled textareas': completeAITextareas + existingTextareas + incompleteTextareas,
          'Complete AI answers': completeAITextareas,
          'Existing or manual answers': existingTextareas,
          'Filled but incomplete': incompleteTextareas,
          'Unresolved textareas': unresolvedAI,
          'Required non-AI fields remaining': requiredNonAiRemaining,
          'Skipped textareas': countStatus('skipped'),
          ...(generationBusy && { 'Pending textareas': countStatus('pending') }),
          'Questions needing attention': needAttention,
          ...(needAttention > 0 && { 'Required questions needing attention': textareaStatus.filter(({ status, required }) =>
            required && (status === 'empty' || status === 'incomplete')).length }) })
          .map(([label, count]) => <div key={label} className={['Detected textareas', 'Filled textareas', 'Complete AI answers', 'Unresolved textareas', 'Required non-AI fields remaining',
            'Pending textareas'].includes(label) ? 'flex items-baseline gap-1' : 'sr-only'}>
            <dt>{label}</dt><dd className="font-semibold tabular-nums text-slate-950">{count}</dd>
          </div>)}
      </dl>
      {message && <p role="status" className="text-xs text-sky-900">{message}</p>}
    </fieldset>}
    <AutofillActions session={session} scan={scanButton} count={selected.length} remaining={remaining}
      aiPending={aiPending && draftsLoaded && documents.loaded && !storageError}
      phase={displayPhase === 'COMPLETED' && (remaining || aiCount || incompleteTextareas) ? 'PARTIALLY_COMPLETED' : displayPhase}
      disabledReason={unavailable}
      fillingTextarea={currentGeneration?.processing?.stage === 'filling'}
      questionsProcessed={processed}
      questionCount={aiQuestions.length}
      generationProgress={generationPhase === 'GENERATING_AI_ANSWERS' && aiQuestions.length ? `${Math.min(processed + 1, aiQuestions.length)} of ${aiQuestions.length}` : undefined}
      blocked={pageReadOnly || executing || starting || generationBusy || !profile || !plan || !draftsLoaded || !documents.loaded || storageError}
      generationBusy={generationBusy} priorUndo={priorUndo} undoBusy={executing || starting} fill={() => void autofill()} stop={stop}
      undo={() => { setFillPhase('IDLE'); undo(); }} recovery={recovery}
      retry={plan && retry.length ? () => fillReviewed(plan, retry) : undefined} />
    {questionNotes.size > 0 && <details className="mt-2 text-xs" aria-label="Questions needing attention">
      <summary className="cursor-pointer font-medium">Questions needing attention</summary>
      <ul aria-label="Missing information and field issues" className="mt-1 space-y-1">
        {[...questionNotes].map(([id, note]) => {
          const field = fields.get(id);
          const question = aiQuestions.find((item) => item.id === id);
          const text = field ? questionText(field) : question?.originalQuestion;
          return text && <li key={id}><p className="font-medium">{text}</p><p>{note}</p>
            {questionRetries.has(id) ? <div className="space-y-1 py-1">
              <button type="button" className={secondaryButton} disabled={controlsBusy}
                onClick={() => void autofill(false, { id, facts: '' })}>Regenerate</button>
              <details><summary className="cursor-pointer font-medium">Add verified facts and regenerate</summary>
                <label className="block">Verified facts for this question
                  <textarea className={inputClass} value={verifiedFacts[id] ?? ''} maxLength={maxApplicantNotesLength} rows={3}
                    onChange={(event) => setVerifiedFacts({ ...verifiedFacts, [id]: event.currentTarget.value })} />
                </label>
                <button type="button" className={secondaryButton} disabled={controlsBusy || !verifiedFacts[id]?.trim()}
                  onClick={() => void autofill(false, { id, facts: verifiedFacts[id]!.trim() })}>Generate Answer</button>
              </details>
            </div> : <p>{field?.hasValue ? 'Review the current value on the application.' :
              'Recheck the field and its prerequisites before retrying.'}</p>}</li>;
        })}
      </ul>
    </details>}
    <details className="mt-3 rounded-lg border border-slate-200 bg-white text-sm" aria-label="Advanced diagnostics">
      <summary className="cursor-pointer px-3 py-2 font-medium text-slate-700">Advanced Diagnostics</summary>
      <div className="space-y-3 border-t border-slate-100 px-3 py-2">
        {canRegenerate && <>
          {outdatedGeneration && <p role="status">Review the AI answers from the previous run.</p>}
          {!aiBlocked && !resumeDecision?.blocked && <button type="button" className={secondaryButton}
            disabled={controlsBusy} onClick={() => void autofill(true)}>Regenerate AI answers</button>}
        </>}
        {currentGeneration && !generationBusy && aiQuestions.length > 0 && <p className="text-xs">
          Verified AI fills: {verifiedAI} of {aiQuestions.length} attempted this run.
        </p>}
        <details className="text-xs">
          <summary className="cursor-pointer font-medium">Textarea eligibility</summary>
          <ul className="mt-1 space-y-1">
            {scan.fields.filter(isMultiline).map((field) => {
              const entry = plan?.entries.find(({ fieldId }) => fieldId === field.id);
              const reason = textareaExclusion(field, entry) ?? (entry?.status === 'SKIPPED' ? 'Skipped by the applicant' :
                aiBlocked ? employerAIRestriction : !field.required && textareaMode === 'REQUIRED_ONLY' ? 'Optional question in Required only mode' :
                  eligible.some(({ id }) => id === field.id) ? 'Eligible for AI' :
                    entry?.status === 'READY' ? 'Answer ready to fill' : questionNotes.get(field.id) ??
                      'Review the selected profile, resume, or answer for this field');
              return <li key={field.id}><span className="font-medium">{questionText(field) || field.name || 'Unlabelled textarea'}</span>
                <p>{reason}</p></li>;
            })}
          </ul>
        </details>
        <ResumeContextDiagnostics document={diagnosticResume}
          source={resumeDecision?.available?.source}
          enabled={resumeDecision?.enabled ?? false} selection={resumeSelection}
          generation={generation ?? undefined} current={sameApplicantContext} capture={captureDiagnostics}
          setCapture={setCaptureDiagnostics} busy={starting || generationBusy} reviewedByField={reviewedByField} restoredReview={restoredReview} />
        <dl aria-label="Textarea AI diagnostics" className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-xs">
          <dt>AI questions pending</dt><dd>{pendingAI}</dd>
          <dt>Job description characters available</dt><dd>{(scan.jobContext?.description?.value ?? scan.job?.description?.value ?? manualJobDescription)?.length ?? 0}</dd>
          <dt>Eligible questions</dt><dd>{currentGeneration?.request.questions.length ?? aiCount}</dd>
          <dt>Questions sent to Ollama</dt><dd>{Object.values(currentGeneration?.questionAttempts ?? {}).filter(({ sent }) => sent).length}</dd>
          <dt>Complete supported answers</dt><dd>{validatedAI - minorOmissions}</dd>
          <dt>Supported answers with minor omissions</dt><dd>{minorOmissions}</dd>
          <dt>Supported answers with missing details</dt><dd>{partialEvidence}</dd>
          <dt>Unresolved AI questions</dt><dd>{unresolvedAI}</dd>
          <dt>Rejected before generation</dt><dd>{rejectedBeforeGeneration.size ||
            (currentGeneration?.failureStage === 'preflight' ? 'Application or context changed' : 0)}</dd>
          <dt>Insufficient applicant information</dt><dd>{needsInformation}</dd>
          <dt>Ollama generation or response parsing failed</dt><dd>{currentGeneration?.issues.filter(({ code }) => code === 'generation-failed' || code === 'invalid-response').length ||
            (currentGeneration?.failureStage === 'generation' ? 'Run interrupted' : 0)}</dd>
          <dt>Response validation failed</dt><dd>{currentGeneration?.issues.filter(({ code }) => code === 'invalid-answer').length ||
            (currentGeneration?.failureStage === 'validation' ? 'Could not validate against current fields' : 0)}</dd>
          <dt>Textarea execution failed</dt><dd>{currentGeneration?.issues.filter(({ code }) => code === 'execution-failed').length ||
            (currentGeneration?.failureStage === 'execution' ? 'Run interrupted' : 0)}</dd>
          <dt>Successfully filled</dt><dd>{verifiedAI}</dd>
          <dt>Failed questions</dt><dd>{failedAI.size}</dd>
        </dl>
        {currentGeneration?.issues.length ? <ul aria-label="AI failure reasons" className="space-y-1 text-xs">
          {currentGeneration.issues.map(({ questionId, code, message }, index) => <li key={`${questionId ?? code}-${index}`}>
            {questionId && fields.has(questionId) ? `${questionText(fields.get(questionId)!)} — ` : ''}{message}
          </li>)}
        </ul> : null}
        {generation?.questionAttempts && <ul className="space-y-1 text-xs" aria-label="AI question timings">
          {aiQuestions.map(({ id, originalQuestion }) => {
            const attempt = generation.questionAttempts?.[id];
            return attempt && <li key={id}>{originalQuestion} · {(attempt.durationMs / 1000).toFixed(1)} s · {attempt.attempts} attempts</li>;
          })}
        </ul>}
        {plan && <dl aria-label="Classification summary" className="grid grid-cols-2 gap-2 text-xs">
          {Object.entries(summary).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}
        </dl>}
        {entries.length > 0 && <fieldset disabled={executing}>
        <details className="my-2 text-xs text-slate-700" aria-label="Needs attention">
          <summary className="cursor-pointer py-1 font-medium">Fields needing attention · {attention.length}</summary>
          <div id="application-field-rows" className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white empty:hidden">
            {attention.map(renderRow)}
          </div>
        </details>
        <details className="my-2 text-xs text-slate-700" aria-label="Other detected fields">
          <summary className="cursor-pointer py-1 font-medium">Other detected fields</summary>
          {!visible.some(({ field }) => !attentionIds.has(field.id)) && <p className="py-2">No other fields match the current filters.</p>}
          <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white empty:hidden">
            {visible.filter(({ field }) => !attentionIds.has(field.id)).map(renderRow)}
          </div>
        </details>
        <details className="my-2 text-xs text-slate-700">
          <summary className="cursor-pointer py-1 font-medium">Advanced field filters</summary>
        <div className="my-2.5 flex gap-1.5" role="group" aria-label="Field filters">
          {filters.map((value) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}
            className="flex-1 rounded-lg border border-slate-200 bg-white px-1 py-1.5 text-xs font-semibold text-slate-700 aria-pressed:border-sky-800 aria-pressed:bg-sky-800 aria-pressed:text-white">{value}</button>)}
        </div>
        <div className="flex gap-1.5">
          <input type="search" aria-label="Search fields" placeholder="Search fields" className={inputClass} value={query}
            onChange={(event) => setQuery(event.target.value)} />
          <select aria-label="Field group" className={inputClass} value={questionFilter} onChange={(event) => setQuestionFilter(event.target.value)}>
            <option value="">All field groups</option><option value="profile">Profile and other fields</option><option value="questions">Custom questions</option>
          </select>
        </div>
          <div className="grid gap-2 pt-2 min-[400px]:grid-cols-2">
            <label>Resolution status
              <select className={inputClass} value={status} onChange={(event) => setStatus(event.target.value as ResolutionStatus | '')}>
                <option value="">All statuses</option>
                {Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label>Semantic category
              <select className={inputClass} value={category} onChange={(event) => setCategory(event.target.value)}>
                <option value="">All categories</option>
                {[...new Set(entries.map(({ entry }) => entry.classification.category))].map((group) => <option key={group}>{group}</option>)}
              </select>
            </label>
            <label>Confidence
              <select className={inputClass} value={confidence} onChange={(event) => setConfidence(event.target.value)}>
                <option value="">All confidence levels</option><option value="high">High</option><option value="medium">Medium</option>
                <option value="low">Low</option><option value="unresolved">Unresolved</option>
              </select>
            </label>
            <label>Field type
              <select className={inputClass} value={type} onChange={(event) => setType(event.target.value)}>
                <option value="">All types</option>{fieldTypes.map((item) => <option key={item}>{item}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={required}
              onChange={(event) => setRequired(event.target.checked)} /> Required only</label>
            <button type="button" className={secondaryButton} disabled={!ready.length} onClick={() => setExcluded({})}>Select all ready fields</button>
          </div>
        </details>
        </fieldset>}
        <button type="button" className={secondaryButton} disabled={executing || !storage.loaded} onClick={reanalyze}>
          Reanalyze application
        </button>
        {advanced}
      </div>
    </details>
  </section>;

  function renderRow({ entry, field, override, identity, operation }: (typeof entries)[number]) {
    const draft = drafts[field.id];
    const source = draft?.override.source;
    const answer = source === 'override' || source === 'ai-generated' ? draft?.override.answer : undefined;
    // A verified fill changes the scan's value revision. Saving the previously
    // approved draft has no bearing on approval to write to the new scan.
    const filled = results.get(field.id)?.status === 'FILLED' && !restored.has(field.id);
    const saveable = profile && savedResume && answer && draft?.approval && draft.override.review === 'approved' &&
      (entry.reviewStatus === 'approved' || filled && draft.field === reviewFieldIdentity(field)) &&
      (!draft.override.proposal?.profileRevision || draft.override.proposal.profileRevision === profileRevision &&
        draft.override.proposal.documentRevision === documentRevision) &&
      isMultiline(field) && field.interactable && !manualOnly(field) && !entry.original.sensitive &&
      !protectedQuestion(questionText(field)) && !protectedQuestion(answer) && !validateFreeText(answer, field.constraints);
    return <div key={field.id}><ProposalCard generationNote={field.hasValue && outdatedDraft(field.id) ?
      'Review the website answer from the earlier AI run.' :
      !field.hasValue ? questionNotes.get(field.id) : undefined}
      entry={entry} field={field} profile={profile} override={override}
      result={restored.has(field.id) ? undefined : results.get(field.id)}
      fresh={newFields.has(field.id)} selected={operation ? excluded[field.id] !== identity : null}
      highlight={() => highlight(field.id)}
      fillField={plan && profile && operation && !recovery ? () => void fillReviewed(plan, [operation]) : undefined}
      saveAnswer={saveable ? <CurrentAnswerSave defaultScope={savedSettings.defaultScope} disabled={saveBusy}
        duplicates={findSavedDuplicates(profile.savedAnswers, answerQuestion(field))} ai={source === 'ai-generated'}
        save={(scope, mode, previous) => saveAnswer(answer, field, scope, source === 'ai-generated', mode, previous)} /> : undefined}
      setSelected={(included) => setExcluded((previous) => ({ ...previous, [field.id]: included ? '' : identity }))}
      canSave={!saveBusy} setOverride={(patch) => updateDraft(entry, field, patch)}
      setBinding={(binding) => {
        if (entry.recordKey) setBindings((previous) => ({ ...previous, [entry.recordKey!]: binding }));
      }} saveMapping={async () => {
        setSaveBusy(true);
        try {
          await mappingRepository.confirm(entry.original, entry.semantic);
          setMessage('Mapping saved.');
        } catch { setMessage('Could not save this mapping.'); }
        finally { setSaveBusy(false); }
      }} />
    </div>;
  }
}

async function recordApprovals(track: TrackPreparation | undefined, entries: { requestId: string; questionId: string }[]) {
  if (!track || !entries.length) return;
  await track('AI_ANSWERS_APPROVED', crypto.randomUUID(), (record) => {
    let changed = false;
    for (const entry of entries) {
      const summary = record.answers.find(({ requestId }) => requestId === entry.requestId);
      if (summary && !summary.approved.includes(entry.questionId)) {
        summary.approved.push(entry.questionId);
        changed = true;
      }
    }
    return changed;
  });
}

function approvalIdentity(entry: PlanEntry, field: ScannedField, settingsRevision: string, savedRevision: string, profileRevision?: string) {
  return JSON.stringify([settingsRevision, entry.source === 'override' && isMultiline(field) ? null : profileRevision,
    reviewAnswerIdentity(entry, field), ...(entry.source === 'saved-answer' ? [savedRevision] : [])]);
}
