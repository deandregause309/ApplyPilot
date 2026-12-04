import { useEffect, useRef, useState, type ReactNode } from 'react';
import { emptyEducation, emptyEmployment, emptyProfile, type ApplicantProfile, type ProfileData } from '../../models/profile';
import { validateProfile } from '../../lib/profiles/validation';
import { primaryButton, secondaryButton, TextField, type Confirm } from './controls';
import { EligibilityFields, PersonalFields, PreferenceFields, ProfessionalFields, SkillFields } from './profile-fields';
import { EducationFields, EmploymentFields, RecordList, SavedAnswerFields } from './record-editors';

function EditorSection({ title, children, initialOpen }: { title: string; children: ReactNode; initialOpen?: boolean }) {
  return <details open={initialOpen} className="rounded-xl border border-slate-200 bg-white">
    <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-semibold text-slate-900">{title}</summary>
    <div className="border-t border-slate-100 p-4">{children}</div>
  </details>;
}

export function ProfileEditor({ profile, busy, confirm, onDirtyChange, onSave, onCancel, error }: {
  profile?: ApplicantProfile; busy: boolean; confirm: Confirm; error: string;
  onDirtyChange: (dirty: boolean) => void; onCancel: () => void; onSave: (data: ProfileData) => void;
}) {
  const [initial] = useState<ProfileData>(() => profile ?? emptyProfile());
  const [draft, setDraft] = useState<ProfileData>(initial);
  const [issues, setIssues] = useState<string[]>([]);
  const alert = useRef<HTMLDivElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  useEffect(() => {
    onDirtyChange(dirty);
    if (!dirty) return;
    const onUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      onDirtyChange(false);
    };
  }, [dirty, onDirtyChange]);

  useEffect(() => { if (error || issues.length) alert.current?.focus(); }, [error, issues]);

  function update<Key extends keyof ProfileData>(key: Key, value: ProfileData[Key]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  async function cancel() {
    if (!dirty || await confirm({ title: 'Discard unsaved changes?', detail: 'Changes to this profile will be lost.', action: 'Discard changes' })) {
      onCancel();
    }
  }

  return <form className="mt-5" noValidate onSubmit={(event) => {
    event.preventDefault();
    if (busy) return;
    const problems = validateProfile(draft);
    setIssues(problems);
    if (!problems.length) onSave(draft);
  }}>
    <h2 className="text-lg font-semibold text-slate-950">{profile ? 'Edit profile' : 'New profile'}</h2>
    <p className="mt-1 text-sm text-slate-600">Use only information you want to reuse in job applications. Leave passwords, government ID numbers, and documents out of profiles and saved answers.</p>
    {(error || issues.length > 0) && <div ref={alert} role="alert" tabIndex={-1} className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
      {error && <p>{error}</p>}
      {issues.length > 0 && <ul className="list-disc pl-4">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
    </div>}
    <fieldset disabled={busy} className="mt-4 min-w-0 space-y-3">
      <TextField label="Profile name" required value={draft.name} onChange={(value) => update('name', value)} />
      <EditorSection title="Personal" initialOpen><PersonalFields value={draft.personal} onChange={(value) => update('personal', value)} /></EditorSection>
      <EditorSection title="Professional"><ProfessionalFields value={draft.professional} onChange={(value) => update('professional', value)} /></EditorSection>
      <EditorSection title="Work Experience">
        <RecordList records={draft.workExperience} onChange={(value) => update('workExperience', value)} add={emptyEmployment}
          label="Employment record" confirm={confirm} reorder renderFields={(value, onChange) => <EmploymentFields value={value} onChange={onChange} />} />
      </EditorSection>
      <EditorSection title="Education">
        <RecordList records={draft.education} onChange={(value) => update('education', value)} add={emptyEducation}
          label="Education record" confirm={confirm} renderFields={(value, onChange) => <EducationFields value={value} onChange={onChange} />} />
      </EditorSection>
      <EditorSection title="Skills"><SkillFields value={draft.skills} onChange={(value) => update('skills', value)} /></EditorSection>
      <EditorSection title="Job Preferences"><PreferenceFields value={draft.jobPreferences} onChange={(value) => update('jobPreferences', value)} /></EditorSection>
      <EditorSection title="Employment Eligibility"><EligibilityFields value={draft.eligibility} onChange={(value) => update('eligibility', value)} /></EditorSection>
      <EditorSection title="Saved Answers"><SavedAnswerFields records={draft.savedAnswers} onChange={(value) => update('savedAnswers', value)} confirm={confirm} /></EditorSection>
    </fieldset>
    <div className="sticky bottom-0 mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-slate-50 py-3">
      <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save profile'}</button>
      <button type="button" disabled={busy} className={secondaryButton} onClick={() => void cancel()}>Cancel</button>
      {dirty && <span role="status" className="text-xs text-slate-600">Unsaved changes</span>}
    </div>
  </form>;
}
