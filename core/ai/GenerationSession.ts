import type { GeneratedAnswer, GenerationError, GenerationRequest, ImportedGeneration } from './AnswerGeneration';
import type { ExecutionSession } from '../../models/execution';
import type { OllamaStage, QuestionAttempt } from './Ollama';
import type { ResumeRequestEvidence, resumeAnalysisCounts } from './ResumeAnalysis';

export interface GenerationSession {
  version: 1;
  request: GenerationRequest;
  createdAt: string;
  status: 'prompt-ready' | 'generating' | 'response-ready' | 'applying' | 'completed' | 'failed' | 'review-required' | 'needs-information' | 'cancelled';
  windowId?: number;
  pageUrl?: string;
  resumeRevision?: string;
  apiDispatched?: boolean;
  questionsProcessed?: number;
  questionAttempts?: Record<string, QuestionAttempt>;
  requestEvidence?: Record<string, ResumeRequestEvidence>;
  lastPrompt?: ResumeRequestEvidence['messages'];
  resumeAnalysis?: ReturnType<typeof resumeAnalysisCounts> & { chunks: number; incomplete: boolean; cached: boolean };
  processing?: { ids: string[]; stage: OllamaStage };
  batchIssues?: GenerationError[];
  failureStage?: 'preflight' | 'generation' | 'validation' | 'execution';
  profileFillFailed?: boolean;
  execution?: ExecutionSession;
  priorExecution?: ExecutionSession;
  priorUnresolved?: { answers: Extract<GeneratedAnswer, { status: 'needs_information' | 'partial_evidence' }>[]; issues: GenerationError[] };
  startedAt?: number;
  pendingResponse?: string;
  error?: string;
  answers: GeneratedAnswer[];
  issues: GenerationError[];
}

export function startGeneration(request: GenerationRequest): GenerationSession {
  return { version: 1, request, createdAt: new Date().toISOString(), status: 'prompt-ready', answers: [], issues: [] };
}

export function recordImport(session: GenerationSession, imported: ImportedGeneration): GenerationSession {
  const byId = new Map(session.answers.map((answer) => [answer.questionId, answer]));
  for (const answer of imported.response.answers) byId.set(answer.questionId, answer);
  const answers = [...byId.values()];
  return { ...session, answers, pendingResponse: undefined, error: undefined,
    status: answers.some(({ status }) => status !== 'needs_information') ? 'review-required' : 'needs-information',
    issues: imported.issues };
}
