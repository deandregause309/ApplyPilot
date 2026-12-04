import { useState } from 'react';
import type { ScannedField } from '../../models/field';
import type { ScanResult } from '../../models/scanner';
import { DetectedFieldCard } from './DetectedFieldCard';
import { ScanFilters, showField, type ScanFilter } from './ScanFilters';
import { ScanSummary } from './ScanSummary';

export function DetectedFieldList({ result, highlight }: { result: ScanResult; highlight: (field: ScannedField) => void }) {
  const [filter, setFilter] = useState<ScanFilter>('All fields');
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const groups = new Map<string | null, ScannedField[]>();
  const query = search.trim().toLowerCase();
  for (const field of result.fields.filter((field) => showField(field, filter, type, query))) {
    const list = groups.get(field.sectionId) ?? [];
    list.push(field);
    groups.set(field.sectionId, list);
  }
  const sections = new Map(result.sections.map((section) => [section.id, section.label]));
  return <div className="mt-4 space-y-3">
    <ScanSummary result={result} />
    <ScanFilters filter={filter} type={type} search={search} setFilter={setFilter} setType={setType} setSearch={setSearch} />
    {groups.size === 0 && <p className="text-sm text-slate-600">{result.fields.length ? 'No fields match the filters.' : 'No form fields found.'}</p>}
    {[...groups].map(([id, fields]) => <div key={id ?? 'ungrouped'}>
      <h3 className="mb-2 text-sm font-semibold text-slate-700 wrap-anywhere">{(id && sections.get(id)) || 'Unlabelled section'}</h3>
      <ul className="space-y-2">{fields.map((field) => <DetectedFieldCard key={field.id} field={field} highlight={highlight} />)}</ul>
    </div>)}
  </div>;
}
