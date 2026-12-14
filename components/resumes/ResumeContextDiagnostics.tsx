import type { GenerationSession } from '../../core/ai/GenerationSession';
import type { ApplicantDocument } from '../../models/document';
import type { ApplicationResume } from '../../models/application-resume';

const sourceLabels = {
  ATTACHED: 'Application resume (attached)',
  SELECTED: 'Application resume (selected)',
  ACTIVE: 'Master resume (active library resume)',
  MASTER: 'Master resume',
};

export function ResumeContextDiagnostics({ document, source, selection, enabled, generation }: {
  document?: ApplicantDocument;
  source?: keyof typeof sourceLabels;
  selection?: ApplicationResume;
  enabled: boolean;
  generation?: GenerationSession;
}) {
  const extraction = document?.extraction;
  const text = extraction?.correctedText ?? extraction?.originalText;
  const requests = Object.values(generation?.requestEvidence ?? {});
  const analysis = generation?.resumeAnalysis;
  const resumeSource = source ?? selection?.source;
  const yesNo = (value: boolean) => value ? 'Yes' : 'No';
  const rows = {
    'Selected filename': document?.filename ?? selection?.filename ?? '—',
    'Resume ID': document?.id ?? selection?.documentId ?? '—',
    'Resume source': resumeSource ? sourceLabels[resumeSource] : '—',
    'Resume revision': selection?.revision ?? document?.updatedAt ?? '—',
    'Resume context permission': enabled ? 'Enabled' : 'Disabled',
    'Resume parsing status': selection?.status ?? extraction?.status ?? '—',
    'Extracted text length': text?.length ?? 0,
    'Extracted pages': extraction?.pageCount ?? '—',
    'Employment records': analysis?.employment ?? '—',
    'Extracted projects': analysis?.projects ?? '—',
    'Extracted achievements': analysis?.achievements ?? '—',
    'Extracted measurable results': analysis?.measurements ?? '—',
    'Resume context included in Ollama request': yesNo(requests.some(({ resumeIncluded }) => resumeIncluded)),
    'Job description included': yesNo(requests.some(({ jobDescriptionIncluded }) => jobDescriptionIncluded)),
    'Context truncation detected': yesNo(requests.some(({ contextLimited }) => contextLimited) ||
      Boolean(extraction?.warnings.some((warning) => /size limit|first \d+ pages/i.test(warning)))),
  };
  return <details className="text-xs" aria-label="Resume Context Diagnostics">
    <summary className="cursor-pointer font-medium">Resume Context Diagnostics</summary>
    <dl className="mt-2 grid grid-cols-[1fr_minmax(4rem,1fr)] gap-x-2 gap-y-1">
      {Object.entries(rows).map(([label, value]) => <div key={label} className="contents"><dt>{label}</dt><dd className="wrap-anywhere">{value}</dd></div>)}
    </dl>
    {analysis && <p className="mt-1">{analysis.chunks} analysis chunks{analysis.cached ? ' · Cached' : ''}
      {analysis.incomplete ? ' · Analysis incomplete, searched extracted passages' : ''}</p>}
    {text && <details className="mt-2"><summary className="cursor-pointer">Preview extracted resume text</summary>
      <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere">{text}</pre>
    </details>}
    {generation?.lastPrompt && <details className="mt-2">
      <summary className="cursor-pointer">Preview last Ollama prompt</summary>
      {generation.lastPrompt.map(({ role, content }) => <div key={role} className="my-1">
        <p className="font-medium capitalize">{role}</p>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere">{content}</pre>
      </div>)}
    </details>}
    {generation?.request.questions.map(({ id, originalQuestion }) => {
      const evidence = generation.requestEvidence?.[id];
      if (!evidence) return null;
      const answer = generation.answers.find(({ questionId }) => questionId === id);
      return <details className="mt-2" key={id}><summary className="cursor-pointer">{originalQuestion}</summary>
        <p>{evidence.secondPass ? 'Second pass' : 'First pass'} · {evidence.contextTokens} context tokens · {evidence.outputTokens} output tokens
          {evidence.promptTokens !== undefined ? ` · ${evidence.promptTokens} prompt tokens` : ''}</p>
        {answer && answer.status !== 'ready' && <p>{answer.missingInformation.join(' ')}</p>}
        {!evidence.passages.length && <p>No applicant evidence sent for this question.</p>}
        {evidence.passages.map(({ id: passageId, text: passage }) =>
          <pre className="my-1 border-l pl-2 whitespace-pre-wrap wrap-anywhere" key={passageId}>{passageId} {passage}</pre>)}
      </details>;
    })}
  </details>;
}
