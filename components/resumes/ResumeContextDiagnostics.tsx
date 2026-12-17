import { useState } from 'react';
import { requiredAnswerComponents } from '../../core/ai/BackgroundDraftPolicy';
import { generationQuestionStatus, type GenerationSession } from '../../core/ai/GenerationSession';
import type { ApplicantDocument } from '../../models/document';
import type { ApplicationResume } from '../../models/application-resume';
import { statusText, type OperationResult } from '../../models/execution';

const sourceLabels = { TAILORED: 'Tailored resume upload', LIBRARY: 'Selected from the library', ATTACHED: 'Attached to application',
  SELECTED: 'Selected for application', ACTIVE: 'Active library resume', MASTER: 'Explicit master resume' };
const statusLabels = {
  READY: 'Ready', PARTIAL_EVIDENCE: 'Partial evidence', NEEDS_INFORMATION: 'Needs information',
  GENERATION_ERROR: 'Generation error', VALIDATION_ERROR: 'Validation error', FILL_ERROR: 'Fill error',
  SKIPPED: 'Skipped',
  PENDING: 'Pending', GENERATING: 'Generating', VALIDATING: 'Validating', REPAIRING: 'Repairing', FILLING: 'Filling', FILLED: 'Filled',
};
const yesNo = (value: boolean) => value ? 'Yes' : 'No';

export function ResumeContextDiagnostics({ document, source, selection, enabled, generation, current, capture, setCapture, busy,
  reviewedByField, restoredReview }: {
  document?: ApplicantDocument;
  source?: keyof typeof sourceLabels;
  selection?: ApplicationResume;
  enabled: boolean;
  generation?: GenerationSession;
  current: boolean;
  capture: boolean;
  setCapture: (value: boolean) => void;
  busy: boolean;
  reviewedByField: ReadonlyMap<string, OperationResult>;
  restoredReview: ReadonlySet<string>;
}) {
  const [preview, setPreview] = useState(false);
  const [copied, setCopied] = useState('');
  const extraction = document?.extraction;
  const resumeSource = generation?.request.resume?.source ?? source ?? selection?.source;
  const prompt = generation?.captureDiagnostics ? generation.lastPrompt : undefined;
  const rows = {
    'Resume filename': generation?.request.resume?.filename ?? document?.filename ?? selection?.filename ?? '—',
    'Resume source': resumeSource ? sourceLabels[resumeSource] : '—',
    'Resume context enabled': yesNo(enabled),
    'Resume parsing status': selection?.status ?? extraction?.status ?? '—',
    'Extracted resume characters': generation?.request.resume?.extractedCharacters ?? (extraction?.correctedText ?? extraction?.originalText)?.length ?? 0,
    ...(generation && {
      Run: current ? 'Current application context' : 'Previous run',
      'Run started': generation.createdAt,
      'Generation request ID': generation.request.requestId,
      'Answer pipeline revision': generation.request.pipelineRevision ?? 'Earlier build',
      'Ollama model': generation.request.preferences.model,
    }),
  };
  async function copyReport(session: GenerationSession) {
    const { request } = session;
    const report = {
      requestId: request.requestId, tabId: request.scope.tabId, documentId: session.pageId,
      pipeline: request.pipelineRevision, model: request.preferences.model,
      status: session.status, resume: request.resume && { id: request.resume.id, fingerprint: request.resume.fingerprint,
        source: request.resume.source, characters: request.resume.extractedCharacters },
      questions: request.questions.map(({ id, category, answerablePrompt, originalQuestion, fieldId, frameId, required }) => {
        const result = session.execution?.results.findLast((item) => item.fieldId === fieldId);
        const info = session.requestEvidence?.[id];
        const answer = session.answers.find((item) => item.questionId === id);
        return { id, fieldId, frameId, category, required, questionCharacters: originalQuestion.length, clipped: Boolean(answerablePrompt),
          queueWaitMs: session.queueWaitMs?.[id], generation: session.questionAttempts?.[id],
          fillAttempts: session.fillAttempts?.[id],
          context: info && { resumeIncluded: info.resumeIncluded, passages: info.resumePassages, resumeCharacters: info.resumeCharacters,
            jobDescription: info.jobDescriptionIncluded, jobCharacters: info.jobContextCharacters,
            windowTokens: info.contextTokens, promptTokens: info.promptTokens },
          validation: generationQuestionStatus(session, id), evidence: answer && 'evidence' in answer ? answer.evidence?.map((id) =>
            /^saved-/.test(id) ? 'saved-answer' : id) : undefined,
          missingComponents: answer && 'missingInformation' in answer ? answer.missingInformation.length : 0,
          issues: session.issues.filter(({ questionId }) => questionId === id).map(({ code, kind }) => ({ code, kind })),
          execution: result?.status, verification: result?.verification };
      }),
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopied('Redacted diagnostics copied.');
    } catch {
      setCopied('Could not copy diagnostics.');
    }
  }
  return <details className="text-xs" aria-label="Resume Context Diagnostics">
    <summary className="cursor-pointer font-medium">Resume Context Diagnostics</summary>
    <label className="mt-2 flex items-center gap-2">
      <input type="checkbox" checked={capture} disabled={busy} onChange={(event) => setCapture(event.currentTarget.checked)} />
      Capture detailed Ollama diagnostics
    </label>
    <p className="mt-1 text-slate-600">Keeps the résumé and job context sent to Ollama, along with its responses, for the next run in this browser session.</p>
    {generation && <button className="mt-1 underline" type="button" onClick={() => void copyReport(generation)}>Copy redacted AI diagnostics</button>}
    {copied && <p role="status">{copied}</p>}
    <dl className="mt-2 grid grid-cols-[1fr_minmax(4rem,1fr)] gap-x-2 gap-y-1">
      {Object.entries(rows).map(([label, value]) => <div key={label} className="contents"><dt>{label}</dt><dd className="wrap-anywhere">{value}</dd></div>)}
    </dl>
    {generation?.request.questions.map((question) => <QuestionDiagnostics key={question.id} question={question}
      generation={generation} reviewed={reviewedByField.get(question.fieldId)} restoredReview={restoredReview.has(question.fieldId)} />)}
    {prompt && <details className="mt-2" onToggle={(event) => setPreview(event.currentTarget.open)}>
      <summary className="cursor-pointer">Preview last Ollama prompt</summary>
      {preview && prompt.map(({ role, content }) => <div key={role} className="my-1">
        <p className="font-medium capitalize">{role}</p>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere">{content}</pre>
      </div>)}
    </details>}
  </details>;
}

function QuestionDiagnostics({ question: { id, originalQuestion, fieldId, helperText, instructions, category, answerablePrompt }, generation, reviewed, restoredReview }: {
  question: GenerationSession['request']['questions'][number];
  generation: GenerationSession;
  reviewed?: OperationResult;
  restoredReview: boolean;
}) {
  const [open, setOpen] = useState(false);
  const request = generation.requestEvidence?.[id];
  const attempt = generation.questionAttempts?.[id];
  const answer = generation.answers.find(({ questionId }) => questionId === id);
  const issues = generation.issues.filter(({ questionId }) => questionId === id);
  const issue = issues.find(({ code }) => code === 'execution-failed') ?? issues[0];
  const execution = reviewed ?? generation.execution?.results.find((field) => field.fieldId === fieldId);
  const attempts = generation.captureDiagnostics ? generation.draftAttempts?.[id] ?? [] : [];
  const restored = reviewed ? restoredReview : execution && generation.execution?.restorations.some(({ id, status }) => id === execution.id && status === 'RESTORED');
  const resolution = reviewed && !restored ?
    reviewed.verification !== 'verified' || !['FILLED', 'ALREADY_CORRECT'].includes(reviewed.status) ? 'FILL_ERROR' :
      answer?.status === 'partial_evidence' ? 'PARTIAL_EVIDENCE' : 'READY' : generationQuestionStatus(generation, id);
  const details = {
    'Question ID': id,
    'Field detected': 'Yes',
    'Question extracted': originalQuestion,
    'Question category': category,
    'AI eligibility': 'Eligible for this run',
    'Required answer components': requiredAnswerComponents(answerablePrompt ?? originalQuestion).join(' ') || originalQuestion,
    'Employer question cut off': yesNo(Boolean(answerablePrompt)),
    'Request sent to Ollama': yesNo(attempt?.sent === true),
    'Response received': yesNo(attempt?.received ?? request?.responseReceived ?? request?.promptTokens !== undefined),
    'Resume passages sent': request?.resumePassages ?? '—',
    'Resume context included': request ? yesNo(request.resumeIncluded) : '—',
    'Complete resume included': request ? yesNo(request.completeResume) : '—',
    'Resume characters sent': request?.resumeCharacters ?? '—',
    'Job description included': request ? yesNo(request.jobDescriptionIncluded) : '—',
    'Context truncation': request ? yesNo(request.contextLimited || Boolean(generation.request.resume?.extractionLimited)) : '—',
    'Ollama context window': request?.contextTokens ?? '—',
    'Ollama prompt tokens': request?.promptTokens ?? '—',
    'Ollama response status': request?.responseStatus ?? 'No response',
    'Parsing status': answer || issue?.code === 'invalid-answer' ? 'Parsed' :
      issue?.code === 'invalid-response' ? 'Invalid or incomplete response' : 'No parsed answer recorded',
    'Validation status': answer?.status === 'ready' ? 'Validated' : answer?.status === 'partial_evidence' ? 'Incomplete' :
      answer?.status === 'needs_information' ? 'Missing evidence' : issue?.code === 'invalid-answer' ? 'Rejected' : 'Pending or skipped',
    'Repair attempts': Math.max(0, (generation.dispatchCounts?.[id] ?? attempt?.attempts ?? 0) - 1),
    'Ollama queue wait': generation.queueWaitMs?.[id] === undefined ? '—' : `${generation.queueWaitMs[id]} ms`,
    'Answer resolution': resolution ? statusLabels[resolution] : issue?.code === 'stale-scope' ? 'Skipped' :
      generation.status === 'cancelled' ? 'Cancelled' : 'Pending',
    'Recovery': attempt?.recovery === 'validated' ? 'Validated answer' : attempt?.recovery === 'partial' ? 'Supported partial draft' :
      attempt?.recovery === 'unsuccessful' ? 'No validated answer recovered' : 'No retry recorded',
    ...(issue && { 'Failure category': issue.kind === 'timeout' ? 'Ollama timeout' : issue.kind === 'unsupported-claim' ? 'Unsupported claim' :
      issue.code === 'invalid-response' ? 'Invalid model response' : issue.code === 'execution-failed' ? 'Textarea execution' :
        issue.code === 'invalid-answer' ? 'Answer validation' : issue.code === 'stale-scope' ? 'Application changed' : 'Ollama generation' }),
    ...(issue && { 'Generation note': issue.message }),
    ...(answer && answer.status !== 'ready' && { 'Missing information': answer.missingInformation.join(' ') }),
    'Autofill attempted': yesNo(Boolean(execution || issue?.code === 'execution-failed')),
    'DOM value verified': yesNo(execution?.verification === 'verified' && !restored),
    'Field execution result': restored ? 'Undone' : execution ? [execution.status, execution.verification].filter(Boolean).join(' · ') :
      answer?.status === 'partial_evidence' ? 'Draft for review' : 'No write',
    ...(execution && !restored && execution.status !== 'FILLED' && { 'Field execution detail': statusText[execution.status] }),
  };
  return <details className="mt-2" data-answer-status={resolution} onToggle={(event) => setOpen(event.currentTarget.open)}><summary className="cursor-pointer">{originalQuestion}</summary>
    <dl className="mt-1 grid grid-cols-[1fr_minmax(4rem,1fr)] gap-x-2 gap-y-1">
      {Object.entries(details).map(([label, value]) => <div key={label} className="contents">
        <dt>{label}</dt><dd className="wrap-anywhere">{value}</dd>
      </div>)}
    </dl>
    {open && <>
      {helperText && <DiagnosticText label="Question help text" value={helperText} />}
      {instructions && <DiagnosticText label="Question instructions" value={instructions} />}
      {attempts.map((attempt, index) => <details className="mt-2" key={index}>
        <summary className="cursor-pointer">{index === 0 ? 'First Ollama response' : 'Corrected Ollama response'}</summary>
        {attempt.requestId && <p className="my-1 wrap-anywhere"><strong>Ollama request ID</strong> {attempt.requestId}</p>}
        {attempt.contextTokens && <p>Prompt tokens {attempt.promptTokens ?? '—'} of {attempt.contextTokens}</p>}
        <DiagnosticText label="Résumé context sent to Ollama" value={attempt.resumeContext?.map(({ id, text }) => `[${id}] ${text}`).join('\n\n')} />
        <DiagnosticText label="Job context sent to Ollama" value={attempt.jobContext && JSON.stringify(attempt.jobContext, null, 2)} />
        <p className="font-medium">Raw Ollama response</p>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere">{attempt.rawResponse ?? 'No response'}</pre>
        <DiagnosticText label={index === 0 ? 'Parsed answer' : 'Parsed corrected answer'} value={attempt.parsedAnswer} />
        <p><strong>Validation</strong> {attempt.issue?.message ?? attempt.validation ?? 'Pending'}</p>
        {attempt.issue?.claims?.map(({ claim, reason }, index) => <p key={index} className="mt-1 wrap-anywhere">{claim} {reason}</p>)}
        {index > 0 && attempt.validatedAnswer?.answer && <DiagnosticText label="Validated corrected answer" value={attempt.validatedAnswer.answer} />}
      </details>)}
      {answer?.answer && <p className="mt-2 whitespace-pre-wrap wrap-anywhere"><strong>Final answer</strong>{'\n'}{answer.answer}</p>}
      {answer && answer.status !== 'ready' && <p className="mt-1"><strong>Missing information</strong> {answer.missingInformation.join(' ')}</p>}
    </>}
  </details>;
}

function DiagnosticText({ label, value }: { label: string; value?: string }) {
  return <div className="my-1"><p className="font-medium">{label}</p>
    <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere">{value || 'None'}</pre>
  </div>;
}
