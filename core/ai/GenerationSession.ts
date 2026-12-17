import type { GeneratedAnswer, GenerationError, GenerationRequest, ImportedGeneration } from './AnswerGeneration';
import type { ExecutionSession } from '../../models/execution';
import type { ScannedField } from '../../models/field';
import { questionRevision } from '../classification/ApplicationQuestions';
import type { OllamaDraftAttempt, OllamaRequestEvidence, OllamaStage, QuestionAttempt } from './Ollama';

export interface GenerationSession {
  version: 1;
  request: GenerationRequest;
  createdAt: string;
  status: 'prompt-ready' | 'generating' | 'response-ready' | 'applying' | 'completed' | 'failed' | 'review-required' | 'needs-information' | 'cancelled';
  windowId?: number;
  pageUrl?: string;
  pageId?: string;
  documentId?: string;
  resumeRevision?: string;
  resumeAssociationKey?: string;
  resumeAssociationRevision?: string;
  completedQuestions?: string[];
  dispatchCounts?: Record<string, number>;
  queueWaitMs?: Record<string, number>;
  transientRetries?: Record<string, number>;
  filledValueRevisions?: Record<string, string>;
  fillAttempts?: Record<string, number>;
  reconciledScanId?: string;
  reconciliationPass?: boolean;
  reconciliationRequest?: GenerationRequest;
  lateQuestionRevisions?: Record<string, string>;
  questionsProcessed?: number;
  questionAttempts?: Record<string, QuestionAttempt>;
  requestEvidence?: Record<string, Omit<OllamaRequestEvidence, 'messages' | 'rawResponse' | 'resumeContext' | 'jobContext'>>;
  captureDiagnostics?: boolean;
  draftAttempts?: Record<string, OllamaDraftAttempt[]>;
  lastPrompt?: OllamaRequestEvidence['messages'];
  processing?: { ids: string[]; stage: OllamaStage | 'queued' | 'filling' | 'verifying' };
  batchIssues?: GenerationError[];
  failureStage?: 'preflight' | 'generation' | 'validation' | 'execution';
  profileFillFailed?: boolean;
  profileFillIssue?: ExecutionSession['issue'];
  execution?: ExecutionSession;
  priorExecution?: ExecutionSession;
  priorUnresolved?: {
    answers: Extract<GeneratedAnswer, { status: 'needs_information' | 'partial_evidence' }>[];
    issues: GenerationError[];
    revisions: Record<string, string>;
  };
  startedAt?: number;
  lastTurnAt?: number;
  availableAt?: number;
  pausedReason?: string;
  requiredRemaining?: number;
  newFieldIds?: string[];
  excludedQuestionIds?: string[];
  pendingResponse?: string;
  error?: string;
  answers: GeneratedAnswer[];
  issues: GenerationError[];
}

export const generationPending = ({ status }: Pick<GenerationSession, 'status'>) =>
  status === 'prompt-ready' || status === 'generating' || status === 'response-ready' || status === 'applying';

export function startGeneration(request: GenerationRequest): GenerationSession {
  return { version: 1, request, createdAt: new Date().toISOString(), status: 'prompt-ready', answers: [], issues: [] };
}

export function isGeneratedExecution(execution: ExecutionSession | undefined) {
  return Boolean(execution && execution.owner === execution.scope.sessionId);
}

export function retainedGenerationProgress(previous: GenerationSession | null | undefined,
  request: GenerationRequest, fields: readonly ScannedField[]): Pick<GenerationSession, 'filledValueRevisions' | 'priorUnresolved'> {
  if (!previous || previous.request.pipelineRevision !== request.pipelineRevision) return {};
  const { scope } = request;
  const prior = previous.request.scope;
  if (prior.tabId !== scope.tabId || prior.applicationId !== scope.applicationId || prior.profileId !== scope.profileId ||
    prior.profileRevision !== scope.profileRevision || prior.documentRevision !== scope.documentRevision || prior.jobRevision !== scope.jobRevision) return {};

  const live = new Map(fields.map((field) => [field.id, field]));
  const requested = new Set(request.questions.map(({ id }) => id));
  const revisions = new Map([
    ...Object.entries(previous.priorUnresolved?.revisions ?? {}),
    ...Object.entries(previous.lateQuestionRevisions ?? {}),
    ...previous.request.questions.map(({ id, revision }): [string, string] => [id, revision]),
  ]);
  const unchanged = ([id, revision]: [string, string]) => {
    const field = live.get(id);
    return !requested.has(id) && field !== undefined && questionRevision(field) === revision;
  };
  const retainedQuestions = new Map([...revisions].filter(unchanged));
  const answers = new Map([...previous.priorUnresolved?.answers ?? [], ...previous.answers].map((answer) => [answer.questionId, answer]));
  const filled = new Map(Object.entries(previous.filledValueRevisions ?? {}));
  // Older retries saved the verified operation but did not carry its value revision forward.
  for (const execution of [previous.priorExecution, previous.execution]) {
    if (!execution || !isGeneratedExecution(execution)) continue;
    const restored = new Set(execution.restorations.filter(({ status }) => status === 'RESTORED').map(({ id }) => id));
    for (const { id, fieldId, status, verification, valueRevision } of execution.results) {
      if (restored.has(id)) {
        if (filled.get(fieldId) === valueRevision) filled.delete(fieldId);
      } else if (valueRevision && verification === 'verified' && (status === 'FILLED' || status === 'ALREADY_CORRECT')) {
        filled.set(fieldId, valueRevision);
      }
    }
  }
  return {
    filledValueRevisions: Object.fromEntries([...filled].filter(([id, revision]) => {
      const field = live.get(id);
      return !requested.has(id) && (!revisions.has(id) || retainedQuestions.has(id)) &&
        field?.hasValue === true && field.valueRevision === revision;
    })),
    priorUnresolved: {
      answers: [...answers.values()].flatMap((answer) => answer.status !== 'ready' && retainedQuestions.has(answer.questionId) ? [answer] : []),
      issues: [...previous.priorUnresolved?.issues ?? [], ...previous.issues].filter(({ questionId }) =>
        questionId !== undefined && retainedQuestions.has(questionId)),
      revisions: Object.fromEntries(retainedQuestions),
    },
  };
}

export type GenerationQuestionStatus = 'READY' | 'PARTIAL_EVIDENCE' | 'NEEDS_INFORMATION' | 'SKIPPED' |
  'GENERATION_ERROR' | 'VALIDATION_ERROR' | 'FILL_ERROR' | 'PENDING' | 'GENERATING' | 'VALIDATING' | 'REPAIRING' | 'FILLING' | 'FILLED';

export function generationQuestionStatus(session: GenerationSession, questionId: string): GenerationQuestionStatus | undefined {
  const fieldId = session.request.questions.find(({ id }) => id === questionId)?.fieldId;
  const stage = session.processing?.ids.includes(questionId) && session.processing.stage;
  if (stage === 'generating') return 'GENERATING';
  if (stage === 'validating') return 'VALIDATING';
  if (stage === 'repairing') return 'REPAIRING';
  if (stage === 'filling') return 'FILLING';
  const result = session.execution?.results.findLast((row) => row.fieldId === fieldId);
  const issues = session.issues.filter((issue) => issue.questionId === questionId || issue.questionId === undefined && session.status === 'failed');
  if (issues.some(({ code }) => code === 'execution-failed') ||
    result && (result.status !== 'FILLED' && result.status !== 'ALREADY_CORRECT' || result.verification !== 'verified')) return 'FILL_ERROR';
  const answer = session.answers.find((answer) => answer.questionId === questionId);
  if (fieldId && session.filledValueRevisions?.[fieldId]) return 'FILLED';
  if (!result && answer?.status === 'ready' && session.status === 'failed' && session.failureStage === 'execution') return 'FILL_ERROR';
  if (answer) return answer.status === 'ready' ? 'READY' : answer.status === 'partial_evidence' ? 'PARTIAL_EVIDENCE' : 'NEEDS_INFORMATION';
  if (issues.some(({ code }) => code === 'stale-scope') || session.failureStage === 'preflight') return 'SKIPPED';
  if (issues.some(({ code }) => code === 'invalid-answer')) return 'VALIDATION_ERROR';
  if (issues.some(({ code }) => code === 'generation-failed' || code === 'invalid-response')) return 'GENERATION_ERROR';
  if (session.status === 'failed' && session.failureStage === 'validation') return 'VALIDATION_ERROR';
  if (issues.length || session.status === 'failed') return 'GENERATION_ERROR';
  if (fieldId && generationPending(session)) return 'PENDING';
}

export function recordImport(session: GenerationSession, imported: ImportedGeneration): GenerationSession {
  const byId = new Map(session.answers.map((answer) => [answer.questionId, answer]));
  for (const answer of imported.response.answers) byId.set(answer.questionId, answer);
  const answers = [...byId.values()];
  return { ...session, answers, pendingResponse: undefined, error: undefined,
    status: answers.some(({ status }) => status !== 'needs_information') ? 'review-required' : 'needs-information',
    issues: imported.issues };
}
