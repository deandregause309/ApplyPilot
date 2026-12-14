import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { prepareAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { aiEligible, applicationId, questionId, questionText, scopedOverride } from '../../core/classification/ApplicationQuestions';
import { applicationBlocksAI, employerAIRestriction } from '../../core/classification/ApplicationAIPolicy';
import { isMultiline, normalizeMultiline, validateFreeText } from '../../core/classification/FreeText';
import { answerQuestion, applicationSavedAnswer, protectedQuestion, resumeAnswerContext, savedScopeWarning } from '../../core/classification/SavedAnswerContext';
import { findSavedDuplicates } from '../../core/classification/SavedAnswerMatcher';
import { autofillGenerationQuestions, maxApplicantNotesLength, prepareGeneration } from '../../core/ai/AnswerGeneration';
import { startGeneration, type GenerationSession } from '../../core/ai/GenerationSession';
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
import { fieldTypes, type ScannedField } from '../../models/field';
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
import { readApplicationResumes, type ApplicationResumes } from '../../lib/storage/application-resumes';
import { resumeCaptureTimeout } from '../../lib/messaging/application-resume';
import { readDocumentPreferences } from '../../lib/storage/documents';
import type { DocumentsState } from '../resumes/use-documents';
import { ResumeContextDiagnostics } from '../resumes/ResumeContextDiagnostics';
import { CurrentAnswerSave } from './SavedAnswerActions';
import type { TrackPreparation } from '../../lib/applications/preparation';
import type { TextareaAutofillMode } from '../../models/ai';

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
  textareaMode, autoFillDrafts, includeResume, aiUnavailable, applicationResumes, undoGenerated }: {
  scan: ScanResult;
  page: { tabId: number; windowId: number; documentId: string; url?: string };
  profile: ApplicantProfile | null;
  storage: AnalysisStorageState;
  documents: DocumentsState;
  execute: (plan: AutofillPlan, operations: PreparedOperation[], verifying?: () => void) => Promise<ExecutionSession | undefined>;
  executing: boolean;
  session: ExecutionSession | null;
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
  textareaMode: TextareaAutofillMode;
  autoFillDrafts: boolean;
  includeResume?: boolean;
  applicationResumes?: ApplicationResumes;
  undoGenerated?: () => Promise<ScanResult | null>;
  aiUnavailable?: string;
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
  const [generationError, setGenerationError] = useState('');
  const [verifiedFacts, setVerifiedFacts] = useState<Record<string, string>>({});
  const [fillPhase, setFillPhase] = useState<AutofillPhase>('IDLE');
  const { settings, mappings } = storage.data;
  const { savedAnswers, ...classificationSettings } = settings;
  const savedSettings = savedAnswers ?? defaultSavedAnswerPreferences;
  const savedRevision = JSON.stringify(savedSettings);
  const revision = JSON.stringify([classificationSettings, mappings.map(({ id, semantic, updatedAt }) => [id, semantic, updatedAt])]);
  const profileRevision = profile ? profileContextRevision(profile) : undefined;
  const resumeDecision = profile ? resolveApplicationResume(applicationResumes ?? {}, documents.snapshot, profile.id, documents.preferences, includeResume === true) : undefined;
  const resumeSelection = resumeDecision?.available?.source === 'ATTACHED' ? applicationResumes?.attachment :
    resumeDecision?.available?.source === 'ACTIVE' ? undefined : applicationResumes?.fallback ??
      (documents.preferences.attachedResumeContext && applicationResumes?.attachment?.status !== 'removed' ? applicationResumes?.attachment : undefined);
  const diagnosticResume = resumeDecision?.available?.document ?? (resumeSelection ? resumeSelection.document : resumeDecision?.active);
  const savedResume = documents.loaded && profile ? resumeAnswerContext(resumeDecision?.savedResume) : undefined;
  const resumeContext = resumeDecision?.context;
  const documentRevision = resumeContext?.revision;
  const manualJobDescription = applicationResumes?.jobDescription?.text;
  const aiBlocked = useMemo(() => applicationBlocksAI(scan, manualJobDescription), [scan, manualJobDescription]);
  const fields = useMemo(() => new Map(scan.fields.map((field) => [field.id, field])), [scan]);
  const prepare = useMemo(() => {
    if (!storage.loaded) return undefined;
    try {
      return prepareAutofillPlan({ scan, tabId: page.tabId, documentId: page.documentId, profile,
        settings, mappings, documents, documentRevision, savedResumeContext: savedResume });
    } catch (error) {
      traceScan('classification-failed', { tabId: page.tabId, scanId: scan.id }, error);
      return null;
    }
  }, [scan, page.tabId, page.documentId, profile, settings, mappings, storage.loaded, documents, documentRevision, savedResume]);
  const analyzed = useMemo(() => {
    if (!prepare) return undefined;
    try {
      const overrides: Record<string, AnswerOverride> = {};
      for (const [id, field] of fields) {
        const draft = drafts[id];
        if (draft?.field === reviewFieldIdentity(field)) {
          const scoped = scopedOverride(draft.override, field, appId, profile?.id ?? null, profileRevision ?? null, documentRevision);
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
  }, [prepare, fields, drafts, bindings, revision, savedRevision, profileRevision, profile?.id, appId, page.tabId, scan.id, documentRevision, aiBlocked]);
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
  const eligible = current ? autofillGenerationQuestions(current, textareaMode, autoFillDrafts) : [];
  const aiCount = eligible.length;
  const aiPending = aiCount > 0 && !aiUnavailable;
  const summary = {
    Detected: entries.length, Ready: ready.length, 'Needs review': entries.filter(({ lane }) => lane === 'Review').length,
    'Profile answers': ready.filter(({ entry }) => entry.source === 'profile' || entry.source === 'derived').length,
    'Saved ready': ready.filter(({ entry }) => entry.source === 'saved-answer').length,
    'Similar to review': entries.filter(({ entry }) => entry.status !== 'READY' && entry.savedSuggestions?.some(({ type }) => type === 'SIMILAR' || type === 'PARTIAL')).length,
    'AI questions pending': aiCount,
    'AI approved': ready.filter(({ entry }) => entry.source === 'ai-generated').length,
    'Manual only': entries.filter(({ lane }) => lane === 'Manual').length,
    Attachments: ready.filter(({ entry }) => entry.attachment).length,
  };
  const selected = ready.flatMap(({ field, identity, operation }) => operation && excluded[field.id] !== identity ? [operation] : []);
  const initialExecution = session === generation?.execution ? generation?.priorExecution : undefined;
  const results = new Map([...initialExecution?.results ?? [], ...session?.results ?? []].map((item) => [item.fieldId, item]));
  const failed = new Set([...results.values()].filter(failedOperation).map(({ fieldId }) => fieldId));
  const restored = new Set([...initialExecution?.restorations ?? [], ...session?.restorations ?? []]
    .filter(({ status }) => status === 'RESTORED').map(({ fieldId }) => fieldId));
  const generationPhase: AutofillPhase = generation?.status === 'applying' ?
    (generation.execution?.completedAt ? 'VERIFYING' : 'FILLING_TEXTAREAS') :
    generation?.status === 'response-ready' ? 'PARSING_RESPONSE' :
    generationBusy ? 'GENERATING_AI_ANSWERS' :
    generation?.status === 'completed' && !generation.execution?.status.includes('UNDONE') ? 'COMPLETED' :
    generation?.status === 'failed' ? (generation.failureStage === 'generation' ? 'GENERATION_FAILED' : 'FAILED') :
    generation?.status === 'needs-information' || generation?.status === 'review-required' ? 'REVIEW_REQUIRED' :
    generation?.status === 'cancelled' ? 'CANCELLED' : 'IDLE';
  const sameApplicantContext = generation?.request.scope.documentRevision === documentRevision &&
    generation?.request.scope.profileRevision === profileRevision;
  const unresolvedAnswers = sameApplicantContext ? [...generation?.priorUnresolved?.answers ?? [], ...generation?.answers ?? []] : [];
  const unresolvedIssues = [...generation?.priorUnresolved?.issues ?? [], ...generation?.issues ?? []];
  const questionNotes = new Map(unresolvedAnswers.flatMap((answer): [string, string][] =>
    answer.status === 'ready' ? [] : [[answer.questionId,
      (answer.status === 'partial_evidence' ? 'Partial evidence. ' : 'Missing applicant information. ') + answer.missingInformation.join(' ')]]));
  for (const issue of unresolvedIssues) if (issue.questionId) questionNotes.set(issue.questionId, issue.message);
  if (generation?.status === 'failed' && generation.error) {
    for (const { id } of generation.request.questions) {
      if (!questionNotes.has(id) && !generation.answers.some(({ questionId }) => questionId === id)) questionNotes.set(id, generation.error);
    }
  }
  const aiResults = new Map(generation?.execution?.results.map((result) => [result.fieldId, result]));
  const aiRestored = new Set(generation?.execution?.restorations.filter(({ status }) => status === 'RESTORED').map(({ fieldId }) => fieldId));
  const filledAI = (id: string) => aiResults.get(id)?.status === 'FILLED' && aiResults.get(id)?.verification === 'verified' && !aiRestored.has(id);
  const aiQuestions = generation?.request.questions ?? [];
  const outdatedGeneration = Boolean(generation && generation.request.scope.documentRevision !== documentRevision &&
    generation.execution?.results.some(({ fieldId, undo }) => undo && filledAI(fieldId) && fields.get(fieldId)?.hasValue !== false));
  const outdatedDraft = (fieldId: string) => {
    const proposal = drafts[fieldId]?.override.proposal;
    return Boolean(proposal?.provider?.id === 'OLLAMA_LOCAL' && proposal.documentRevision !== documentRevision);
  };
  const failedAI = new Set(unresolvedIssues.flatMap(({ questionId, code }) => questionId && code !== 'stale-scope' ? [questionId] : []));
  for (const [id, result] of aiResults) if (failedOperation(result)) failedAI.add(id);
  if (generation?.status === 'failed' && !generation.answers.length) {
    for (const { id } of aiQuestions) if (fields.get(id)?.hasValue !== true) failedAI.add(id);
  }
  const needsInformation = unresolvedAnswers.filter(({ status, questionId }) => status === 'needs_information' && fields.get(questionId)?.hasValue !== true).length;
  const partialEvidence = unresolvedAnswers.filter(({ status, questionId }) => status === 'partial_evidence' && fields.get(questionId)?.hasValue !== true).length;
  const rejectedBeforeGeneration = new Set(entries.flatMap(({ field, entry }) =>
    (field.required || textareaMode === 'ALL_TEXTAREAS') && isMultiline(field) && field.hasValue === false &&
      field.visible && field.interactable && (aiBlocked || !aiEligible(field, entry)) ? [field.id] : []));
  if (resumeDecision?.blocked && current) {
    for (const { id } of autofillGenerationQuestions({ ...current, documents: undefined }, textareaMode, autoFillDrafts)) {
      if (eligible.some((question) => question.id === id)) continue;
      rejectedBeforeGeneration.add(id);
      if (!questionNotes.has(id)) questionNotes.set(id, 'Select a resume with readable text to answer this question.');
    }
  }
  for (const issue of generation?.batchIssues ?? []) {
    if (issue.code === 'stale-scope' && issue.questionId) rejectedBeforeGeneration.add(issue.questionId);
  }
  if (generation?.failureStage === 'preflight') {
    for (const issue of generation.issues) if (issue.code === 'stale-scope' && issue.questionId) rejectedBeforeGeneration.add(issue.questionId);
  }
  const attention = entries.filter(({ entry, field, operation }) => {
    const invalid = field.invalid || field.adapter?.invalid || entry.status === 'INVALID_ANSWER';
    if (field.hasValue === true || entry.status === 'ALREADY_FILLED') return Boolean(field.invalid || field.adapter?.invalid || outdatedDraft(field.id));
    return invalid || questionNotes.has(field.id) || failed.has(field.id) || failedAI.has(field.id) ||
      !operation && (field.required || field.type === 'file' || entry.status === 'NEEDS_REVIEW' && entry.formatted !== null);
  });
  const attentionIds = new Set(attention.map(({ field }) => field.id));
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
      next.source = prior?.source === 'ai-generated' ? 'ai-generated' : 'override';
      next.proposal = { ...prior?.proposal, id: prior?.proposal?.id ?? crypto.randomUUID(), fieldId: field.id, questionId: questionId(field.id),
        applicationId: appId, profileId: profile.id, createdAt: prior?.proposal?.createdAt ?? timestamp, updatedAt: timestamp };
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
    if (!plan || !profile || starting || generationBusy) return;
    setStarting(true);
    setGenerationError('');
    setFillPhase(!target && selected.length ? 'FILLING_PROFILE_FIELDS' : 'PREPARING_PROMPT');
    const trace = { tabId: page.tabId, requestId: crypto.randomUUID(), count: selected.length };
    traceAutofill('AUTOFILL_STARTED', trace);
    try {
      let fresh = scan;
      let priorExecution: ExecutionSession | undefined = target && generation?.execution ?
        { ...generation.execution, owner: generation.execution.owner ?? generation.request.requestId } : target ? generation?.priorExecution : undefined;
      let standardIssues = false;
      if (regenerate) {
        const latest = await undoGenerated?.();
        if (!latest) throw new Error('Could not restore the earlier generated answers. Review the fields on the website.');
        fresh = latest;
      } else if (!target && selected.length) {
        const completed = await execute(plan, selected, () => setFillPhase('VERIFYING'));
        if (!completed || completed.issue || completed.status === 'CANCELLED') {
          traceAutofill('AUTOFILL_FAILED', { ...trace, reason: completed?.issue ?? completed?.status ?? 'EXECUTION_UNAVAILABLE' });
          setFillPhase(completed?.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED');
          return;
        }
        standardIssues = completed.status === 'COMPLETED_WITH_ERRORS';
        const latest = await refreshScan();
        if (!latest) throw new Error('The application changed during Autofill. Scan the current page and retry.');
        fresh = latest;
        if (completed.owner && completed.results.some(({ undo }) => undo)) priorExecution = completed;
      }
      const preferences = aiUnavailable ? undefined : await readGenerationPreferences();
      const documentPreferences = await readDocumentPreferences();
      let scopedResumes: ApplicationResumes = {};
      if (page.url && preferences) {
        if (!regenerate && (target || !selected.length)) {
          const latest = await refreshScan();
          if (!latest) throw new Error('The application changed during Autofill. Scan the current page and retry.');
          fresh = latest;
        }
        if (applicationId(fresh, page.documentId) !== appId) throw new Error('The application changed during Autofill. Scan the current page and retry.');
        const scope = { tabId: page.tabId, pageId: page.documentId, pageUrl: page.url, applicationId: appId, profileId: profile.id };
        scopedResumes = await readApplicationResumes(scope);
        const extracting = () => [documentPreferences.attachedResumeContext ? scopedResumes.attachment : undefined, scopedResumes.fallback]
          .some((item) => item?.status === 'extracting' && Date.now() - item.capturedAt < resumeCaptureTimeout);
        const deadline = Date.now() + resumeCaptureTimeout;
        while (preferences.includeResume && documentPreferences.resumeContext && extracting() && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          scopedResumes = await readApplicationResumes(scope);
        }
      }
      const resolved = resolveApplicationResume(scopedResumes, documents.snapshot, profile.id, documentPreferences,
        preferences?.includeResume ?? includeResume === true);
      const nextSavedResume = resumeAnswerContext(resolved.savedResume);
      const nextPlan = prepareAutofillPlan({ scan: fresh, tabId: page.tabId, documentId: page.documentId, profile,
        settings, mappings, documents, documentRevision: resolved.context?.revision, savedResumeContext: nextSavedResume })({ overrides: analyzed?.overrides, bindings });
      const next = { scan: fresh, tabId: page.tabId, pageId: page.documentId, profile, plan: nextPlan,
        documents: resolved.context, manualJobDescription: scopedResumes.jobDescription?.text,
        savedResumeContext: nextSavedResume, savedPreferences: savedSettings };
      const questions = autofillGenerationQuestions(next, preferences?.textareaMode ?? textareaMode, preferences?.autoFillDrafts ?? autoFillDrafts)
        .filter(({ id }) => !target || id === target.id);
      if (!questions.length) {
        if (target) throw new Error('The selected question is no longer empty or eligible. Review its current value on the website.');
        traceAutofill('AUTOFILL_COMPLETED', trace);
        const unresolvedTextarea = fresh.fields.some((field) => field.required && isMultiline(field) &&
          field.hasValue === false && field.interactable);
        setFillPhase(standardIssues || unresolvedTextarea ? 'PARTIALLY_COMPLETED' : 'COMPLETED');
        return;
      }
      if (!preferences) {
        setFillPhase('PARTIALLY_COMPLETED');
        return;
      }
      const request = prepareGeneration(next, questions.map(({ id }) => id), preferences, target?.facts ?? '');
      if (!request) throw new Error('The unanswered questions changed. Scan the current page and retry.');
      const priorScope = generation?.request.scope;
      const priorUnresolved = target && priorScope && priorScope.documentRevision === request.scope.documentRevision &&
        priorScope.jobRevision === request.scope.jobRevision && priorScope.profileRevision === request.scope.profileRevision ? {
          answers: unresolvedAnswers.filter((answer) => answer.status !== 'ready').filter(({ questionId }) => questionId !== target.id),
          issues: unresolvedIssues.filter(({ questionId }) => questionId && questionId !== target.id),
        } : undefined;
      const context = { ...trace, requestId: request.requestId, fieldIds: questions.map(({ fieldId }) => fieldId), count: questions.length };
      traceAutofill('AI_QUESTIONS_COLLECTED', context);
      await saveGenerationSession({ ...startGeneration(request), windowId: page.windowId, pageUrl: page.url,
        resumeRevision: nextSavedResume, priorExecution, priorUnresolved, profileFillFailed: standardIssues });
      traceAutofill('AI_REQUEST_PREPARED', context);
      void trackPreparation?.('AI_GENERATION_STARTED', `generation:${request.requestId}`, (record) => {
        if (record.answers.some(({ requestId }) => requestId === request.requestId)) return false;
        record.answers = [...record.answers, { requestId: request.requestId, generated: 0, approved: [],
          unresolved: request.questions.length }].slice(-500);
      }).catch(() => {});
      await browser.runtime.sendMessage({ type: 'applypilot/ai-generation', action: 'generate', requestId: request.requestId,
        tabId: page.tabId, windowId: page.windowId, profileId: profile.id }).catch(() => {
        // The worker also discovers the persisted request on startup.
      });
      setFillPhase('IDLE');
    } catch (error) {
      setFillPhase('GENERATION_FAILED');
      setGenerationError(error instanceof Error ? error.message : 'Local AI generation failed. Retry Autofill.');
    } finally { setStarting(false); }
  }

  async function fillReviewed(plan: AutofillPlan, operations: PreparedOperation[]) {
    setFillPhase('FILLING_PROFILE_FIELDS');
    const completed = await execute(plan, operations, () => setFillPhase('VERIFYING'));
    setFillPhase(completed?.status === 'COMPLETED' ? 'COMPLETED' : completed?.status === 'COMPLETED_WITH_ERRORS' ?
      'PARTIALLY_COMPLETED' : completed?.status === 'CANCELLED' ? 'CANCELLED' : 'IDLE');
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

  const displayPhase = scanButton.busy ? 'SCANNING' : generationBusy || fillPhase === 'IDLE' ? generationPhase : fillPhase;
  const processed = generation?.questionsProcessed ?? 0;
  const attempted = new Set(sameApplicantContext ? [...aiQuestions.filter(({ fieldId }) => !aiRestored.has(fieldId)).map(({ id }) => id),
    ...generation?.priorUnresolved?.answers.map(({ questionId }) => questionId) ?? [],
    ...generation?.priorUnresolved?.issues.flatMap(({ questionId }) => questionId ? [questionId] : []) ?? []] : []);
  const pendingAI = generationBusy ? generation?.status === 'generating' || generation?.status === 'prompt-ready' ?
    Math.max(0, aiQuestions.length - processed) : 0 : eligible.filter(({ id }) => !attempted.has(id)).length;
  const verifiedAI = aiQuestions.filter(({ fieldId }) => filledAI(fieldId)).length;
  const validatedAI = generation?.answers.filter(({ status }) => status === 'ready').length ?? 0;
  const unresolvedAI = sameApplicantContext && !generationBusy ? new Set([
    ...aiQuestions.map(({ id }) => id), ...questionNotes.keys(),
  ].filter((id) => fields.get(id)?.hasValue === false && !filledAI(id))).size : 0;
  const unavailable = !profile ? 'Select an applicant profile to autofill.' :
    !draftsLoaded || !documents.loaded ? 'Loading answers and documents…' :
    storageError ? 'Answer drafts could not be loaded. Reopen the panel to retry.' :
    aiCount && aiUnavailable ? aiUnavailable : !selected.length && !aiPending ? 'No executable answers or eligible AI questions remain.' : undefined;

  return <section aria-labelledby="analysis-heading">
    <h2 id="analysis-heading" className="sr-only">Application fields</h2>
    {aiBlocked && <p className="mb-2 text-xs font-medium text-slate-700">{employerAIRestriction}</p>}
    {storage.error && <p role="alert" className="text-sm text-rose-800">{storage.error}</p>}
    {storageError && <p role="status" className="text-xs text-amber-900">Answer drafts may be unavailable when you reopen the panel.</p>}
    {outdatedGeneration && <div className="mb-2 space-y-1 text-xs">
      <p role="status">The application resume changed. Review the earlier AI answers.</p>
      {undoGenerated && resumeDecision?.resume && !aiUnavailable && <button type="button" className={secondaryButton}
        disabled={executing || starting || generationBusy} onClick={() => void autofill(true)}>Regenerate AI answers</button>}
    </div>}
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
    {(generationError || generation?.error) && <p role="alert" className="mb-2 text-xs text-rose-800">{generationError || generation?.error}</p>}
    {plan && <fieldset disabled={executing} className="min-w-0">
      <dl aria-label="Autofill summary" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-700">
        {Object.entries({ Detected: entries.length,
          Filled: entries.filter(({ field }) => field.hasValue === true && !field.invalid && !field.adapter?.invalid).length,
          'AI questions pending': pendingAI, ...(unresolvedAI > 0 && { 'Unresolved AI questions': unresolvedAI }) })
          .map(([label, count]) => <div key={label} className="flex items-baseline gap-1">
            <dt>{label}</dt><dd className="font-semibold tabular-nums text-slate-950">{count}</dd>
          </div>)}
      </dl>
      {generation && <p role="status" className="mt-1 text-xs text-slate-700">
        {generation.status === 'generating' || generation.status === 'prompt-ready' ? `Processing question ${Math.min(processed + 1, aiQuestions.length)} of ${aiQuestions.length} · ${
          generation.processing?.stage === 'validating' ? 'Validating answer' : generation.processing?.stage === 'generating' ? 'Generating answer' : 'Searching resume evidence'}` :
          generation.status === 'applying' ? `Filling textarea · ${verifiedAI} of ${validatedAI}` :
            `Verified AI fills: ${verifiedAI} of ${aiQuestions.length}`}
      </p>}
      <details className="mt-2 rounded-lg border border-slate-200 bg-white p-2.5" aria-label="Needs attention">
        <summary className="cursor-pointer text-sm font-medium">Needs attention · {attention.length}</summary>
        {!attention.length && <p className="py-2 text-xs text-slate-600">No fields need attention.</p>}
        <div id="application-field-rows" className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white empty:hidden">
          {attention.map(renderRow)}
        </div>
      </details>
      {message && <p role="status" className="text-xs text-sky-900">{message}</p>}
      {generation && !generationBusy && <details className="mt-2 rounded-lg border border-slate-200 bg-white p-2.5 text-xs" aria-label="Autofill results">
        <summary className="cursor-pointer text-sm font-medium">Autofill results</summary>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-2 gap-y-1">
          <dt>Required AI questions filled</dt><dd>{aiQuestions.filter(({ required, fieldId }) => required && filledAI(fieldId)).length}</dd>
          <dt>Optional AI questions filled</dt><dd>{aiQuestions.filter(({ required, fieldId }) => !required && filledAI(fieldId)).length}</dd>
          <dt>Questions needing more information</dt><dd>{needsInformation}</dd>
          <dt>Partial drafts for review</dt><dd>{partialEvidence}</dd>
          <dt>Failed questions</dt><dd>{failedAI.size}</dd>
          <dt>Blocked or skipped questions</dt><dd>{rejectedBeforeGeneration.size}</dd>
          <dt>Required fields remaining</dt><dd>{remaining}</dd>
        </dl>
      </details>}
    </fieldset>}
    <details className="mt-3 rounded-lg border border-slate-200 bg-white text-sm" aria-label="Advanced diagnostics">
      <summary className="cursor-pointer px-3 py-2 font-medium text-slate-700">Advanced diagnostics</summary>
      <div className="space-y-3 border-t border-slate-100 px-3 py-2">
        <ResumeContextDiagnostics document={diagnosticResume}
          source={resumeDecision?.available?.source ?? (!resumeSelection && diagnosticResume ? 'ACTIVE' : undefined)}
          enabled={includeResume === true && documents.preferences.resumeContext} selection={resumeSelection}
          generation={sameApplicantContext ? generation ?? undefined : undefined} />
        <dl aria-label="Textarea AI diagnostics" className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-xs">
          <dt>Job description characters available</dt><dd>{(scan.jobContext?.description?.value ?? scan.job?.description?.value ?? manualJobDescription)?.length ?? 0}</dd>
          <dt>Eligible questions</dt><dd>{generation?.request.questions.length ?? aiCount}</dd>
          <dt>Questions sent to Ollama</dt><dd>{Object.values(generation?.questionAttempts ?? {}).filter(({ sent }) => sent).length}</dd>
          <dt>Valid generated answers</dt><dd>{validatedAI}</dd>
          <dt>Partial drafts for review</dt><dd>{partialEvidence}</dd>
          <dt>Unresolved AI questions</dt><dd>{unresolvedAI}</dd>
          <dt>Rejected before generation</dt><dd>{rejectedBeforeGeneration.size ||
            (generation?.failureStage === 'preflight' ? 'Application or context changed' : 0)}</dd>
          <dt>Insufficient applicant information</dt><dd>{needsInformation}</dd>
          <dt>Ollama generation failed</dt><dd>{generation?.issues.filter(({ code }) => code === 'generation-failed').length ||
            (generation?.failureStage === 'generation' ? 'Run interrupted' : 0)}</dd>
          <dt>Response validation failed</dt><dd>{generation?.issues.filter(({ code }) => code === 'invalid-answer' || code === 'invalid-response').length ||
            (generation?.failureStage === 'validation' ? 'Could not validate against current fields' : 0)}</dd>
          <dt>Textarea execution failed</dt><dd>{generation?.issues.filter(({ code }) => code === 'execution-failed').length ||
            (generation?.failureStage === 'execution' ? 'Run interrupted' : 0)}</dd>
          <dt>Successfully filled</dt><dd>{aiQuestions.filter(({ fieldId }) => filledAI(fieldId)).length}</dd>
        </dl>
        {sameApplicantContext && generation?.issues.length ? <ul aria-label="AI failure reasons" className="space-y-1 text-xs">
          {generation.issues.map(({ questionId, code, message }, index) => <li key={`${questionId ?? code}-${index}`}>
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
    <AutofillActions session={session} scan={scanButton} count={selected.length} remaining={remaining}
      aiPending={aiPending && draftsLoaded && documents.loaded && !storageError}
      phase={displayPhase === 'COMPLETED' && (remaining || aiCount) ? 'PARTIALLY_COMPLETED' : displayPhase}
      disabledReason={unavailable}
      generationProgress={displayPhase === 'GENERATING_AI_ANSWERS' && aiQuestions.length ? `${Math.min(processed + 1, aiQuestions.length)} of ${aiQuestions.length}` : undefined}
      blocked={executing || starting || generationBusy || !profile || !plan || !draftsLoaded || !documents.loaded || storageError}
      generationBusy={generationBusy} priorUndo={priorUndo} fill={() => void autofill()} stop={stop}
      undo={() => { setFillPhase('IDLE'); undo(); }} recovery={recovery}
      retry={plan && retry.length ? () => fillReviewed(plan, retry) : undefined} />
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
    const unresolvedAnswer = !field.hasValue ? unresolvedAnswers.find(({ questionId, status }) => questionId === field.id && status !== 'ready') : undefined;
    return <div key={field.id}><ProposalCard generationNote={field.hasValue && outdatedDraft(field.id) ?
      'An earlier AI draft used a different resume. Review the text on the website.' : questionNotes.get(field.id)}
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
      {unresolvedAnswer && <div className="space-y-1 px-3 pb-3 text-xs">
        {unresolvedAnswer.status === 'partial_evidence' && <details>
          <summary className="cursor-pointer font-medium">Review partial draft</summary>
          <p className="my-1 whitespace-pre-wrap">{unresolvedAnswer.answer}</p>
          {!override?.answer && <button type="button" className={secondaryButton} disabled={executing || generationBusy}
            onClick={() => updateDraft(entry, field, { answer: unresolvedAnswer.answer })}>Edit partial draft</button>}
        </details>}
        <label className="block">Verified facts for this question
          <textarea className={inputClass} value={verifiedFacts[field.id] ?? ''} maxLength={maxApplicantNotesLength} rows={3}
            onChange={(event) => setVerifiedFacts({ ...verifiedFacts, [field.id]: event.currentTarget.value })} />
        </label>
        <button type="button" className={secondaryButton} disabled={starting || executing || Boolean(aiUnavailable) || !verifiedFacts[field.id]?.trim()}
          onClick={() => void autofill(false, { id: field.id, facts: verifiedFacts[field.id]!.trim() })}>Generate Answer</button>
      </div>}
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
