import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { answers, type Answer } from '../../models/profile';
import { tagKey } from '../../lib/profiles/validation';

export const inputClass = 'mt-1.5 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100';
export const secondaryButton = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 enabled:hover:bg-slate-100 disabled:opacity-50';
export const primaryButton = 'rounded-lg bg-sky-800 px-3.5 py-2 text-sm font-semibold text-white enabled:hover:bg-sky-900 disabled:opacity-50';

export function TextField({ label, value, onChange, type = 'text', multiline, disabled, required }: {
  label: string; value: string; onChange: (value: string) => void;
  type?: 'text' | 'email' | 'tel' | 'url' | 'date' | 'search'; multiline?: boolean; disabled?: boolean; required?: boolean;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-sm font-medium text-slate-800">{label}{required && <span className="text-slate-500"> (required)</span>}</label>
      {multiline
        ? <textarea id={id} rows={3} className={inputClass} value={value} disabled={disabled} required={required} onChange={(event) => onChange(event.target.value)} />
        : <input id={id} className={inputClass} type={type} value={value} disabled={disabled} required={required} onChange={(event) => onChange(event.target.value)} />}
    </div>
  );
}

export function NumberField({ label, value, onChange }: { label: string; value: number | null; onChange: (value: number | null) => void }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-sm font-medium text-slate-800">{label}</label>
      <input id={id} className={inputClass} type="number" min="0" step="any" value={value ?? ''}
        onChange={(event) => onChange(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : null)} />
    </div>
  );
}

export function SelectField<T extends string>({ label, options, value, onChange, emptyLabel = 'Not specified' }: {
  label: string; options: readonly T[]; value: T | ''; onChange: (value: T | '') => void; emptyLabel?: string;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-sm font-medium text-slate-800">{label}</label>
      <select id={id} className={inputClass} value={value} onChange={(event) => onChange(event.target.value as T | '')}>
        <option value="">{emptyLabel}</option>
        {options.map((item) => <option key={item} value={item}>{item}</option>)}
      </select>
    </div>
  );
}

export function AnswerField({ label, value, onChange }: { label: string; value: Answer; onChange: (value: Answer) => void }) {
  const id = useId();
  const labels: Record<Answer, string> = { unspecified: 'Not specified', yes: 'Yes', no: 'No' };
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-sm font-medium text-slate-800">{label}</label>
      <select id={id} className={inputClass} value={value} onChange={(event) => onChange(event.target.value as Answer)}>
        {answers.map((answer) => <option key={answer} value={answer}>{labels[answer]}</option>)}
      </select>
    </div>
  );
}

export function CheckField({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="flex items-start gap-2 text-sm text-slate-800"><input type="checkbox" className="mt-0.5 accent-sky-800" checked={checked} onChange={(event) => onChange(event.target.checked)} />{label}</label>;
}

export function Choices<T extends string>({ label, options, values, onChange }: {
  label: string; options: readonly T[]; values: T[]; onChange: (values: T[]) => void;
}) {
  return (
    <fieldset className="min-w-0 rounded-lg border border-slate-200 p-3">
      <legend className="px-1 text-sm font-medium text-slate-800">{label}</legend>
      <div className="flex flex-wrap gap-3">
        {options.map((option) => <CheckField key={option} label={option} checked={values.includes(option)}
          onChange={(checked) => onChange(checked ? [...values, option] : values.filter((value) => value !== option))} />)}
      </div>
    </fieldset>
  );
}

export function TagField({ label, values, onChange }: { label: string; values: string[]; onChange: (values: string[]) => void }) {
  const id = useId();
  const [input, setInput] = useState('');
  const duplicate = input.trim() && values.some((item) => tagKey(item) === tagKey(input));
  const add = () => {
    const tag = input.trim();
    if (!tag || duplicate) return;
    onChange([...values, tag]);
    setInput('');
  };
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-sm font-medium text-slate-800">{label}</label>
      <div className="mt-1.5 flex items-start gap-2">
        <input id={id} className={`${inputClass} !mt-0 flex-1`} value={input} onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
        <button type="button" className={secondaryButton} disabled={!input.trim() || Boolean(duplicate)} onClick={add}>Add</button>
      </div>
      {duplicate && <p role="status" className="mt-1 text-xs text-slate-600">This entry already exists.</p>}
      {values.length > 0 && <ul className="mt-2 flex flex-wrap gap-1.5">
        {values.map((value) => <li key={value} className="flex max-w-full items-center gap-1 rounded-full bg-sky-100 px-2.5 py-1 text-sm text-sky-950">
          <span className="min-w-0 wrap-anywhere">{value}</span>
          <button type="button" className="shrink-0 rounded-full px-1 hover:bg-sky-200" aria-label={`Remove ${value}`} onClick={() => onChange(values.filter((item) => item !== value))}>×</button>
        </li>)}
      </ul>}
    </div>
  );
}

export type Confirm = (options: { title: string; detail: string; action: string }) => Promise<boolean>;

export function useConfirmation(): { confirm: Confirm; dialog: ReactNode } {
  const [options, setOptions] = useState<Parameters<Confirm>[0]>();
  const resolve = useRef<((value: boolean) => void) | undefined>(undefined);
  const element = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const detailId = useId();

  useEffect(() => {
    if (options && !element.current?.open) element.current?.showModal();
  }, [options]);

  const finish = (confirmed: boolean) => {
    const complete = resolve.current;
    resolve.current = undefined;
    element.current?.close();
    setOptions(undefined);
    complete?.(confirmed);
  };

  return {
    confirm: (next) => new Promise((complete) => {
      resolve.current?.(false);
      resolve.current = complete;
      setOptions(next);
    }),
    dialog: (
      <dialog ref={element} aria-labelledby={titleId} aria-describedby={detailId}
        onCancel={(event) => { event.preventDefault(); finish(false); }}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-sm overflow-auto rounded-xl bg-white p-5 shadow-xl backdrop:bg-slate-950/50">
        {options && <div className="space-y-3">
          <h2 id={titleId} className="text-base font-semibold text-slate-950">{options.title}</h2>
          <p id={detailId} className="text-sm text-slate-600">{options.detail}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button autoFocus className={secondaryButton} type="button" onClick={() => finish(false)}>Cancel</button>
            <button className={primaryButton} type="button" onClick={() => finish(true)}>{options.action}</button>
          </div>
        </div>}
      </dialog>
    ),
  };
}
