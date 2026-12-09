import { useState } from 'react';
import { answerLabel, answerScopes, type AnswerScope } from '../../models/saved-answer';
import type { SavedAnswer } from '../../models/profile';
import { inputClass, secondaryButton } from '../profiles/controls';

export function AnswerScopeSelect({ value, onChange, scopes = answerScopes }: {
  value: AnswerScope; onChange: (scope: AnswerScope) => void; scopes?: readonly AnswerScope[];
}) {
  return <label className="block font-medium">Reuse scope
    <select className={inputClass} value={value} onChange={(event) => onChange(event.currentTarget.value as AnswerScope)}>
      {scopes.map((scope) => <option key={scope} value={scope}>{answerLabel(scope)}</option>)}
    </select>
  </label>;
}

export function DuplicateAnswers({ answers, update, alternative, cancel }: {
  answers: SavedAnswer[];
  update: (answer: SavedAnswer) => void;
  alternative: () => void;
  cancel: () => void;
}) {
  return <div className="space-y-2 rounded-lg border border-amber-200 p-2">
    <p className="font-medium">Related saved answers</p>
    {answers.map((answer) => <div key={answer.id} className="space-y-1">
      <p className="wrap-anywhere">{answer.question}</p>
      <p className="line-clamp-3 whitespace-pre-wrap wrap-anywhere text-slate-600">{answer.answer}</p>
      <button type="button" className={secondaryButton} onClick={() => update(answer)}>Update this answer</button>
    </div>)}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={secondaryButton} onClick={alternative}>Save an alternative</button>
      <button type="button" className={secondaryButton} onClick={cancel}>Cancel</button>
    </div>
  </div>;
}

export function CurrentAnswerSave({ defaultScope, duplicates, disabled, ai, save }: {
  defaultScope: AnswerScope; duplicates: SavedAnswer[]; disabled: boolean; ai: boolean;
  save: (scope: AnswerScope, mode: 'create' | 'update' | 'alternative', previous?: SavedAnswer) => Promise<boolean>;
}) {
  const [selected, setSelected] = useState<AnswerScope>();
  const [deciding, setDeciding] = useState(false);
  const scope = selected ?? defaultScope;
  async function apply(mode: 'create' | 'update' | 'alternative', previous?: SavedAnswer) {
    if (await save(scope, mode, previous)) setDeciding(false);
  }
  return <fieldset disabled={disabled} className="space-y-2">
    <AnswerScopeSelect value={scope} onChange={setSelected} />
    {deciding && duplicates.length ? <DuplicateAnswers answers={duplicates} update={(answer) => void apply('update', answer)}
      alternative={() => void apply('alternative')} cancel={() => setDeciding(false)} /> :
      <button type="button" className={secondaryButton} onClick={() => duplicates.length ? setDeciding(true) : void apply('create')}>
        {ai ? 'Save approved AI answer' : 'Save answer'}
      </button>}
    <p className="text-slate-600">Saving a new answer approves it for reuse in the selected scope.</p>
  </fieldset>;
}
