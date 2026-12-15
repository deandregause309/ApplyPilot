import { useEffect, useRef, useState } from 'react';
import { profileResumeReview, resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { readApplicationResumes, updateTabResumes, watchApplicationResumes, type ApplicationResumes } from '../../lib/storage/application-resumes';
import { saveGenerationPreferences } from '../../lib/storage/ai';
import type { ApplicationResumeScope, ApplicationResume as Resume } from '../../models/application-resume';
import type { ApplicantProfile } from '../../models/profile';
import { inputClass } from '../profiles/controls';
import type { DocumentsState } from './use-documents';
import { resumeCaptureTimeout } from '../../lib/messaging/application-resume';
import { jobTextLimit } from '../../models/ats';
import { selectApplicationResume, uploadTailoredResume } from '../../lib/applications/tailored-resume';
import { updateResumeAssociation } from '../../lib/storage/resume-associations';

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
    const unsubscribe = watchApplicationResumes(scope, refresh);
    refresh();
    return () => { revision++; unsubscribe(); };
  }, [scope]);
  return stored?.scope === scope ? stored?.resumes : undefined;
}

export function ApplicationResume({ profile, scope, documents, resumes: loadedResumes, includeResume, disabled, rescan, jobDescription, includeJob }: {
  profile: ApplicantProfile; scope: ApplicationResumeScope; documents: DocumentsState; resumes?: ApplicationResumes;
  includeResume?: boolean; disabled: boolean; rescan: () => void;
  jobDescription: string | null;
  includeJob: boolean;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [uploadPhase, setUploadPhase] = useState('');
  const [manual, setManual] = useState<string>();
  const resumes = loadedResumes ?? {};
  const { attachment, fallback, associations } = resumes;
  const tailored = associations?.tailored;
  const interruptedUpload = tailored?.status === 'extracting' && Date.now() - tailored.uploadedAt >= resumeCaptureTimeout;
  const resolved = resolveApplicationResume(resumes, documents.snapshot, profile.id, documents.preferences, includeResume === true);
  const observed = attachment?.status === 'removed' ? undefined : attachment;
  const staleExtraction = observed?.status === 'extracting' && Date.now() - observed.capturedAt >= resumeCaptureTimeout;
  const status = !observed ? resolved.available ? '' : 'No accessible application resume.' :
    observed.status === 'unavailable' ? 'Resume detected, but file content is unavailable.' :
    staleExtraction || observed.status === 'failed' ? 'Resume parsing failed.' :
    observed.status === 'extracting' ? 'Extracting resume text…' :
    observed.status === 'ready' ? 'Text extracted.' : 'Resume detected.';
  const aiStatus = includeResume === undefined ? 'Checking AI settings…' :
    !resolved.enabled ? 'Resume context is off.' :
    resolved.choice?.source === 'ATTACHED' ? 'AI context ready · Using attached resume' :
    resolved.choice?.source === 'SELECTED' || resolved.choice?.source === 'LIBRARY' ? 'AI context ready · Using selected resume' :
    resolved.choice?.source === 'MASTER' ? 'AI context ready · Using master resume' :
    resolved.blocked ? 'Experience answers require readable resume text. Select a resume below.' : 'No resume selected for AI.';
  const selectedFilename = fallback?.source === 'SELECTED' && resolved.available?.source !== 'ATTACHED' ? fallback.filename : undefined;
  const available = resolved.available?.source === 'ATTACHED' ? undefined : resolved.available;
  const options = documents.snapshot.documents.filter(({ profileId, category }) => profileId === profile.id && category === 'RESUME');
  const review = resolved.context?.tailored ? profileResumeReview(resolved.resume, profile) : undefined;
  const activeMaster = resolved.active;
  const masterId = associations?.master?.documentId;
  const libraryId = associations?.library?.documentId;
  const canUpload = Boolean(scope.identity && loadedResumes && documents.loaded && !documents.error && !busy);

  async function run(action: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : 'Could not update application resume.'); }
    finally { running.current = false; setBusy(false); setUploadPhase(''); }
  }
  function upload(files: FileList | null) {
    if (!canUpload || !files?.length) return;
    if (files.length !== 1) { setError('Choose one tailored resume.'); return; }
    const file = files[0]!;
    void run(async () => {
      setUploadPhase('Validating resume…');
      const ready = await uploadTailoredResume(scope, file, documents.preferences.maxMiB, () => setUploadPhase('Extracting resume text…'));
      if (ready && includeResume === false) await saveGenerationPreferences({ includeResume: true });
    });
  }
  function setFallback(value: Resume | undefined) {
    return updateTabResumes(scope.tabId, (next) => ({ next: { ...next, fallback: value }, result: true }));
  }
  return <fieldset className="my-2 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs">
    <legend className="px-1 text-sm font-medium">Tailored Resume</legend>
    {!loadedResumes ? <p role="status">Loading application resume…</p> : scope.identity ?
      <label className="block cursor-pointer rounded-lg border border-dashed border-slate-400 p-2.5 text-center focus-within:ring-2 focus-within:ring-sky-600"
      onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = canUpload ? 'copy' : 'none'; }}
      onDrop={(event) => { event.preventDefault(); upload(event.dataTransfer.files); }}>
      <span className="block font-semibold">{tailored ? 'Replace tailored resume' : 'Upload Tailored Resume'}</span>
      <span className="block text-slate-600">Browse or drop a PDF, DOCX, or TXT file up to {documents.preferences.maxMiB} MB.</span>
      {includeResume === false && <span className="block text-slate-600">Uploading enables resume context in Local AI settings.</span>}
      <input aria-label={tailored ? 'Replace tailored resume' : 'Upload Tailored Resume'} className="sr-only" type="file"
        accept=".pdf,.docx,.txt" disabled={!canUpload} onChange={(event) => { upload(event.currentTarget.files); event.currentTarget.value = ''; }} />
    </label> : <p>Scan the application to upload a tailored resume.</p>}
    {tailored && <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="min-w-0 wrap-anywhere" role="status"><span className="font-medium">{tailored.filename}</span> · {
        uploadPhase || (interruptedUpload ? 'Extraction interrupted. Replace the resume to retry.' :
          tailored.status === 'extracting' ? 'Extracting resume text…' : tailored.status === 'failed' ? 'Extraction failed' :
          resolved.available?.source !== 'TAILORED' ? 'Resume unavailable' : resolved.choice ? 'Ready for AI' : 'Text extracted · AI context is off')}</p>
      <button type="button" className="underline" disabled={!canUpload}
        onClick={() => void run(() => updateResumeAssociation(scope, 'tailored', () => null))}>Remove tailored resume</button>
    </div>}
    {uploadPhase && !tailored && <p role="status">{uploadPhase}</p>}
    {tailored?.message && <p role="alert">{tailored.message}</p>}
    {!tailored && <>
      {observed?.filename && <p className="font-medium wrap-anywhere">{observed.filename} · Detected from application</p>}
      {status && <p role="status">{observed?.replaced ? 'Resume replaced. ' : ''}{status} {observed?.message}</p>}
      {(available || selectedFilename) && <p className="font-medium wrap-anywhere">{available?.document?.filename ?? selectedFilename} · {
        available?.source === 'MASTER' ? 'Master fallback' : 'Selected for this application'} · {
        available ? 'Text extracted' : fallback?.status === 'extracting' ? 'Extracting text' : 'Text unavailable'}</p>}
      {(observed || available || selectedFilename) && <p role="status">{aiStatus}</p>}
    </>}
    <details aria-label="Advanced resume options">
      <summary className="cursor-pointer font-medium">Advanced resume options</summary>
      <fieldset className="mt-2 space-y-2" disabled={disabled || busy || !documents.loaded || !loadedResumes}>
        {review && <p role="status">{review} Review the difference before using generated answers.</p>}
        {scope.identity && (options.length > 0 || libraryId) && <label className="block">Resume from library for this application
          <select className={inputClass} value={libraryId ?? ''} onChange={(event) => {
            const document = options.find(({ id }) => id === event.currentTarget.value);
            void run(async () => {
              await selectApplicationResume(scope, 'library', document);
              if (document && includeResume === false) await saveGenerationPreferences({ includeResume: true });
            });
          }}>
            <option value="">None selected</option>
            {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            {libraryId && !options.some(({ id }) => id === libraryId) && <option value={libraryId}>
              {associations?.library?.filename} (unavailable)
            </option>}
          </select>
        </label>}
        {scope.identity && (activeMaster || masterId) && <label className="block">Master resume for this application
          <select className={inputClass} value={masterId ?? ''} onChange={(event) => {
            const document = event.currentTarget.value === activeMaster?.id ? activeMaster : undefined;
            void run(async () => {
              await selectApplicationResume(scope, 'master', document);
              if (document && includeResume === false) await saveGenerationPreferences({ includeResume: true });
            });
          }}>
            <option value="">None selected</option>
            {activeMaster && <option value={activeMaster.id}>{activeMaster.name}</option>}
            {masterId && masterId !== activeMaster?.id && <option value={masterId}>{associations?.master?.filename}</option>}
          </select>
        </label>}
        {fallback && <button className="underline" type="button" onClick={() => void run(() => setFallback(undefined))}>
          Remove previous session resume selection
        </button>}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={includeResume === true} onChange={(event) => {
            const resumeContext = event.currentTarget.checked;
            void run(async () => {
              if (fallback?.source === 'SELECTED') await setFallback({ ...fallback, useForAI: resumeContext, revision: crypto.randomUUID() });
              await saveGenerationPreferences({ includeResume: resumeContext });
              if (resumeContext) rescan();
            });
          }} /> Use resume text for AI
        </label>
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
      </fieldset>
    </details>
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}
