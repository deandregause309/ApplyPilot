import type { ScannedField } from '../../models/field';
import { secondaryButton } from '../profiles/controls';
import { FieldInspector } from './FieldInspector';
import { displayType } from './ScanFilters';

export function DetectedFieldCard({ field, highlight }: { field: ScannedField; highlight: (field: ScannedField) => void }) {
  return <li className="rounded-lg border border-slate-200 bg-white p-3">
    <p className="font-semibold text-slate-900 wrap-anywhere">{field.label ?? 'Unlabelled field'}</p>
    <p className="mt-1 text-xs text-slate-600">{displayType(field.type)} · {field.required ? 'Required' : 'Optional'} · {field.visibility}</p>
    {field.question && field.question !== field.label && <p className="mt-1 text-sm text-slate-600 wrap-anywhere">{field.question}</p>}
    {field.optionsStatus === 'unresolved' && <p className="mt-1 text-xs text-slate-600">Options unresolved</p>}
    {field.options.length > 0 && <p className="mt-1 text-xs text-slate-600 wrap-anywhere">
      Options: {field.options.map(({ label }) => label ?? 'Unlabelled option').join(', ')}
    </p>}
    {field.warnings.length > 0 && <ul className="mt-1 text-xs text-amber-900">{field.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
    <FieldInspector field={field} />
    <button type="button" disabled={!field.visible} className={`mt-2 ${secondaryButton}`}
      onClick={() => highlight(field)}>Highlight field</button>
  </li>;
}
