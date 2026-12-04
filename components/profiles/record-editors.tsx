import { useState, type ReactNode } from 'react';
import {
  degreeTypes, employmentTypes, emptySavedAnswer,
  type EducationRecord, type EmploymentRecord, type SavedAnswer,
} from '../../models/profile';
import { CheckField, NumberField, secondaryButton, SelectField, TagField, TextField, type Confirm } from './controls';
import { fieldsGrid, TextFields } from './profile-fields';

export function RecordList<T extends { id: string }>({ records, onChange, add, label, confirm, reorder, renderFields }: {
  records: T[]; onChange: (records: T[]) => void; add: () => T; label: string;
  confirm: Confirm; reorder?: boolean; renderFields: (value: T, onChange: (value: T) => void) => ReactNode;
}) {
  function move(index: number, direction: -1 | 1) {
    const other = index + direction;
    const record = records[index];
    const neighbor = records[other];
    if (record && neighbor) onChange(records.with(index, neighbor).with(other, record));
  }

  return <div className="space-y-4">
    {records.length === 0 && <p className="text-sm text-slate-600">No records added.</p>}
    {records.map((record, index) => (
      <fieldset key={record.id} className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-sm font-semibold">{label} {index + 1}</legend>
        {renderFields(record, (next) => onChange(records.map((item) => item.id === record.id ? next : item)))}
        <div className="flex flex-wrap gap-2">
          {reorder && <>
            <button type="button" className={secondaryButton} disabled={index === 0} onClick={() => move(index, -1)}>Move up</button>
            <button type="button" className={secondaryButton} disabled={index === records.length - 1} onClick={() => move(index, 1)}>Move down</button>
          </>}
          <button type="button" className={secondaryButton} onClick={async () => {
            if (await confirm({ title: `Remove ${label.toLowerCase()}?`, detail: 'The record will be removed when you save the profile.', action: 'Remove record' })) {
              onChange(records.filter((item) => item.id !== record.id));
            }
          }}>Remove</button>
        </div>
      </fieldset>
    ))}
    <button type="button" className={secondaryButton} onClick={() => onChange([...records, add()])}>Add {label.toLowerCase()}</button>
  </div>;
}

export function EmploymentFields({ value, onChange }: { value: EmploymentRecord; onChange: (value: EmploymentRecord) => void }) {
  return <div className="grid gap-3">
    <div className={fieldsGrid}>
      <TextFields value={value} onChange={onChange} fields={[[ 'company', 'Company name' ], ['jobTitle', 'Job title'], ['location', 'Location']]} />
      <SelectField label="Employment type" options={employmentTypes} value={value.employmentType} onChange={(employmentType) => onChange({ ...value, employmentType })} />
      <TextField label="Start date" type="date" value={value.startDate} onChange={(startDate) => onChange({ ...value, startDate })} />
      <TextField label="End date" type="date" disabled={value.currentlyEmployed} value={value.endDate} onChange={(endDate) => onChange({ ...value, endDate })} />
    </div>
    <CheckField label="Currently employed" checked={value.currentlyEmployed}
      onChange={(currentlyEmployed) => onChange({ ...value, currentlyEmployed, endDate: currentlyEmployed ? '' : value.endDate })} />
    <TextFields value={value} onChange={onChange} fields={[
      ['description', 'Job description', 'multiline'], ['responsibilities', 'Responsibilities and achievements', 'multiline'],
    ]} />
  </div>;
}

export function EducationFields({ value, onChange }: { value: EducationRecord; onChange: (value: EducationRecord) => void }) {
  return <div className="grid gap-3">
    <div className={fieldsGrid}>
      <TextField label="School or university" value={value.school} onChange={(school) => onChange({ ...value, school })} />
      <SelectField label="Degree type" options={degreeTypes} value={value.degreeType} onChange={(degreeType) => onChange({ ...value, degreeType })} />
      <TextField label="Field of study" value={value.fieldOfStudy} onChange={(fieldOfStudy) => onChange({ ...value, fieldOfStudy })} />
      <NumberField label="GPA" value={value.gpa} onChange={(gpa) => onChange({ ...value, gpa })} />
      <TextField label="Start date" type="date" value={value.startDate} onChange={(startDate) => onChange({ ...value, startDate })} />
      <TextField label="End date" type="date" disabled={value.currentlyStudying} value={value.endDate} onChange={(endDate) => onChange({ ...value, endDate })} />
    </div>
    <CheckField label="Currently studying" checked={value.currentlyStudying}
      onChange={(currentlyStudying) => onChange({ ...value, currentlyStudying, endDate: currentlyStudying ? '' : value.endDate })} />
    <TextField label="Description" multiline value={value.description} onChange={(description) => onChange({ ...value, description })} />
  </div>;
}

export function SavedAnswerFields({ records, onChange, confirm }: { records: SavedAnswer[]; onChange: (records: SavedAnswer[]) => void; confirm: Confirm }) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const matching = records.filter((record) => [record.question, record.answer, record.category, ...record.keywords]
    .some((part) => part.toLowerCase().includes(query)));

  return <div className="space-y-3">
    <TextField type="search" label="Search saved answers" value={search} onChange={setSearch} />
    {matching.length === 0 && <p className="text-sm text-slate-600">{records.length ? 'No answers match your search.' : 'No saved answers yet.'}</p>}
    {matching.map((record) => {
      const update = (next: SavedAnswer) => onChange(records.map((item) => item.id === record.id ? next : item));
      return <fieldset key={record.id} className="min-w-0 space-y-3 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-sm font-semibold">Saved answer {records.indexOf(record) + 1}</legend>
        <TextFields value={record} onChange={update} fields={[
          ['question', 'Question'], ['answer', 'Answer', 'multiline'], ['category', 'Category'],
        ]} />
        <TagField label="Matching keywords" values={record.keywords} onChange={(keywords) => update({ ...record, keywords })} />
        <button type="button" className={secondaryButton} onClick={async () => {
          if (await confirm({ title: 'Remove saved answer?', detail: 'The answer will be removed when you save the profile.', action: 'Remove answer' })) {
            onChange(records.filter((item) => item.id !== record.id));
          }
        }}>Remove answer</button>
      </fieldset>;
    })}
    <button type="button" className={secondaryButton} onClick={() => {
      setSearch('');
      onChange([...records, emptySavedAnswer()]);
    }}>Add saved answer</button>
  </div>;
}
