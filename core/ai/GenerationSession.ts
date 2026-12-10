import type { GeneratedAnswer, GenerationError, GenerationRequest, ImportedGeneration } from './AnswerGeneration';
import type { ExecutionSession } from '../../models/execution';

export interface GenerationSession {
  version: 1;
  request: GenerationRequest;
  createdAt: string;
  status: 'prompt-ready' | 'generating' | 'response-ready' | 'applying' | 'completed' | 'failed' | 'review-required' | 'needs-information' | 'cancelled';
  windowId?: number;
  pageUrl?: string;
  resumeRevision?: string;
  apiDispatched?: boolean;
  execution?: ExecutionSession;
  priorExecution?: ExecutionSession;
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
    status: answers.some(({ status }) => status === 'ready') ? 'review-required' : 'needs-information',
    issues: imported.issues };
}
