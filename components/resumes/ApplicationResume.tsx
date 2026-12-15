import { useEffect, useState } from 'react';
import { prepareDocument } from '../../core/documents/DocumentService';
import { profileResumeReview, resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { readApplicationResumes, updateTabResumes, watchApplicationResumes, type ApplicationResumes } from '../../lib/storage/application-resumes';
import { saveDocumentPreferences } from '../../lib/storage/documents';
import { saveGenerationPreferences } from '../../lib/storage/ai';
import type { ApplicationResumeScope, ApplicationResume as Resume } from '../../models/application-resume';
import type { ApplicantProfile } from '../../models/profile';
import { inputClass } from '../profiles/controls';
import type { DocumentsState } from './use-documents';
import { resumeCaptureTimeout } from '../../lib/messaging/application-resume';
import { jobTextLimit } from '../../models/ats';

export function useApplicationResumes(scope: ApplicationResumeScope | undefined) {
  const [stored, setStored] = useState<{ scope: ApplicationResumeScope; resumes: ApplicationResumes }>();
  useEffect(() => {
    if (!scope) return;
    let revision = 0;
    const refresh = () => {
      const attempt = ++revision;
      void readApplicationResumes(scope).then((resumes) => {
        if (attempt === revision) setStored({ scope, resumes });
      }).catch(() => {});
    };
    const unsubscribe = watchApplicationResumes(scope.tabId, refresh);
    refresh();
    return () => { revision++; unsubscribe(); };
  }, [scope]);
  return stored?.scope === scope ? stored?.resumes : undefined;
}

export function ApplicationResume({ profile, scope, documents, resumes, includeResume, disabled, rescan, jobDescription, includeJob }: {
  profile: ApplicantProfile; scope: ApplicationResumeScope; documents: DocumentsState; resumes: ApplicationResumes;
  includeResume?: boolean; disabled: boolean; rescan: () => void;
  jobDescription: string | null;
  includeJob: boolean;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState<string>();
  const { attachment, fallback } = resumes;
  const resolved = resolveApplicationResume(resumes, documents.snapshot, profile.id, documents.preferences, includeResume === true);
  const observed = attachment?.status === 'removed' ? undefined : attachment;
  const staleExtraction = observed?.status === 'extracting' && Date.now() - observed.capturedAt >= resumeCaptureTimeout;
  const status = !observed ? resolved.available || resolved.active ? '' : 'No accessible resume.' :
    observed.status === 'unavailable' ? 'Resume detected, but file content is unavailable.' :
    staleExtraction || observed.status === 'failed' ? 'Resume parsing failed.' :
    observed.status === 'extracting' ? 'Extracting resume text…' :
    observed.status === 'ready' ? 'Text extracted.' : 'Resume detected.';
  const aiStatus = includeResume === undefined ? 'Checking AI settings…' :
    !resolved.enabled ? 'Resume context is off.' :
    resolved.choice?.source === 'ATTACHED' ? 'AI context ready · Using attached resume' :
    resolved.choice?.source === 'SELECTED' ? 'AI context ready · Using selected resume' :
    resolved.choice?.source === 'ACTIVE' ? 'AI context ready · Using active resume' :
    resolved.choice?.source === 'MASTER' ? 'AI context ready · Using master resume' :
    resolved.blocked ? 'Experience answers require readable resume text. Select a resume below.' : 'No resume selected for AI.';
  const selectedFilename = fallback?.source === 'SELECTED' ? fallback.filename : undefined;
  const available = resolved.available?.source === 'ATTACHED' ? undefined : resolved.available;
  const options = documents.snapshot.documents.filter(({ profileId, category }) => profileId === profile.id && category === 'RESUME');
  const review = resolved.context?.tailored ? profileResumeReview(resolved.resume, profile) : undefined;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not update application resume.'); }
    finally { setBusy(false); }
  }
  function setFallback(value: Resume | undefined) {
    return updateTabResumes(scope.tabId, (next) => ({ next: { ...next, fallback: value }, result: true }));
  }
  async function select(file: File) {
    const pending: Resume = { scope, source: 'SELECTED', revision: crypto.randomUUID(), status: 'extracting',
      capturedAt: Date.now(), filename: file.name, size: file.size, mime: file.type, useForAI: true };
    await setFallback(pending);
    if (includeResume !== true) await saveGenerationPreferences({ includeResume: true });
    let next: Resume;
    try {
      const { metadata } = await prepareDocument(file, profile.id, 'RESUME', documents.preferences.maxMiB, () => {});
      next = { ...pending, status: metadata.extraction.status === 'ready' ? 'ready' : 'failed',
        document: metadata, message: metadata.extraction.warnings[0] };
    } catch (problem) {
      next = { ...pending, status: 'failed', message: problem instanceof Error ? problem.message : 'Local resume parsing failed.' };
    }
    await updateTabResumes(scope.tabId, (state) => state.fallback?.revision === pending.revision ?
      { next: { ...state, fallback: next }, result: true } : undefined);
  }
  return <fieldset className="my-2 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs" disabled={disabled || busy || !documents.loaded}>
    <legend className="px-1 text-sm font-medium">AI context</legend>
    {observed?.filename && <p className="font-medium wrap-anywhere">{observed.filename} · Detected from application</p>}
    {status && <p role="status">{observed?.replaced ? 'Resume replaced. ' : ''}{status} {observed?.message}</p>}
    {(available || selectedFilename) && <p className="font-medium wrap-anywhere">{available?.document?.filename ?? selectedFilename} · {
      selectedFilename ? 'Selected for this application' : available?.source === 'MASTER' ? 'Master fallback' : 'Active resume'} · {
      available ? 'Text extracted' : fallback?.status === 'extracting' ? 'Extracting text' : 'Text unavailable'}</p>}
    <p role="status">{aiStatus}</p>
    <p role="status">Job description {jobDescription ? 'available' : resumes.jobDescription ? 'added manually' : 'unavailable'}. {
      (jobDescription || resumes.jobDescription) && (includeJob ? 'Enabled for AI.' : 'Job description sharing is off.')}</p>
    {!jobDescription && <details>
      <summary className="cursor-pointer font-medium">Add job description</summary>
      <form onSubmit={(event) => {
        event.preventDefault();
        const value = (manual ?? resumes.jobDescription?.text ?? '').trim();
        void run(() => updateTabResumes(scope.tabId, (state) => ({ next: { ...state,
          jobDescription: value ? { scope, text: value, revision: crypto.randomUUID() } : undefined }, result: true })));
      }}>
        <label className="block">Job description
          <textarea className={inputClass} maxLength={jobTextLimit} rows={4}
            value={manual ?? resumes.jobDescription?.text ?? ''} onChange={(event) => setManual(event.currentTarget.value)} />
        </label>
        <button type="submit" className="mt-1 underline">Save job description</button>
      </form>
    </details>}
    {review && <p role="status">{review} Review the difference before using generated answers.</p>}
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={resolved.enabled} onChange={(event) => {
        const resumeContext = event.currentTarget.checked;
        void run(async () => {
          if (fallback?.source === 'SELECTED') await setFallback({ ...fallback, useForAI: resumeContext, revision: crypto.randomUUID() });
          else await saveDocumentPreferences({ resumeContext });
          if (resumeContext && includeResume !== true) await saveGenerationPreferences({ includeResume: true });
          if (resumeContext) rescan();
        });
      }} /> Use resume text for AI
    </label>
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={documents.preferences.attachedResumeContext} onChange={(event) => {
        const attachedResumeContext = event.currentTarget.checked;
        void run(async () => { await saveDocumentPreferences({ attachedResumeContext }); if (attachedResumeContext) rescan(); });
      }} /> Automatically use resumes uploaded on application websites
    </label>
    <details>
      <summary className="cursor-pointer font-medium">Select resume for AI</summary>
      <p className="mt-2">Choosing a file lets local Ollama use its extracted text for this application.
        {includeResume === false && ' This also turns on resume sharing in Local AI settings.'}</p>
      <label className="mt-2 block">Select this job’s resume
        <input aria-label="Select this job’s resume" type="file" className={inputClass} accept=".pdf,.docx,.txt" onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void run(() => select(file));
        }} />
      </label>
      {options.length > 0 && <label className="mt-2 block">Master resume fallback
        <select className={inputClass} value={fallback?.source === 'MASTER' ? fallback.documentId : ''} onChange={(event) => {
          const documentId = event.currentTarget.value;
          void run(() => setFallback(documentId ? { scope, source: 'MASTER', revision: crypto.randomUUID(), status: 'ready',
            capturedAt: Date.now(), documentId } : undefined));
        }}>
          <option value="">None selected</option>
          {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>}
      {fallback?.source === 'SELECTED' && <button className="mt-2 underline" type="button" onClick={() => void run(() => setFallback(undefined))}>
        Remove selected resume
      </button>}
      {fallback?.status === 'extracting' && <p role="status">Extracting selected resume text…</p>}
      {fallback?.message && <p role="status">{fallback.message}</p>}
    </details>
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
