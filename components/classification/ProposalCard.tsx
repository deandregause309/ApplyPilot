import { semanticFields, semanticIds, type SemanticField } from '../../core/classification/SemanticFieldRegistry';
import { manualOnly } from '../../core/execution/ElementResolver';
import { failedOperation } from '../../lib/execution/ExecutionCoordinator';
import { mappingAllowed } from '../../lib/classification/MappingRepository';
import type { AnswerOverride, PlanEntry, RecordBinding } from '../../models/classification';
import { statusText, type OperationResult } from '../../models/execution';
import type { ScannedField } from '../../models/field';
import type { ApplicantProfile } from '../../models/profile';
import { FieldInspector } from '../autofill/FieldInspector';
import { inputClass, secondaryButton } from '../profiles/controls';
import { isMultiline } from '../../core/classification/FreeText';
import { TextareaAnswerEditor } from './TextareaAnswerEditor';

export const statusLabels: Record<PlanEntry['status'], string> = {
  READY: 'Ready', NEEDS_REVIEW: 'Needs review', MISSING_PROFILE_DATA: 'Missing answer', AMBIGUOUS: 'Needs review',
  INVALID_ANSWER: 'Invalid answer', NO_MATCHING_OPTION: 'No matching option', UNKNOWN_FIELD: 'Unknown question',
  UNSUPPORTED_FIELD: 'Unsupported control', ALREADY_FILLED: 'Already populated', NOT_INTERACTABLE: 'Unavailable', SKIPPED: 'Skipped',
};
const sources: Record<PlanEntry['source'], string> = {
  profile: 'Applicant profile', derived: 'From your profile', 'saved-answer': 'Saved answer', override: 'Manual answer',
  imported: 'Imported answer', 'ai-generated': 'AI-generated answer', resume: 'Resume', 'cover-letter': 'Cover letter', unresolved: 'No answer',
};

export function ProposalCard({ entry, field, profile, override, canSave, setOverride, setBinding, saveMapping, selected, setSelected,
  fresh, highlight, result, fillField, saveAnswer, generationNote, openAnswerEditor }: {
  entry: PlanEntry;
  field: ScannedField;
  profile: ApplicantProfile | null;
  override?: AnswerOverride;
  canSave: boolean;
  setOverride: (patch: AnswerOverride | null) => void;
  setBinding: (record: RecordBinding | null) => void;
  saveMapping: () => void;
  selected: boolean | null;
  setSelected: (selected: boolean) => void;
  fresh: boolean;
  highlight: () => void;
  result?: OperationResult;
  fillField?: () => void;
  openAnswerEditor?: number;
  saveAnswer?: ReactNode;
  generationNote?: string;
}) {
  const { classification, original } = entry;
  const employer = classification.category === 'Work experience';
  const records = employer ? profile?.workExperience.map((record) => ({ id: record.id, name: record.company || record.jobTitle })) :
    profile?.education.map((record) => ({ id: record.id, name: record.school || record.degreeType }));
  const manual = field.type === 'file' ? entry.status === 'UNSUPPORTED_FIELD' : manualOnly(field);
  const multiline = isMultiline(field);
  const locked = manual || entry.status === 'UNSUPPORTED_FIELD' || entry.status === 'NOT_INTERACTABLE' || entry.status === 'ALREADY_FILLED';
  const fullLabel = field.label ?? field.question ?? 'Unlabelled field';
  const label = multiline && fullLabel.length > 130 ? fullLabel.slice(0, 127) + '…' : fullLabel;
  const failed = result && failedOperation(result);
  const filled = result?.status === 'FILLED' && field.hasValue !== false && !field.invalid && !field.adapter?.invalid;
  const status = field.type === 'file' && result?.status === 'FILE_SELECTED' ? 'File selected' :
    field.type === 'file' && result?.status === 'UPLOAD_PENDING' ? 'Upload pending' :
    field.type === 'file' && result?.status === 'UPLOAD_CONFIRMED' ? 'Upload confirmed' :
    failed ? 'Failed' : field.type === 'file' && manual ? 'Manual attachment' : filled ? 'Filled' :
    manual && field.type !== 'unsupported' ? 'Manual only' :
    entry.status === 'UNKNOWN_FIELD' && field.required ? 'Answer required' : statusLabels[entry.status];
  const tone = failed || entry.status === 'INVALID_ANSWER' ? 'text-rose-700' : filled || entry.status === 'READY' && !manual ? 'text-emerald-800' :
    entry.status === 'NEEDS_REVIEW' || entry.status === 'AMBIGUOUS' ? 'text-amber-800' : 'text-slate-600';
  const selectedLabels = field.options.filter((option) => entry.optionIds.includes(option.id)).map((option) => option.label).filter(Boolean);
  const websiteLabels = result?.selectedLabels ?? field.dropdown?.selected;
  const answer = entry.formatted === '' ? 'Clear field' : entry.formatted;

  return <article className="min-w-0 px-3 py-2.5">
    <div className="flex min-w-0 items-start gap-2.5">
      {selected !== null && <label className="grid size-5 shrink-0 place-items-center">
        <input type="checkbox" className="size-4 accent-sky-800" checked={selected} onChange={(event) => setSelected(event.target.checked)} />
        <span className="sr-only">Include in autofill</span>
      </label>}
      <div className="min-w-0 flex-1">
        <h3 className="text-sm leading-5 font-medium wrap-anywhere text-slate-950">{label}</h3>
        <dl className="flex flex-wrap items-baseline gap-x-2 text-xs">
          {answer !== null && <><dt className="sr-only">Proposed answer</dt>
            <dd className="min-w-0 wrap-anywhere whitespace-pre-line text-slate-700">{multiline && answer.length > 130 ? answer.slice(0, 127) + '…' : answer}</dd></>}
          {entry.source === 'ai-generated' && <><dt className="sr-only">Provider</dt><dd className="font-medium text-sky-800">AI draft</dd></>}
          {entry.savedMatch && <dd className="font-medium text-sky-800">Saved answer · {entry.savedMatch === 'EXACT' ? 'Exact match' :
            entry.savedMatch === 'NORMALIZED' ? 'Normalized match' : 'Similar question'}</dd>}
          {entry.attachment && <><dt className="sr-only">Source</dt><dd>{sources[entry.source]}</dd></>}
          <dt className="sr-only">Status</dt><dd className={`font-semibold ${tone}`}>{status}</dd>
          <dd className="text-slate-600">{field.required ? 'Required' : 'Optional'}</dd>
          {fresh && <dd className="text-sky-800">New or newly required</dd>}
        </dl>
      </div>
    </div>
    {field.type === 'file' && (result || entry.warnings.length > 0) && <p className="mt-1 text-xs text-slate-700">
      {result ? statusText[result.status] : entry.warnings.at(-1)}
    </p>}
    {!multiline && entry.status === 'INVALID_ANSWER' && entry.warnings.length > 0 &&
      <p className="mt-1 text-xs text-rose-700 wrap-anywhere">{entry.warnings.at(-1)}</p>}
    {generationNote && <p className="mt-1 text-xs text-amber-900 wrap-anywhere">{generationNote}</p>}
    {multiline && <TextareaAnswerEditor field={field} entry={entry} override={override} source={sources[entry.source]}
      canEdit={Boolean(profile && field.interactable && !manual && entry.status !== 'UNSUPPORTED_FIELD')}
      setOverride={setOverride} highlight={highlight} fill={fillField} save={saveAnswer} openEditor={openAnswerEditor} />}
    <details className="mt-1 text-xs">
      <summary className="cursor-pointer py-1 font-medium text-sky-800">Field details</summary>
      <div className="space-y-2 border-t border-slate-100 pt-2 text-slate-700">
        {field.question && field.question !== label && <p className="wrap-anywhere font-medium">{field.question}</p>}
        <p>{field.required ? 'Required' : 'Optional'} · {sources[entry.source]}{entry.reviewStatus === 'approved' && ' · Confirmed'}</p>
        {selectedLabels.length > 0 && <p className="wrap-anywhere">Web form option · {selectedLabels.join(', ')}</p>}
        {field.dropdown && <p>{{
          native: 'Native select', 'native-multiple': 'Native multi-select', 'aria-combobox': 'ARIA combobox', custom: 'Custom dropdown',
          listbox: 'Listbox', searchable: 'Searchable dropdown', autocomplete: 'Autocomplete', 'react-select': 'React Select', unknown: 'Manual dropdown',
        }[field.dropdown.kind]}{field.dropdown.multiple && field.dropdown.kind !== 'native-multiple' ? ' · Multiple selections' : ''}</p>}
        {websiteLabels?.length ? <p className="wrap-anywhere">{result?.selectedLabels ? 'Verified selection' : 'Website selection'} · {websiteLabels.join(', ')}</p> : null}
        {field.dropdown && !manual && <details>
          <summary className="cursor-pointer font-medium text-sky-800">Preview available options</summary>
          {field.options.length ? <ul className="max-h-40 overflow-auto space-y-1 py-1">
            {field.options.map(({ id, label, disabled, placeholder, group }) => <li key={id} className="wrap-anywhere">
              {label || 'Unlabelled option'}{group ? ` · ${group}` : ''}{disabled ? ' · Disabled' : ''}{placeholder ? ' · Placeholder' : ''}
            </li>)}
          </ul> : <p className="py-1">Open the field on the website, then rescan to preview any visible choices.</p>}
        </details>}
        {field.optionsStatus === 'deferred' && <p>Choices load when the field is opened.</p>}
        {manual && field.type !== 'file' && <p>Answer this question on the website.</p>}
        {result && <p>{statusText[result.status]}{result.handler && ` · ${result.handler}`}
          {field.dropdown && result.status === 'FILLED' && !result.undo && ' · Restore manually on the website if needed.'}</p>}
        {entry.warnings.length > 0 && <ul className="list-disc space-y-1 pl-4">
          {entry.warnings.map((warning) => <li key={warning} className="wrap-anywhere">{warning}</li>)}
        </ul>}
        {!multiline && field.hasValue && field.interactable && !manual && <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" checked={Boolean(override?.overwrite)} onChange={(event) => setOverride({ overwrite: event.target.checked })} />
          Review replacing the existing value
        </label>}
        {!locked && <details>
          <summary className="cursor-pointer py-1 font-medium text-sky-800">{multiline ? 'Classification and profile binding' : 'Edit proposal'}</summary>
          <div className="space-y-2 pt-1">
            <label className="block font-semibold">Semantic field
              <select className={inputClass} value={entry.semantic}
                onChange={(event) => setOverride({ semantic: event.target.value as SemanticField })}>
                {semanticIds.filter((id) => id === entry.semantic || id === 'UNKNOWN' || semanticFields[id].types.includes(field.type))
                  .map((id) => <option key={id} value={id}>{semanticFields[id].name}</option>)}
              </select>
            </label>
            {entry.recordKey && <label className="block font-semibold">{employer ? 'Work experience record' : 'Education record'}
              <select className={inputClass} value={entry.binding?.recordId ?? ''} onChange={(event) => {
                const recordId = event.target.value;
                setBinding(recordId ? { kind: employer ? 'employment' : 'education', recordId } : null);
              }}>
                <option value="">Select a record</option>
                {records?.map((record, index) => <option key={record.id} value={record.id}>{record.name || 'Record ' + (index + 1)}</option>)}
              </select>
            </label>}
            {field.dropdown && !field.dropdown.multiple && field.options.some((option) => option.label && !option.disabled && !option.placeholder) &&
              <label className="block font-semibold">Choose a website option
                <select className={inputClass} value="" onChange={(event) => {
                  const option = field.options.find(({ id }) => id === event.currentTarget.value);
                  if (option?.label) setOverride({ answer: option.label, optionId: option.id });
                }}>
                  <option value="">Select an option to review</option>
                  {field.options.filter(({ label, disabled, placeholder }) => label && !disabled && !placeholder)
                    .map(({ id, label, group }) => <option key={id} value={id}>{label}{group ? ` · ${group}` : ''}</option>)}
                </select>
              </label>}
            {!multiline && <label className="block font-semibold">Proposed answer override
              <textarea className={inputClass} rows={2} disabled={override?.clear} value={override?.answer ?? entry.formatted ?? ''}
                onChange={(event) => setOverride({ answer: event.target.value, optionId: undefined })} />
            </label>}
            {!multiline && override?.overwrite && !field.required && field.optionsStatus === 'not-applicable' && field.type !== 'checkbox' &&
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" checked={Boolean(override.clear)} onChange={(event) => setOverride({ clear: event.target.checked })} />
                Propose clearing this field
              </label>}
            {(field.type === 'multiselect' || field.type === 'checkbox' && field.options.length > 1) && <p>Enter one option per line.</p>}
            {canSave && override?.semantic && mappingAllowed(original, override.semantic) &&
              <button type="button" className={secondaryButton} onClick={saveMapping}>Save mapping for this site</button>}
          </div>
        </details>}
        {!multiline && <div className="flex flex-wrap gap-1.5">
          {!locked && entry.validation === 'valid' && entry.reviewStatus === 'pending' &&
            <button type="button" className={secondaryButton} onClick={() => setOverride({ review: 'approved' })}>Confirm proposal</button>}
          {!locked && entry.formatted !== null && entry.reviewStatus !== 'rejected' &&
            <button type="button" className={secondaryButton} onClick={() => setOverride({ review: 'rejected' })}>Reject proposal</button>}
          {!locked && <button type="button" className={secondaryButton}
            onClick={() => setOverride({ skip: entry.status !== 'SKIPPED' })}>{entry.status === 'SKIPPED' ? 'Restore field' : 'Skip field'}</button>}
          {override && <button type="button" className={secondaryButton} onClick={() => setOverride(null)}>Reset override</button>}
          <button type="button" className={secondaryButton} disabled={!field.visible} onClick={highlight}>Highlight field</button>
          {field.dropdown && failed && fillField && <button type="button" className={secondaryButton} onClick={fillField}>Retry selection</button>}
        </div>}
        <details>
          <summary className="cursor-pointer font-medium text-sky-800">Classification details</summary>
          <p>{semanticFields[entry.semantic].name} · {Math.round(classification.confidence * 100)}% confidence</p>
          <p>{classification.explanation}</p>
          {classification.mapping && <p className="wrap-anywhere">{classification.mapping}</p>}
          {classification.candidates.length > 0 && <ul className="list-disc space-y-1 pl-4">
            {classification.candidates.map((candidate) => <li key={candidate.semantic}>
              {semanticFields[candidate.semantic].name} · {Math.round(candidate.score * 100)}% · {candidate.evidence.join(' ')} {candidate.contradictions.join(' ')}
            </li>)}
          </ul>}
          {entry.optionConfidence !== null && <p>Option match · {entry.optionMatch ?? 'adapter match'} · heuristic {Math.round(entry.optionConfidence * 100)}%</p>}
        </details>
        <FieldInspector field={field} />
      </div>
    </details>
  </article>;
}
import type { ReactNode } from 'react';
