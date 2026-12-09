import { useState } from 'react';
import { categorizeAnswer, contextualScope, profileAnswerContext, protectedQuestion, reviewSavedAnswer, savedContextWarning,
  savedScopeWarning } from '../../core/classification/SavedAnswerContext';
import { findSavedDuplicates } from '../../core/classification/SavedAnswerMatcher';
import { validateFreeText } from '../../core/classification/FreeText';
import { profileRepository } from '../../lib/storage/profiles';
import { ProfileValidationError } from '../../lib/profiles/validation';
import { emptySavedAnswer, type ApplicantProfile, type SavedAnswer } from '../../models/profile';
import { answerCategories, answerLabel, answerScopes, answerSources, type AnswerScope,
  type SavedAnswerPreferences } from '../../models/saved-answer';
import { AnswerScopeSelect, DuplicateAnswers } from '../classification/SavedAnswerActions';
import { inputClass, secondaryButton, TagField, TextField, type Confirm } from './controls';
import { profileError, type ProfilesState } from './use-profiles';

function scopeOf(answer: SavedAnswer): AnswerScope {
  return answer.library?.scope ?? (answer.jobScope ? 'ROLE_SPECIFIC' : answer.companyScope ? 'COMPANY_SPECIFIC' : 'PROFILE_SPECIFIC');
}

function formatDate(value?: string) {
  return value ? new Date(value).toLocaleDateString() : 'Never';
}

export function SavedAnswersPanel({ profile, state, resumeContext, preferences, confirm, onDirtyChange }: {
  profile: ApplicantProfile;
  state: ProfilesState;
  resumeContext?: string;
  preferences: SavedAnswerPreferences;
  confirm: Confirm;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [source, setSource] = useState('');
  const [scopeFilter, setScopeFilter] = useState('');
  const [approval, setApproval] = useState('');
  const [sort, setSort] = useState('last-used');
  const [archived, setArchived] = useState(false);
  const [editing, setEditing] = useState<{ answer: SavedAnswer; scope: AnswerScope; update: boolean; revision: string }>();
  const [duplicates, setDuplicates] = useState<SavedAnswer[]>([]);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [importFile, setImportFile] = useState<File>();
  const store = profileRepository;
  const answers = profile.savedAnswers;
  const search = query.trim().toLowerCase();
  const context = profileAnswerContext(profile);
  const now = Date.now();
  const warning = (answer: SavedAnswer) => protectedQuestion(answer.question) || protectedQuestion(answer.answer) ?
    'Protected answer. Reuse is unavailable.' : savedScopeWarning(answer) ??
    savedContextWarning(answer, profile, resumeContext, preferences.freshnessDays, now, context);
  const status = (answer: SavedAnswer) => answer.library?.approved && !warning(answer) ? 'Approved' : 'Needs review';
  const eligible = answers.filter((answer) => answer.library?.approved && answer.library.enabled && !answer.library.archived && !warning(answer));
  const visible = answers.filter((answer) => Boolean(answer.library?.archived) === archived &&
    (!search || [answer.question, answer.answer, ...answer.keywords].some((value) => value.toLowerCase().includes(search))) &&
    (!category || category === categorizeAnswer(answer.question)) && (!source || source === (answer.library?.source ?? 'LEGACY')) &&
    (!scopeFilter || scopeFilter === scopeOf(answer)) && (!approval || approval === status(answer)))
    .sort((left, right) => sort === 'most-used' ? (right.library?.usageCount ?? 0) - (left.library?.usageCount ?? 0) :
      sort === 'created' ? right.createdAt.localeCompare(left.createdAt) : (right.lastUsedAt ?? '').localeCompare(left.lastUsedAt ?? ''));

  async function run(operation: () => ReturnType<typeof store.read>, message: string) {
    setError('');
    setFeedback('');
    try {
      if (!await state.save(operation)) return false;
      setFeedback(message);
      return true;
    } catch (error) {
      setError(profileError(error, 'Could not save answer changes. Try again.'));
      return false;
    }
  }

  function start(answer: SavedAnswer | undefined, asNew = false) {
    const record = answer ?? emptySavedAnswer();
    setEditing({
      answer: asNew ? { ...record, id: crypto.randomUUID(), lastUsedAt: '', library: record.library ?
        { ...record.library, usageCount: 0, usageEvents: [], archived: false } : undefined } : record,
      scope: answer ? scopeOf(record) : preferences.defaultScope === 'APPLICATION_SPECIFIC' ? 'PROFILE_SPECIFIC' : preferences.defaultScope,
      update: Boolean(answer && !asNew), revision: profile.updatedAt,
    });
    setDuplicates([]);
    setError('');
    onDirtyChange(true);
  }

  function closeEditor() {
    setEditing(undefined);
    setDuplicates([]);
    onDirtyChange(false);
  }

  async function save(mode: 'create' | 'update' | 'alternative', previous?: SavedAnswer) {
    if (!editing || !resumeContext) return;
    const { answer, scope, revision } = editing;
    const validation = validateFreeText(answer.answer, {});
    if (!answer.question.trim() || validation) {
      setError(validation ?? 'Enter a question.');
      return;
    }
    const record = reviewSavedAnswer({
      ...answer, ...(previous ? { id: previous.id } : {}),
      companyScope: ['COMPANY_SPECIFIC', 'ROLE_SPECIFIC', 'APPLICATION_SPECIFIC'].includes(scope) ? answer.companyScope : '',
      jobScope: ['ROLE_SPECIFIC', 'APPLICATION_SPECIFIC'].includes(scope) ? answer.jobScope : '',
    }, profile, resumeContext, answer.library?.source ?? 'MANUAL', scope, false, '', undefined,
    scope === 'APPLICATION_SPECIFIC' ? answer.library?.applicationId : '');
    const warning = savedScopeWarning(record);
    if (warning) { setError(warning); return; }
    if (mode === 'create') {
      const similar = findSavedDuplicates(answers, answer.question);
      if (similar.length) { setDuplicates(similar); return; }
    }
    if (await run(() => store.saveAnswers(profile.id, revision, [record], mode), 'Answer saved. Review it before enabling future reuse.')) closeEditor();
  }

  async function approve(answer: SavedAnswer) {
    if (!resumeContext) return;
    const scope = scopeOf(answer);
    const record = reviewSavedAnswer(answer, profile, resumeContext,
      !answer.library || answer.library.source === 'LEGACY' ? 'MANUAL' : answer.library.source,
      scope, true, new Date().toISOString(), undefined, answer.library?.applicationId);
    const approvalWarning = savedScopeWarning(record);
    if (approvalWarning) { setError(approvalWarning); return; }
    await run(() => store.saveAnswers(profile.id, profile.updatedAt, [
      { ...record, library: { ...record.library!, enabled: true } },
    ], 'approve'), 'Answer reviewed and enabled for future reuse.');
  }

  return <details aria-label="Saved answer library" className="my-4 space-y-3 rounded-xl border border-slate-200 bg-white p-3 text-sm">
    <summary className="cursor-pointer font-semibold">Saved Answers · {profile.name}</summary>
    <p className="text-xs text-slate-600">{answers.length} saved · {eligible.length} eligible for reuse · {answers.reduce((total, answer) => total + (answer.library?.usageCount ?? 0), 0)} verified fills</p>
    {feedback && <p role="status" className="text-sky-900">{feedback}</p>}
    {error && <p role="alert" className="text-rose-800">{error}</p>}
    <fieldset disabled={state.busy || !resumeContext} className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <button type="button" className={secondaryButton} onClick={() => start(undefined)}>Add answer</button>
        <label className="text-xs">Import saved answers
          <input type="file" accept=".json,application/json" className="block max-w-55" onChange={(event) => {
            setImportFile(event.currentTarget.files?.[0]);
            event.currentTarget.value = '';
          }} />
        </label>
        <button type="button" className={secondaryButton} disabled={!answers.length} onClick={async () => {
          if (!await confirm({ title: 'Export saved answers?', detail: 'The JSON file may contain personal and professional information.', action: 'Export answers' })) return;
          try {
            const json = await store.exportAnswers(profile.id);
            const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'applypilot-saved-answers.json';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            setFeedback('Saved answer export downloaded.');
          } catch { setError('Could not export saved answers.'); }
        }}>Export answers</button>
      </div>
      {importFile && <div className="flex flex-wrap items-center gap-2">
        <p className="wrap-anywhere">{importFile.name}</p>
        <button type="button" className={secondaryButton} onClick={() => void run(async () => {
        if (importFile.size > 5_000_000) throw new ProfileValidationError(['The saved answer file is too large.']);
          return store.importAnswers(profile.id, profile.updatedAt, await importFile.text());
        }, 'Answers imported. Review them before enabling reuse.').then((success) => { if (success) setImportFile(undefined); })}>Import answers</button>
        <button type="button" className={secondaryButton} onClick={() => setImportFile(undefined)}>Cancel import</button>
      </div>}
      {editing && <form className="space-y-2 rounded-lg border border-slate-200 p-3" onSubmit={(event) => {
        event.preventDefault();
        void save(editing.update ? 'update' : 'create');
      }}>
        <TextField label="Question" value={editing.answer.question} required onChange={(question) => setEditing({ ...editing, answer: { ...editing.answer, question } })} />
        <TextField label="Answer" value={editing.answer.answer} required multiline onChange={(answer) => setEditing({ ...editing, answer: { ...editing.answer, answer } })} />
        <AnswerScopeSelect value={editing.scope} scopes={editing.answer.library?.applicationId ? answerScopes : answerScopes.filter((scope) => scope !== 'APPLICATION_SPECIFIC')}
          onChange={(scope) => setEditing({ ...editing, scope })} />
        {['COMPANY_SPECIFIC', 'ROLE_SPECIFIC', 'APPLICATION_SPECIFIC'].includes(editing.scope) &&
          <TextField label="Employer" value={editing.answer.companyScope ?? ''} onChange={(companyScope) => setEditing({ ...editing, answer: { ...editing.answer, companyScope } })} />}
        {['ROLE_SPECIFIC', 'APPLICATION_SPECIFIC'].includes(editing.scope) &&
          <TextField label="Job title" value={editing.answer.jobScope ?? ''} onChange={(jobScope) => setEditing({ ...editing, answer: { ...editing.answer, jobScope } })} />}
        {contextualScope(editing.answer.question, editing.answer.answer) && <p className="text-xs text-amber-900">This wording requires employer or role context.</p>}
        <TagField label="Tags" values={editing.answer.keywords} onChange={(keywords) => setEditing({ ...editing, answer: { ...editing.answer, keywords } })} />
        {duplicates.length ? <DuplicateAnswers answers={duplicates} update={(answer) => void save('update', answer)}
          alternative={() => void save('alternative')} cancel={() => setDuplicates([])} /> :
          <div className="flex gap-2">
            <button type="submit" className={secondaryButton}>Save library answer</button>
            <button type="button" className={secondaryButton} onClick={closeEditor}>Cancel edit</button>
          </div>}
      </form>}
      <TextField label="Search saved answers" type="search" value={query} onChange={setQuery} />
      <details>
        <summary className="cursor-pointer">Filters and sorting</summary>
        <div className="grid grid-cols-2 gap-2 pt-2">
          {([
            ['Category', category, setCategory, answerCategories],
            ['Source', source, setSource, answerSources],
            ['Reuse scope', scopeFilter, setScopeFilter, answerScopes],
            ['Approval', approval, setApproval, ['Approved', 'Needs review']],
          ] as const).map(([label, value, change, options]) => <label key={label}>{label}
            <select className={inputClass} value={value} onChange={(event) => change(event.currentTarget.value)}>
              <option value="">All</option>
              {options.map((key) => <option key={key} value={key}>{answerLabel(key)}</option>)}
            </select>
          </label>)}
          <label>Sort by
            <select className={inputClass} value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
              <option value="last-used">Last used</option><option value="most-used">Most used</option><option value="created">Recently created</option>
            </select>
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={archived} onChange={(event) => setArchived(event.currentTarget.checked)} /> Archived answers</label>
        </div>
      </details>
      {!visible.length && <p>No saved answers match these filters.</p>}
      <ul className="space-y-2">
        {visible.map((answer) => <li key={answer.id} className="rounded-lg border border-slate-200 p-2">
          <details>
            <summary className="cursor-pointer font-medium wrap-anywhere">{answer.question}</summary>
            <p className="my-2 max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere">{answer.answer}</p>
            <details className="text-xs">
              <summary className="cursor-pointer">Context details</summary>
              <p>Reviewed {formatDate(answer.library?.reviewedAt)} · Created {formatDate(answer.createdAt)}</p>
              {answer.companyScope && <p>Employer {answer.companyScope}</p>}
              {answer.jobScope && <p>Role {answer.jobScope}</p>}
              {answer.keywords.length > 0 && <p>Tags {answer.keywords.join(', ')}</p>}
            </details>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {!archived && <button type="button" className={secondaryButton} disabled={protectedQuestion(answer.question) || protectedQuestion(answer.answer)}
                onClick={() => void approve(answer)}>Review and approve reuse</button>}
              <button type="button" className={secondaryButton} onClick={() => start(answer)}>Edit</button>
              <button type="button" className={secondaryButton} onClick={() => start(answer, true)}>Save as new version</button>
              <button type="button" className={secondaryButton} onClick={() => void navigator.clipboard.writeText(answer.answer)
                .then(() => setFeedback('Answer copied.'), () => setError('Could not copy the answer.'))}>Copy</button>
              {!archived && <button type="button" className={secondaryButton} onClick={() => {
                const enabled = answer.library?.enabled !== false;
                void run(() => store.changeAnswer(profile.id, answer.id, profile.updatedAt, enabled ? 'disable' : 'enable'),
                  enabled ? 'Reuse disabled.' : 'Reuse enabled.');
              }}>{answer.library?.enabled === false ? 'Enable reuse' : 'Disable reuse'}</button>}
              <button type="button" className={secondaryButton} onClick={() => void run(() => store.changeAnswer(profile.id, answer.id,
                profile.updatedAt, archived ? 'restore' : 'archive'), archived ? 'Answer restored.' : 'Answer archived.')}>{archived ? 'Restore' : 'Archive'}</button>
              <button type="button" className={secondaryButton} onClick={async () => {
                if (await confirm({ title: 'Delete saved answer?', detail: answer.question, action: 'Delete answer' })) {
                  await run(() => store.changeAnswer(profile.id, answer.id, profile.updatedAt, 'delete'), 'Answer deleted.');
                }
              }}>Delete answer</button>
            </div>
          </details>
          <p className="line-clamp-2 wrap-anywhere text-slate-600">{answer.answer}</p>
          <p className="text-xs text-slate-600">{answerLabel(answer.library?.source ?? 'LEGACY')} · {answerLabel(categorizeAnswer(answer.question))} · {answerLabel(scopeOf(answer))} · {status(answer)}{answer.library?.enabled === false && ' · Reuse disabled'}</p>
          <p className="text-xs text-slate-600">{answer.library?.usageCount ?? 0} uses · Last used {formatDate(answer.lastUsedAt)}</p>
          {warning(answer) && <p className="text-xs text-amber-900">{warning(answer)}</p>}
        </li>)}
      </ul>
    </fieldset>
  </details>;
}
