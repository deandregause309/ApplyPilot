import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { prepareAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { aiEligible, applicationId, questionId, questionText, scopedOverride } from '../../core/classification/ApplicationQuestions';
import { applicationBlocksAI, employerAIRestriction } from '../../core/classification/ApplicationAIPolicy';
import { isMultiline, normalizeMultiline, validateFreeText } from '../../core/classification/FreeText';
import { answerQuestion, applicationSavedAnswer, protectedQuestion, resumeAnswerContext, savedScopeWarning } from '../../core/classification/SavedAnswerContext';
import { findSavedDuplicates } from '../../core/classification/SavedAnswerMatcher';
import { maxGenerationQuestions, prepareGeneration, requiredGenerationQuestions } from '../../core/ai/AnswerGeneration';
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
import { activeDocument } from '../../models/document';
import { defaultSavedAnswerPreferences, type AnswerScope } from '../../models/saved-answer';
import type { ScanResult } from '../../models/scanner';
import { AutofillActions, type ScanActionButton } from '../autofill/AutofillActions';
import { inputClass, secondaryButton } from '../profiles/controls';
import { ProposalCard, statusLabels } from './ProposalCard';
import { reviewAnswerIdentity, reviewFieldIdentity } from './ReviewRevision';
import type { AnalysisStorageState } from './use-analysis-storage';
import { useAnswerDrafts } from './use-answer-drafts';
import { resumeContextSource } from '../../core/documents/ResumeContext';
import type { DocumentsState } from '../resumes/use-documents';
import { CurrentAnswerSave } from './SavedAnswerActions';
import type { TrackPreparation } from '../../lib/applications/preparation';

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
  highlight, stop, undo, reanalyze, remaining, advanced, recovery, trackPreparation, scanButton, generation, generationBusy, refreshScan, priorUndo }: {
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
  const [fillPhase, setFillPhase] = useState<AutofillPhase>('IDLE');
  const { settings, mappings } = storage.data;
  const { savedAnswers, ...classificationSettings } = settings;
  const savedSettings = savedAnswers ?? defaultSavedAnswerPreferences;
  const savedRevision = JSON.stringify(savedSettings);
  const revision = JSON.stringify([classificationSettings, mappings.map(({ id, semantic, updatedAt }) => [id, semantic, updatedAt])]);
  const profileRevision = profile ? profileContextRevision(profile) : undefined;
  const savedResume = documents.loaded && profile ? resumeAnswerContext(activeDocument(documents.snapshot, profile.id, 'RESUME')) : undefined;
  const resumeContext = profile ? resumeContextSource(documents.snapshot, profile.id, documents.preferences) : undefined;
  const documentRevision = resumeContext?.revision;
  const aiBlocked = useMemo(() => applicationBlocksAI(scan), [scan]);
  const fields = useMemo(() => new Map(scan.fields.map((field) => [field.id, field])), [scan]);
  const prepare = useMemo(() => {
    if (!storage.loaded) return undefined;
    try {
      return prepareAutofillPlan({ scan, tabId: page.tabId, documentId: page.documentId, profile,
        settings, mappings, documents, documentRevision });
    } catch (error) {
      traceScan('classification-failed', { tabId: page.tabId, scanId: scan.id }, error);
      return null;
    }
  }, [scan, page.tabId, page.documentId, profile, settings, mappings, storage.loaded, documents, documentRevision]);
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
    savedResumeContext: savedResume, savedPreferences: savedSettings } : undefined;
  const aiCount = current ? requiredGenerationQuestions(current).length : 0;
  const aiPending = aiCount > 0;
  const summary = {
    Detected: entries.length, Ready: ready.length, 'Needs review': entries.filter(({ lane }) => lane === 'Review').length,
    'Profile answers': ready.filter(({ entry }) => entry.source === 'profile' || entry.source === 'derived').length,
    'Saved ready': ready.filter(({ entry }) => entry.source === 'saved-answer').length,
    'Similar to review': entries.filter(({ entry }) => entry.status !== 'READY' && entry.savedSuggestions?.some(({ type }) => type === 'SIMILAR' || type === 'PARTIAL')).length,
    'Required without drafts': aiCount,
    'AI approved': ready.filter(({ entry }) => entry.source === 'ai-generated').length,
    'Manual only': entries.filter(({ lane }) => lane === 'Manual').length,
    Attachments: ready.filter(({ entry }) => entry.attachment).length,
  };
  const selected = ready.flatMap(({ field, identity, operation }) => operation && excluded[field.id] !== identity ? [operation] : []);
  const failed = new Set(session?.results.filter(failedOperation).map(({ fieldId }) => fieldId));
  const results = new Map(session?.results.map((item) => [item.fieldId, item]));
  const restored = new Set(session?.restorations.filter(({ status }) => status === 'RESTORED').map(({ fieldId }) => fieldId));
  const generationPhase: AutofillPhase = generation?.status === 'applying' ?
    (generation.execution?.completedAt ? 'VERIFYING' : 'FILLING_TEXTAREAS') :
    generation?.status === 'response-ready' ? 'PARSING_RESPONSE' :
    generationBusy ? 'GENERATING_AI_ANSWERS' :
    generation?.status === 'completed' && !generation.execution?.status.includes('UNDONE') ? 'COMPLETED' :
    generation?.status === 'failed' ? 'GENERATION_FAILED' :
    generation?.status === 'needs-information' || generation?.status === 'review-required' ? 'REVIEW_REQUIRED' :
    generation?.status === 'cancelled' ? 'CANCELLED' : 'IDLE';
  const questionNotes = new Map(generation?.answers.flatMap((answer): [string, string][] =>
    answer.status === 'needs_information' ? [[answer.questionId, answer.missingInformation.join(' ')]] : []));
  for (const issue of generation?.issues ?? []) if (issue.questionId) questionNotes.set(issue.questionId, issue.message);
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

  async function autofill() {
    if (!plan || !profile || starting || generationBusy) return;
    setStarting(true);
    setGenerationError('');
    setFillPhase(selected.length ? 'FILLING_PROFILE_FIELDS' : 'PREPARING_PROMPT');
    const trace = { tabId: page.tabId, requestId: crypto.randomUUID(), count: selected.length };
    traceAutofill('AUTOFILL_STARTED', trace);
    try {
      let fresh = scan;
      let priorExecution: ExecutionSession | undefined;
      let standardIssues = false;
      if (selected.length) {
        const completed = await execute(plan, selected);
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
      const nextPlan = prepareAutofillPlan({ scan: fresh, tabId: page.tabId, documentId: page.documentId, profile,
        settings, mappings, documents, documentRevision })({ overrides: analyzed?.overrides, bindings });
      const next = { scan: fresh, tabId: page.tabId, pageId: page.documentId, profile, plan: nextPlan,
        documents: resumeContext, savedResumeContext: savedResume, savedPreferences: savedSettings };
      const questions = requiredGenerationQuestions(next).slice(0, maxGenerationQuestions);
      if (!questions.length) {
        traceAutofill('AUTOFILL_COMPLETED', trace);
        setFillPhase(standardIssues ? 'PARTIALLY_COMPLETED' : 'COMPLETED');
        return;
      }
      const preferences = await readGenerationPreferences();
      const request = prepareGeneration(next, questions.map(({ id }) => id), preferences);
      if (!request) throw new Error('The unanswered questions changed. Scan the current page and retry.');
      const context = { ...trace, requestId: request.requestId, fieldIds: questions.map(({ fieldId }) => fieldId), count: questions.length };
      traceAutofill('AI_QUESTIONS_COLLECTED', context);
      await saveGenerationSession({ ...startGeneration(request), windowId: page.windowId, pageUrl: page.url,
        resumeRevision: savedResume, priorExecution });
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

  const displayPhase = fillPhase === 'IDLE' ? generationPhase : fillPhase;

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
    {(generationError || generation?.error) && <p role="alert" className="mb-2 text-xs text-rose-800">{generationError || generation?.error}</p>}
    {plan && <fieldset disabled={executing} className="min-w-0">
      <dl aria-label="Autofill summary" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-700">
        {Object.entries({ Detected: entries.length, Filled: entries.filter(({ lane }) => lane === 'Filled').length,
          'Required AI questions': generationBusy && !aiBlocked ? generation?.request.questions.length ?? aiCount : aiCount })
          .map(([label, count]) => <div key={label} className="flex items-baseline gap-1">
            <dt>{label}</dt><dd className="font-semibold tabular-nums text-slate-950">{count}</dd>
          </div>)}
      </dl>
      <details className="mt-2 rounded-lg border border-slate-200 bg-white p-2.5" aria-label="Needs attention">
        <summary className="cursor-pointer text-sm font-medium">Needs attention · {summary['Needs review'] + summary['Manual only']}</summary>
      {entries.length > 0 && <>
        {profile && !ready.length && <p className="mb-2 text-xs text-slate-600">Review the fields below to add or confirm answers.</p>}
        {message && <p role="status" className="text-xs text-sky-900">{message}</p>}
        {!visible.length && <p className="py-3 text-sm text-slate-600">No fields match the current filters.</p>}
        <div id="application-field-rows" className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white empty:hidden">
          {visible.map(({ entry, field, override, identity, operation }) => {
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
            return <ProposalCard key={field.id} generationNote={questionNotes.get(field.id)} entry={entry} field={field} profile={profile} override={override}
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
              }} />;
          })}
        </div>
      </>}
      </details>
    </fieldset>}
    <details className="mt-3 rounded-lg border border-slate-200 bg-white text-sm" aria-label="Advanced diagnostics">
      <summary className="cursor-pointer px-3 py-2 font-medium text-slate-700">Advanced diagnostics</summary>
      <div className="space-y-3 border-t border-slate-100 px-3 py-2">
        {plan && <dl aria-label="Classification summary" className="grid grid-cols-2 gap-2 text-xs">
          {Object.entries(summary).map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}
        </dl>}
        {entries.length > 0 && <fieldset disabled={executing}>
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
      phase={displayPhase === 'COMPLETED' && remaining ? 'PARTIALLY_COMPLETED' : displayPhase}
      blocked={executing || starting || generationBusy || !profile || !plan || !draftsLoaded || !documents.loaded || storageError}
      generationBusy={generationBusy} priorUndo={priorUndo} fill={() => void autofill()} stop={stop}
      undo={() => { setFillPhase('IDLE'); undo(); }} recovery={recovery}
      retry={plan && retry.length ? () => fillReviewed(plan, retry) : undefined} />
  </section>;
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
