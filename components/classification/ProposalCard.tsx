import { semanticFields, semanticIds, type SemanticField } from '../../core/classification/SemanticFieldRegistry';
import { mappingAllowed } from '../../lib/classification/MappingRepository';
import type { AnswerOverride, PlanEntry, RecordBinding } from '../../models/classification';
import type { ScannedField } from '../../models/field';
import type { ApplicantProfile } from '../../models/profile';
import { inputClass, secondaryButton } from '../profiles/controls';

export const statusLabels: Record<PlanEntry['status'], string> = {
  READY: 'Ready', NEEDS_REVIEW: 'Needs review', MISSING_PROFILE_DATA: 'Missing profile data', AMBIGUOUS: 'Ambiguous',
  INVALID_ANSWER: 'Invalid answer', NO_MATCHING_OPTION: 'No matching option', UNKNOWN_FIELD: 'Unknown field',
  UNSUPPORTED_FIELD: 'Unsupported field', ALREADY_FILLED: 'Already populated', NOT_INTERACTABLE: 'Not interactable', SKIPPED: 'Skipped',
};
const sources: Record<PlanEntry['source'], string> = {
  profile: 'Applicant profile', derived: 'Derived profile value', 'saved-answer': 'Saved answer', override: 'Manual override', unresolved: 'Unresolved',
};

export function ProposalCard({ entry, field, profile, override, canSave, setOverride, setBinding, saveMapping }: {
  entry: PlanEntry;
  field: ScannedField;
  profile: ApplicantProfile | null;
  override?: AnswerOverride;
  canSave: boolean;
  setOverride: (patch: AnswerOverride | null) => void;
  setBinding: (record: RecordBinding | null) => void;
  saveMapping: () => void;
}) {
  const { classification, original } = entry;
  const employer = classification.category === 'Work experience';
  const records = employer ? profile?.workExperience.map((record) => ({ id: record.id, name: record.company || record.jobTitle })) :
    profile?.education.map((record) => ({ id: record.id, name: record.school || record.degreeType }));
  const locked = entry.status === 'UNSUPPORTED_FIELD' || entry.status === 'NOT_INTERACTABLE' || entry.status === 'ALREADY_FILLED';
  const selectedLabels = field.options.filter((option) => entry.optionIds.includes(option.id)).map((option) => option.label).filter(Boolean);
  const confidence = Math.round(classification.confidence * 100);

  return <article className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
    <h3 className="font-semibold wrap-anywhere">{field.label ?? field.question ?? 'Unlabelled field'}</h3>
    <p className="text-sm text-slate-700">{semanticFields[entry.semantic].name} · {classification.strategy === 'manual' ? 'Manually classified' : confidence + '% confidence'}</p>
    <p className="text-xs font-semibold text-slate-800">{statusLabels[entry.status]} · {sources[entry.source]}{entry.reviewStatus === 'approved' && ' · Approved'}</p>
    {entry.formatted !== null && <dl className="rounded-md bg-sky-50 p-2 text-sm">
      <dt className="text-xs font-semibold text-sky-900">Proposed answer</dt>
      <dd className="wrap-anywhere whitespace-pre-wrap text-slate-900">{entry.formatted}</dd>
      {selectedLabels.length > 0 && <dd className="mt-1 text-xs text-slate-700">Web form option: {selectedLabels.join(', ')}</dd>}
    </dl>}
    {entry.warnings.length > 0 && <ul className="list-disc space-y-1 pl-4 text-xs text-slate-700">
      {entry.warnings.map((warning) => <li key={warning}>{warning}</li>)}
    </ul>}
    <details className="text-sm">
      <summary className="cursor-pointer font-medium text-sky-900">Classification details</summary>
      <div className="space-y-2 pt-2 text-xs text-slate-700">
        <p>{classification.explanation}</p>
        <p>Original classification: {semanticFields[original.semantic].name}</p>
        {classification.mapping && <p>Profile property: {classification.mapping}</p>}
        {classification.candidates.length > 0 && <ul className="list-disc space-y-1 pl-4">
          {classification.candidates.map((candidate) => <li key={candidate.semantic}>
            {semanticFields[candidate.semantic].name} · {Math.round(candidate.score * 100)}% — {candidate.evidence.join(' ')} {candidate.contradictions.join(' ')}
          </li>)}
        </ul>}
        {entry.optionConfidence !== null && <p>Option match: {Math.round(entry.optionConfidence * 100)}%</p>}
      </div>
    </details>
    {!locked && <details className="text-sm">
      <summary className="cursor-pointer font-medium text-sky-900">Edit proposal</summary>
      <div className="space-y-2 pt-2">
        <label className="block text-xs font-semibold">Semantic field
          <select className={inputClass} value={entry.semantic}
            onChange={(event) => setOverride({ semantic: event.target.value as SemanticField })}>
            {semanticIds.filter((id) => id === entry.semantic || id === 'UNKNOWN' || semanticFields[id].types.includes(field.type))
              .map((id) => <option key={id} value={id}>{semanticFields[id].name}</option>)}
          </select>
        </label>
        {entry.recordKey && <label className="block text-xs font-semibold">{employer ? 'Work experience record' : 'Education record'}
          <select className={inputClass} value={entry.binding?.recordId ?? ''} onChange={(event) => {
            const recordId = event.target.value;
            setBinding(recordId ? { kind: employer ? 'employment' : 'education', recordId } : null);
          }}>
            <option value="">Select a record</option>
            {records?.map((record, index) => <option key={record.id} value={record.id}>{record.name || 'Record ' + (index + 1)}</option>)}
          </select>
        </label>}
        <label className="block text-xs font-semibold">Proposed answer override
          <textarea className={inputClass} rows={2} value={override?.answer ?? entry.formatted ?? ''}
            onChange={(event) => setOverride({ answer: event.target.value })} />
        </label>
        {field.type === 'multiselect' && <p className="text-xs text-slate-600">Enter one option per line.</p>}
        <div className="flex flex-wrap gap-2">
          {canSave && override?.semantic && mappingAllowed(original, override.semantic) &&
            <button type="button" className={secondaryButton} onClick={saveMapping}>Save mapping for this site</button>}
          {override && <button type="button" className={secondaryButton} onClick={() => setOverride(null)}>Reset override</button>}
        </div>
      </div>
    </details>}
    {!locked && <div className="flex flex-wrap gap-2">
      {entry.validation === 'valid' && entry.reviewStatus === 'pending' &&
        <button type="button" className={secondaryButton} onClick={() => setOverride({ review: 'approved' })}>Confirm proposal</button>}
      {entry.formatted !== null && entry.reviewStatus !== 'rejected' &&
        <button type="button" className={secondaryButton} onClick={() => setOverride({ review: 'rejected' })}>Reject proposal</button>}
      <button type="button" className={secondaryButton}
        onClick={() => setOverride({ skip: entry.status !== 'SKIPPED' })}>{entry.status === 'SKIPPED' ? 'Restore field' : 'Skip field'}</button>
    </div>}
  </article>;
}
