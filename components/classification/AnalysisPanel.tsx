import { useEffect, useMemo, useState } from 'react';
import { prepareAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { mappingRepository } from '../../lib/storage/classification';
import type { AnswerOverride, RecordBinding, ResolutionStatus } from '../../models/classification';
import type { ApplicantProfile } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import { inputClass, primaryButton } from '../profiles/controls';
import { ProposalCard, statusLabels } from './ProposalCard';
import type { AnalysisStorageState } from './use-analysis-storage';

interface ScopedOverride extends AnswerOverride { reviewedRevision?: string }

export function AnalysisPanel({ scan, page, profile, storage }: {
  scan: ScanResult; page: { tabId: number; documentId: string }; profile: ApplicantProfile | null; storage: AnalysisStorageState;
}) {
  const [running, setRunning] = useState(false);
  const [runCount, setRunCount] = useState(0);
  const [overrides, setOverrides] = useState<Partial<Record<string, ScopedOverride>>>({});
  const [bindings, setBindings] = useState<Partial<Record<string, RecordBinding | null>>>({});
  const [filter, setFilter] = useState<ResolutionStatus | ''>('');
  const [category, setCategory] = useState('');
  const [confidence, setConfidence] = useState('');
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const { settings, mappings } = storage.data;
  const revision = JSON.stringify([settings, mappings.map(({ id, semantic, updatedAt }) => [id, semantic, updatedAt])]);
  const prepare = useMemo(() => {
    if (runCount === 0 && !settings.automatic) return null;
    return prepareAutofillPlan({ scan, tabId: page.tabId, documentId: page.documentId, profile, settings, mappings });
  }, [scan, page.tabId, page.documentId, profile, settings, mappings, runCount]);
  const plan = useMemo(() => {
    if (!prepare) return null;
    const scoped = Object.fromEntries(Object.entries(overrides).map(([id, override]) => [
      id, override?.reviewedRevision === revision ? override : { ...override, review: undefined },
    ]));
    return prepare({ overrides: scoped, bindings });
  }, [prepare, overrides, bindings, revision]);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => {
      setRunCount((value) => value + 1);
      setRunning(false);
    }, 25);
    return () => clearTimeout(timer);
  }, [running]);
  useEffect(() => {
    if (!plan) return;
    const used = plan.entries.filter(({ original }) => original.strategy === 'approved');
    const ids = mappings.filter((mapping) => used.some(({ original }) => mapping.fingerprint === original.fingerprint &&
      mapping.origin === original.origin && mapping.context === original.context && mapping.semantic === original.semantic)).map(({ id }) => id);
    if (ids.length) void mappingRepository.markUsed(ids).catch(() => { /* Usage timestamps are nonessential. */ });
  }, [plan, mappings]);

  function updateOverride(id: string, patch: AnswerOverride | null) {
    setOverrides((previous) => {
      const next = { ...previous };
      if (!patch) delete next[id];
      else next[id] = { ...previous[id], ...patch, review: patch.review, reviewedRevision: revision };
      return next;
    });
  }
  const fields = new Map(scan.fields.map((field) => [field.id, field]));
  const groups = [...new Set(plan?.entries.map((entry) => entry.classification.category))];
  const needle = query.trim().toLowerCase();
  const visible = plan?.entries.filter((entry) => {
    if ((filter && entry.status !== filter) || (category && entry.classification.category !== category)) return false;
    const score = entry.classification.confidence;
    const band = score >= 0.9 ? 'high' : score >= 0.75 ? 'medium' : score >= 0.5 ? 'low' : 'unresolved';
    const field = fields.get(entry.fieldId);
    return (!confidence || band === confidence) && (!needle || [field?.label, field?.question, entry.semantic, statusLabels[entry.status]]
      .some((value) => value?.toLowerCase().includes(needle)));
  });

  return <section aria-labelledby="analysis-heading" className="mt-4 space-y-3 rounded-xl border border-sky-100 bg-slate-50 p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 id="analysis-heading" className="font-semibold text-slate-950">Answer review</h2>
        <p className="text-xs text-slate-600">Review proposed answers here. Your website values stay as entered.</p>
      </div>
      <button type="button" className={primaryButton} disabled={running} onClick={() => setRunning(true)}>
        {plan ? 'Reanalyze application' : 'Analyze Application'}
      </button>
    </div>
    {running && <p role="status" className="text-sm text-sky-900">Analyzing fields…</p>}
    {storage.error && <p role="alert" className="text-sm text-red-800">{storage.error}</p>}
    {plan && <>
      <dl className="grid grid-cols-2 gap-2 rounded-md bg-white p-2 text-xs min-[460px]:grid-cols-4">
        {Object.entries({ Detected: scan.counts.total, Classified: plan.counts.classified, Ready: plan.counts.ready,
          Review: plan.counts.review, Missing: plan.counts.missing, Unknown: plan.counts.unknown, Unsupported: plan.counts.unsupported, Populated: plan.counts.populated })
          .map(([label, count]) => <div key={label}><dt className="text-slate-600">{label}</dt><dd className="font-semibold">{count}</dd></div>)}
      </dl>
      <label className="block text-xs font-semibold">Search proposed answers
        <input type="search" className={inputClass} value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="grid gap-2 min-[360px]:grid-cols-2">
        <label className="text-xs font-semibold">Resolution status
          <select className={inputClass} value={filter} onChange={(event) => setFilter(event.target.value as ResolutionStatus | '')}>
            <option value="">All statuses</option>
            {Object.entries(statusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold">Semantic category
          <select className={inputClass} value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">All categories</option>{groups.map((group) => <option key={group}>{group}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold">Confidence
          <select className={inputClass} value={confidence} onChange={(event) => setConfidence(event.target.value)}>
            <option value="">All confidence levels</option><option value="high">High</option><option value="medium">Medium</option>
            <option value="low">Low</option><option value="unresolved">Unresolved</option>
          </select>
        </label>
      </div>
      {message && <p role="status" className="text-sm text-sky-900">{message}</p>}
      {visible?.length === 0 && <p className="text-sm text-slate-600">No proposals match the current filters.</p>}
      {visible?.map((entry) => {
        const field = fields.get(entry.fieldId);
        if (!field) return null;
        return <ProposalCard key={entry.fieldId} entry={entry} field={field} profile={profile} override={overrides[entry.fieldId]}
          canSave={storage.loaded && !saveBusy} setOverride={(patch) => updateOverride(entry.fieldId, patch)}
          setBinding={(binding) => {
            if (!entry.recordKey) return;
            setBindings((previous) => ({ ...previous, [entry.recordKey!]: binding }));
            setOverrides((previous) => Object.fromEntries(Object.entries(previous).map(([id, override]) =>
              [id, override?.review === 'approved' ? { ...override, review: undefined } : override])));
          }} saveMapping={async () => {
            setSaveBusy(true);
            try {
              await mappingRepository.confirm(entry.original, entry.semantic);
              setMessage('Mapping saved for this site.');
            } catch { setMessage('Could not save this mapping.'); }
            finally { setSaveBusy(false); }
          }} />;
      })}
    </>}
  </section>;
}
