import { fieldTypes, type FieldType, type ScannedField } from '../../models/field';
import { inputClass } from '../profiles/controls';

const filters = ['All fields', 'Required', 'Optional', 'Hidden', 'Unsupported', 'Greenhouse-specific fields'] as const;
export type ScanFilter = (typeof filters)[number];
const fieldTypeLabels: Partial<Record<FieldType, string>> = {
  tel: 'Phone', url: 'URL', editable: 'Editable text', multiselect: 'Multi-select',
  combobox: 'Combo box', listbox: 'List box', file: 'File upload',
};
export const displayType = (type: FieldType) => fieldTypeLabels[type] ?? type;

export function showField(field: ScannedField, filter: ScanFilter, type: string, search: string) {
  if (type && field.type !== type) return false;
  if (search && !field.label?.toLowerCase().includes(search)) return false;
  if (filter === 'Required') return field.required;
  if (filter === 'Optional') return !field.required;
  if (filter === 'Unsupported') return field.type === 'unsupported';
  if (filter === 'Greenhouse-specific fields') return Boolean(field.adapter?.control || field.adapter?.hint || field.adapter?.document);
  if (filter === 'Hidden') return !field.visible;
  return true;
}


export function ScanFilters({ filter, type, search, setFilter, setType, setSearch }: {
  filter: ScanFilter; type: string; search: string;
  setFilter: (value: ScanFilter) => void; setType: (value: string) => void; setSearch: (value: string) => void;
}) {
  return <>
    <label className="block text-xs font-semibold text-slate-700">Search field labels
      <input type="search" className={inputClass} value={search} onChange={(event) => setSearch(event.target.value)} />
    </label>
    <div className="grid gap-2 min-[350px]:grid-cols-2">
      <label className="text-xs font-semibold text-slate-700">Show
        <select className={inputClass} value={filter} onChange={(event) => setFilter(event.target.value as ScanFilter)}>
          {filters.map((option) => <option key={option}>{option}</option>)}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-700">Field type
        <select className={inputClass} value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">All types</option>
          {fieldTypes.map((option) => <option key={option} value={option}>{displayType(option)}</option>)}
        </select>
      </label>
    </div>
  </>;
}
