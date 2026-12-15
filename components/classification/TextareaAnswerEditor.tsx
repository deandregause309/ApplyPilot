import { questionText } from '../../core/classification/ApplicationQuestions';
import { normalizeMultiline, sentenceCount, wordCount } from '../../core/classification/FreeText';
import type { AnswerOverride, PlanEntry } from '../../models/classification';
import type { ScannedField } from '../../models/field';
import { inputClass, secondaryButton } from '../profiles/controls';
import { useEffect, useRef } from 'react';

export function TextareaAnswerEditor({ field, entry, override, source, canEdit, setOverride, highlight, fill, save, openEditor }: {
  field: ScannedField;
  entry: PlanEntry;
  override?: AnswerOverride;
  source: string;
  canEdit: boolean;
  setOverride: (patch: AnswerOverride | null) => void;
  highlight: () => void;
  fill?: () => void;
  save?: ReactNode;
  openEditor?: number;
}) {
  const value = override?.answer ?? entry.formatted ?? '';
  const locked = !canEdit || Boolean(field.hasValue && !override?.overwrite);
  const editor = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!openEditor || !editor.current) return;
    editor.current.open = true;
    editor.current.querySelector('textarea')?.focus();
  }, [openEditor]);
  return <details ref={editor} className="mt-1 text-xs text-slate-700">
    <summary className="cursor-pointer py-1 font-medium text-sky-800">{canEdit ? 'View question and edit answer' : 'View full question'}</summary>
    <div className="space-y-2 border-t border-slate-100 pt-2">
      <p className="whitespace-pre-wrap wrap-anywhere font-medium">{questionText(field)}</p>
      <p>{override?.source === 'override' ? 'Manual answer' : source} · {entry.reviewStatus === 'approved' || save ? 'Approved' :
        entry.reviewStatus === 'rejected' ? 'Excluded' : 'Awaiting approval'}</p>
      {canEdit && field.hasValue && <label className="flex items-center gap-2">
        <input type="checkbox" checked={Boolean(override?.overwrite)} onChange={(event) => setOverride({ overwrite: event.target.checked })} />
        Review replacing the existing website answer
      </label>}
      {!locked && entry.savedAnswerChoices && <label className="block font-medium">Matching saved answers
        <select className={inputClass} value={override?.savedAnswerId ?? ''} onChange={(event) => setOverride({ savedAnswerId: event.target.value })}>
          <option value="">Choose an applicable answer</option>
          {entry.savedAnswerChoices.map(({ id, answer }) => <option key={id} value={id}>{answer.length > 120 ? answer.slice(0, 117) + '…' : answer}</option>)}
        </select>
      </label>}
      {!locked && Boolean(entry.savedSuggestions?.length) && <details>
        <summary className="cursor-pointer font-medium text-sky-800">Preview saved answers ({entry.savedSuggestions?.length})</summary>
        {entry.savedSuggestions?.map((match) => <div key={match.id} className="my-2 space-y-1 rounded-lg border border-slate-200 p-2">
          <p className="font-medium">{answerLabel(match.type)} · {Math.round(match.score * 100)} relevance</p>
          <p>{match.explanation}</p>
          {match.differences.map((difference) => <p key={difference} className="text-amber-900">{difference}</p>)}
          <p className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere">{match.answer}</p>
          <div className="flex flex-wrap gap-1.5">
            {match.selectable && <button type="button" className={secondaryButton}
              onClick={() => setOverride({ savedAnswerId: match.id, savedAnswerRevision: match.revision, ignoreSavedAnswers: false })}>Use saved answer</button>}
            {match.contextCompatible && <button type="button" className={secondaryButton}
              onClick={() => setOverride({ answer: match.answer })}>Edit for this application</button>}
          </div>
        </div>)}
      </details>}
      {!locked && <label className="block font-medium">Answer
        <textarea className={inputClass} rows={4} value={value} onChange={(event) => setOverride({ answer: event.target.value })} />
      </label>}
      {!locked && <p>{wordCount(value)} words · {normalizeMultiline(value).length}{field.constraints.maxlength !== undefined ?
        ` / ${field.constraints.maxlength}` : ''} characters{field.constraints.maxwords !== undefined && ` · ${field.constraints.maxwords} word limit`}
        {field.constraints.maxsentences !== undefined && ` · ${sentenceCount(value)} / ${field.constraints.maxsentences} sentences`}</p>}
      {entry.warnings.length > 0 && <ul className="list-disc space-y-1 pl-4">
        {entry.warnings.map((warning) => <li key={warning} className="wrap-anywhere">{warning}</li>)}
      </ul>}
      <div className="flex flex-wrap gap-1.5">
        {!locked && entry.validation === 'valid' && entry.reviewStatus === 'pending' &&
          <button type="button" className={secondaryButton} onClick={() => setOverride({ review: 'approved' })}>Approve answer</button>}
        {fill && <button type="button" className={secondaryButton} onClick={fill}>Fill this field</button>}
        {!locked && !override?.ignoreSavedAnswers && (entry.savedSuggestions?.length || entry.source === 'saved-answer') ?
          <button type="button" className={secondaryButton} onClick={() => setOverride({ ignoreSavedAnswers: true, savedAnswerId: '', savedAnswerRevision: '' })}>
            Reject saved suggestion
          </button> : null}
        {!locked && Boolean(value) && <button type="button" className={secondaryButton} onClick={() => setOverride({ answer: '' })}>Clear proposed answer</button>}
        {!locked && Boolean(value) && entry.reviewStatus !== 'rejected' &&
          <button type="button" className={secondaryButton} onClick={() => setOverride({ review: 'rejected' })}>Reject answer</button>}
        {canEdit && <button type="button" className={secondaryButton}
          onClick={() => setOverride({ skip: entry.status !== 'SKIPPED' })}>{entry.status === 'SKIPPED' ? 'Restore field' : 'Skip field'}</button>}
        {override && <button type="button" className={secondaryButton} onClick={() => setOverride(null)}>Reset override</button>}
        <button type="button" className={secondaryButton} onClick={highlight}>Highlight field</button>
      </div>
      {save}
    </div>
  </details>;
}
import type { ReactNode } from 'react';
import { answerLabel } from '../../models/saved-answer';
