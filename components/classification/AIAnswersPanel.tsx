import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { generationQuestions, matchesGenerationScope, maxApplicantNotesLength, maxGenerationQuestions, requiredGenerationQuestions,
  type CurrentApplication, type ImportedGeneration } from '../../core/ai/AnswerGeneration';
import { chatGpt } from '../../core/ai/ChatGPT';
import { openAI } from '../../core/ai/OpenAI';
import { codexLocal } from '../../core/ai/CodexLocal';
import { defaultGenerationPreferences, type GenerationProvider } from '../../models/ai';
import { recordImport, startGeneration, type GenerationSession } from '../../core/ai/GenerationSession';
import { readGenerationPreferences, readGenerationSession, saveGenerationSession, updateGenerationSession, watchGenerationCredentials, watchGenerationSession } from '../../lib/storage/ai';
import { generationConnection } from '../../lib/messaging/ai-connection';
import { inputClass, primaryButton, secondaryButton } from '../profiles/controls';
import { sectionNames, type DocumentSection } from '../../core/documents/Text';
import type { SavedAnswerReference } from '../../models/saved-answer';
import type { TrackPreparation } from '../../lib/applications/preparation';
import type { AutofillPhase } from '../../core/ai/AutofillWorkflow';
import { traceAutofill } from '../../lib/messaging/AutofillTrace';

export interface AIReviewItem { fieldId: string; label: string; answer: string; approved: boolean; canApprove: boolean; filled: boolean }

export function AIAnswersPanel({ current, windowId, startBatch, disabled, proposals, stageAnswers, approveAll, reviewFields, target, trackPreparation, onPhase,
  openSettings }: {
  current: CurrentApplication;
  windowId: number;
  startBatch?: string;
  disabled: boolean;
  proposals: AIReviewItem[];
  stageAnswers: (imported: ImportedGeneration) => Promise<boolean>;
  approveAll: (fill?: boolean) => Promise<boolean>;
  reviewFields: () => void;
  target?: { id: string; token: string };
  trackPreparation?: TrackPreparation;
  onPhase: (phase: AutofillPhase) => void;
  openSettings: () => void;
}) {
  const { tabId, profile } = current;
  const profileId = profile.id;
  const [stored, setStored] = useState<GenerationSession | null>(null);
  const [providerType, setProvider] = useState(defaultGenerationPreferences.provider);
  const startedBatch = useRef<string | undefined>(undefined);
  const [connection, setConnection] = useState<{ provider: GenerationProvider; ready: boolean; label: string }>();
  const [loaded, setLoaded] = useState(false);
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState(false);
  const [importing, setImporting] = useState(false);
  const [reviewing, setReviewing] = useState<boolean>();
  const [response, setResponse] = useState('');
  const [notes, setNotes] = useState('');
  const [excluded, setExcluded] = useState<DocumentSection[]>([]);
  const [selection, setSelection] = useState<Record<string, boolean>>({});
  const [regenerate, setRegenerate] = useState<string[]>([]);
  const [usedTarget, setUsedTarget] = useState('');
  const [references, setReferences] = useState<Partial<Record<string, SavedAnswerReference>>>({});
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const [step, setStep] = useState<AutofillPhase>();

  useEffect(() => {
    let active = true;
    let revision = 0;
    function refresh() {
      const version = ++revision;
      void Promise.all([readGenerationSession(tabId, profileId), readGenerationPreferences()]).then(([session, preferences]) => {
        if (active && version === revision) { setStored(session); setProvider(preferences.provider); setLoaded(true); }
      }).catch(() => { if (active) setFeedback({ error: true, text: 'Could not restore the AI request. Reopen ApplyPilot to retry.' }); });
    }
    const unwatch = watchGenerationSession(tabId, profileId, refresh);
    refresh();
    return () => { active = false; unwatch(); };
  }, [tabId, profileId]);

  useEffect(() => {
    if (!loaded) return;
    let revision = 0;
    function refresh() {
      const attempt = ++revision;
      void generationConnection(providerType).then((result) => {
        if (attempt === revision) setConnection({ provider: providerType, ...result });
      }).catch(() => {
        if (attempt === revision) setConnection({ provider: providerType, ready: false, label: 'Check AI Settings' });
      });
    }
    const unsubscribe = watchGenerationCredentials(refresh);
    window.addEventListener('focus', refresh);
    refresh();
    return () => { revision++; unsubscribe(); window.removeEventListener('focus', refresh); };
  }, [loaded, providerType]);

  const request = stored?.request;
  const pending = stored && ['prompt-ready', 'awaiting-response', 'generating', 'response-ready', 'applying'].includes(stored.status);
  const eligible = pending && request?.preferences.provider === 'CHATGPT_ASSISTED' ?
    new Map(generationQuestions(current, request.regenerate).map(({ id, revision }) => [id, revision])) : null;
  const session = request?.preferences.provider === providerType && matchesGenerationScope(request, current) &&
    (!eligible || request.questions.every(({ id, revision }) => eligible.get(id) === revision)) ? stored : null;
  const activeSession = session?.status === 'cancelled' ? null : session;
  const provider = providerType === 'CODEX_LOCAL' ? codexLocal : providerType === 'OPENAI_API' ? openAI : chatGpt;
  const manual = providerType === 'CHATGPT_ASSISTED';
  const generating = activeSession?.status === 'generating' || !manual && activeSession?.status === 'response-ready';
  const applying = activeSession?.status === 'applying';
  const verifying = applying && activeSession.execution && activeSession.execution.results.length === activeSession.execution.operations.length;
  const focused = target && target.token !== usedTarget ? target.id : undefined;
  const overrides = focused ? [...regenerate, focused] : regenerate;
  const requiredQuestions = requiredGenerationQuestions(current);
  const questions = manual ? generationQuestions(current, overrides) : focused ?
    generationQuestions(current, [focused]).filter(({ id }) => id === focused) : requiredQuestions;
  const selected = questions.filter(({ id }, index) => focused ? id === focused : selection[id] ?? index < maxGenerationQuestions);
  const focusedQuestion = !manual && focused ? selected[0] : undefined;
  const defaults = new Set(generationQuestions(current).map(({ id }) => id));
  const resolved = provider.type === 'CHATGPT_ASSISTED' ?
    generationQuestions(current, current.plan?.entries.map(({ fieldId }) => fieldId) ?? []).filter(({ id }) => !defaults.has(id)) : [];
  const importingPossible = Boolean(activeSession && provider.type === 'CHATGPT_ASSISTED');
  const approved = proposals.filter(({ approved }) => approved).length;
  const available = proposals.filter(({ canApprove }) => canApprove).length;
  const showReview = reviewing ?? (manual && available > 0);
  const needs = activeSession?.answers.filter((answer) => answer.status === 'needs_information') ?? [];
  const providerReady = manual || connection?.provider === providerType && connection.ready;
  const status = verifying ? 'Verifying fields…' : applying ? 'Filling AI answers…' : generating ? 'Generating AI answers…' :
    working ? 'Working…' : !loaded ? 'Restoring request…' : !session ?
    (manual && stored?.request.preferences.provider === providerType ? 'Application, profile, or document context changed. Prepare a new prompt.' :
      questions.length ? providerReady ? 'Ready to draft answers' : 'Connect your AI provider to draft answers' : 'No eligible unanswered questions') :
    session.status === 'completed' ? 'AI answers verified' : session.status === 'response-ready' ? 'Validating answers…' :
    session.status === 'failed' ? 'Generation failed' :
    session.status === 'prompt-ready' ? (provider.type === 'CHATGPT_ASSISTED' ? 'Prompt ready' : 'Preparing AI request…') :
    session.status === 'awaiting-response' ? 'Waiting for a response' :
      session.status === 'cancelled' ? 'Request cancelled' : session.status === 'needs-information' ? 'More information needed' :
        available ? 'Review required' : proposals.length > 0 && proposals.every(({ filled }) => filled) ? 'Autofill verified' :
          approved ? 'Answers approved' : 'Response imported';
  const blocked = working || disabled || !loaded || generating || applying;
  const phase: AutofillPhase = step ?? (verifying ? 'VERIFYING' : applying ? 'FILLING_TEXTAREAS' : generating ? 'GENERATING_AI_ANSWERS' :
    session?.status === 'prompt-ready' ? (provider.type === 'CHATGPT_ASSISTED' ? 'WAITING_FOR_USER_TRANSFER' : 'PREPARING_PROMPT') :
    session?.status === 'awaiting-response' ? 'WAITING_FOR_USER_TRANSFER' : session?.status === 'response-ready' ? 'RESPONSE_RECEIVED' :
    session?.status === 'cancelled' ? 'CANCELLED' : session?.status === 'failed' || feedback?.error ? 'FAILED' :
    session?.status === 'review-required' && proposals.some(({ filled }) => !filled) ? 'REVIEW_REQUIRED' :
    session?.status === 'needs-information' || session?.status === 'completed' && (needs.length || available || session.issues.length) ? 'PARTIALLY_COMPLETED' : 'IDLE');
  useEffect(() => onPhase(phase), [onPhase, phase]);

  async function run(action: () => Promise<void>) {
    setWorking(true);
    setFeedback(undefined);
    try { await action(); }
    catch (error) { setFeedback({ error: true, text: error instanceof Error ? error.message : 'The AI action could not be completed. Try again.' }); }
    finally { setStep(undefined); setWorking(false); }
  }

  async function store(next: GenerationSession, expectedRequestId?: string) {
    await saveGenerationSession(next, expectedRequestId);
    setStored(next);
  }

  async function apiCommand(action: 'generate' | 'cancel', requestId: string) {
    const reply = await browser.runtime.sendMessage({ type: 'applypilot/ai-generation', action, requestId, tabId, windowId, profileId });
    if (typeof reply?.error === 'string') throw new Error(reply.error);
    if (action === 'cancel' && reply !== true) throw new Error('Could not reach the background AI request. Reopen Autofill and try again.');
    return reply === true;
  }

  async function prepare(batch = false) {
    setStep('COLLECTING_AI_QUESTIONS');
    const preferences = await readGenerationPreferences();
    setProvider(preferences.provider);
    const candidates = batch ? requiredQuestions.filter(({ id }) => preferences.provider !== 'CHATGPT_ASSISTED' || selection[id] !== false)
      .slice(0, maxGenerationQuestions) : selected;
    if (batch && !candidates.length) { if (proposals.length) setReviewing(true); return; }
    const fieldIds = candidates.map(({ fieldId }) => fieldId);
    traceAutofill('AI_QUESTIONS_COLLECTED', { tabId, fieldIds, count: fieldIds.length });
    const selectedProvider = preferences.provider === 'CODEX_LOCAL' ? codexLocal : preferences.provider === 'OPENAI_API' ? openAI : chatGpt;
    if (selectedProvider !== chatGpt && connection?.provider === preferences.provider && !connection.ready) return;
    setStep('PREPARING_PROMPT');
    const request = selectedProvider.prepare(current, candidates.map(({ id }) => id), preferences, notes, excluded,
      { regenerate: batch ? [] : selectedProvider === chatGpt ? overrides : focused ? [focused] : [], references });
    if (!request) throw new Error('Select eligible questions from this application and try again.');
    const trace = { tabId, requestId: request.requestId, fieldIds, count: fieldIds.length, provider: selectedProvider.type };
    traceAutofill('AI_PROVIDER_SELECTED', trace);
    if (!session && pending && stored.request.preferences.provider !== 'CHATGPT_ASSISTED') {
      await apiCommand('cancel', stored.request.requestId);
    }
    await store({ ...startGeneration(request), ...(selectedProvider !== chatGpt && { windowId, ...(!batch && { reviewOnly: true }) }) });
    if (!batch && selectedProvider !== chatGpt && target) setUsedTarget(target.token);
    traceAutofill('AI_REQUEST_PREPARED', trace);
    void trackPreparation?.('AI_GENERATION_STARTED', `generation:${request.requestId}`, (record) => {
      if (record.answers.some(({ requestId }) => requestId === request.requestId)) return false;
      record.answers = [...record.answers, { requestId: request.requestId, generated: 0, approved: [],
        unresolved: request.questions.length }].slice(-500);
    }).catch(() => {});
    setPreview(false);
    setImporting(false);
    setReviewing(false);
    setResponse('');
    if (selectedProvider !== chatGpt) {
      setStep(undefined);
      await startApi(request.requestId);
    } else traceAutofill('AI_TRANSFER_REQUIRED', trace);
  }

  async function startApi(requestId: string) {
    try {
      if (await apiCommand('generate', requestId)) return;
    } catch { /* Check whether the worker claimed the request before disconnecting. */ }
    await updateGenerationSession(tabId, profileId, requestId, (latest) => latest.status === 'prompt-ready' ? {
      ...latest, status: 'failed', error: 'The AI worker could not start this request. Return to the application and retry Autofill.',
    } : undefined);
  }

  async function handoff(copy: boolean, open: boolean) {
    if (!activeSession) return;
    if (copy) {
      try { await navigator.clipboard.writeText(chatGpt.prompt(activeSession.request)); }
      catch { throw new Error('Could not copy the prompt. Select and copy the text in the preview.'); }
    }
    if (activeSession.status === 'prompt-ready') await store({ ...activeSession, status: 'awaiting-response' }, activeSession.request.requestId);
    if (open) await browser.tabs.create({ url: chatGpt.url, openerTabId: tabId });
    if (copy) setFeedback({ error: false, text: 'Prompt copied. Paste it into ChatGPT and bring the JSON response back here.' });
  }

  async function importAnswers(input = response) {
    if (!activeSession || !manual || !input.trim()) return;
    const requestId = activeSession.request.requestId;
    traceAutofill('AI_RESPONSE_RECEIVED', { tabId, requestId });
    setStep('PARSING_RESPONSE');
    const result = provider.importResponse(input, activeSession.request, current);
    if (!result.ok) {
      traceAutofill('AUTOFILL_FAILED', { tabId, requestId, reason: result.error.code });
      const { questionId, message } = result.error;
      const question = activeSession.request.questions.find(({ id }) => id === questionId);
      throw new Error(question ? `${question.originalQuestion.slice(0, 120)} — ${message}` : message);
    }
    traceAutofill('AI_RESPONSE_VALIDATED', { tabId, requestId, count: result.value.response.answers.length });
    const imported = await updateGenerationSession(tabId, profileId, requestId, async (latest) => {
      if (latest.status === 'cancelled' || latest.request.preferences.provider !== 'CHATGPT_ASSISTED') return undefined;
      if (!await stageAnswers(result.value)) throw new Error('Could not keep the answer drafts for this tab. Try the import again.');
      return recordImport(latest, result.value);
    });
    if (!imported) throw new Error('The active request changed. Reopen ApplyPilot and use the current prompt.');
    const fieldIds = Object.keys(result.value.overrides);
    traceAutofill('AI_ANSWERS_MAPPED', { tabId, requestId, fieldIds, count: fieldIds.length });
    const generated = result.value.response.answers.filter((answer) => answer.status !== 'needs_information').length;
    const unresolved = activeSession.request.questions.length - generated;
    await trackPreparation?.('AI_ANSWERS_IMPORTED', `imported:${requestId}:${generated}:${unresolved}`, (record) => {
      const summary = record.answers.find((answer) => answer.requestId === requestId);
      if (summary) { summary.generated = generated; summary.unresolved = unresolved; }
      else record.answers = [...record.answers, { requestId, generated, unresolved, approved: [] }].slice(-500);
    });
    setResponse('');
    setImporting(false);
    setPreview(false);
    setReviewing(true);
  }

  const runBatch = useEffectEvent((token: string) => {
    if (startedBatch.current === token) return;
    startedBatch.current = token;
    if (activeSession && activeSession.request.preferences.provider === providerType &&
      ['prompt-ready', 'awaiting-response', 'generating', 'response-ready', 'applying'].includes(activeSession.status)) {
      if (provider.type === 'CHATGPT_ASSISTED' && activeSession.status === 'awaiting-response') {
        setPreview(false);
        setImporting(true);
      }
      if (provider.type !== 'CHATGPT_ASSISTED' && activeSession.status === 'prompt-ready') void run(() => startApi(activeSession.request.requestId));
      return;
    }
    void run(() => prepare(true));
  });
  useEffect(() => {
    if (startBatch && loaded && !disabled && !working) runBatch(startBatch);
  }, [startBatch, loaded, disabled, working]);

  function labelFor(questionId: string | undefined) {
    return activeSession?.request.questions.find(({ id }) => id === questionId)?.originalQuestion.slice(0, 140);
  }

  return <section aria-labelledby="ai-answers-heading" className="my-3 space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs">
    <div className="flex items-center justify-between gap-2">
      <h2 id="ai-answers-heading" className="text-sm font-semibold text-slate-950">AI answers</h2>
      <span className="text-slate-600">{provider.name}</span>
    </div>
    {!manual && connection?.provider === providerType && <div className="flex items-center justify-between gap-2 text-slate-700">
      <span>{connection.label}</span>
      {!connection.ready && <button type="button" className="shrink-0 font-semibold text-sky-800" onClick={openSettings}>AI Settings</button>}
    </div>}
    <p role="status" className="font-medium text-slate-800">{status}</p>
    {(manual || proposals.length > 0 || needs.length > 0) && <p className="text-slate-600">{manual && `${questions.length} eligible · `}{proposals.length} generated · {approved} approved · {needs.length} need information
      {available > 0 && ` · ${available} to review`}</p>}
    {importingPossible && <div className="flex flex-wrap gap-2">
      {activeSession?.status === 'prompt-ready' &&
        <button type="button" className={primaryButton} disabled={blocked}
          onClick={() => void run(() => handoff(true, true))}>Copy Prompt &amp; Open ChatGPT</button>}
      <button type="button" aria-label="Import AI Answers" className={activeSession?.status === 'awaiting-response' ? primaryButton : secondaryButton}
        disabled={blocked} onClick={() => setImporting(!importing)} aria-expanded={importing}>Import AI Response</button>
      <button type="button" className={secondaryButton} onClick={() => setPreview(!preview)} aria-expanded={preview}>Preview Prompt</button>
    </div>}
    {provider.type === 'CHATGPT_ASSISTED' && activeSession?.status === 'prompt-ready' &&
      <p className="text-slate-700">Paste the copied prompt into ChatGPT, then use Import AI Response to bring its reply back for review.</p>}
    {importingPossible && importing && <form className="space-y-2 border-t border-slate-200 pt-2" onSubmit={(event) => {
      event.preventDefault();
      void run(() => importAnswers());
    }}>
      <label className="block">ChatGPT response
        <textarea className={inputClass} rows={5} value={response} onChange={(event) => setResponse(event.currentTarget.value)} />
      </label>
      <button type="submit" className={primaryButton} disabled={blocked || !response.trim()}>Validate and import</button>
    </form>}
    {manual && (questions.length > 0 || resolved.length > 0) && <details open={focused ? true : undefined}>
      <summary className="cursor-pointer font-medium">Select questions and add facts</summary>
      <div className="mt-2 max-h-40 space-y-2 overflow-auto">
        {questions.map(({ id, originalQuestion, required }) => {
          const suggestions = current.plan?.entries.find(({ fieldId }) => fieldId === id)?.savedSuggestions
            ?.filter(({ referenceAllowed }) => referenceAllowed) ?? [];
          return <div key={id}>
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={selected.some((question) => question.id === id)} onChange={(event) => {
                const checked = event.currentTarget.checked;
                if (focused && target) {
                  setUsedTarget(target.token);
                  if (!defaults.has(focused)) setRegenerate((prior) => [...new Set([...prior, focused])]);
                  setSelection(Object.fromEntries(questions.map((question) => [question.id, question.id === id ? checked : question.id === focused])));
                } else setSelection((prior) => ({ ...prior, [id]: checked }));
              }} />
              <span className="min-w-0 wrap-anywhere">{originalQuestion.slice(0, 180)}{required && ' (required)'}</span>
            </label>
            {suggestions.length > 0 && selected.some((question) => question.id === id) && <label className="block">
              Saved answer reference for this prompt
              <select className={inputClass} value={suggestions.find((match) => match.id === references[id]?.id &&
                match.revision === references[id]?.revision)?.id ?? ''} onChange={(event) => {
                const reference = suggestions.find((match) => match.id === event.currentTarget.value);
                setReferences((prior) => ({ ...prior, [id]: reference ? { id: reference.id, revision: reference.revision } : undefined }));
              }}>
                <option value="">No reference</option>
                {suggestions.map((match) => <option key={match.id} value={match.id}>{match.answer.slice(0, 100)}</option>)}
              </select>
            </label>}
          </div>;
        })}
        {resolved.map(({ id, originalQuestion }) => <label key={id} className="flex items-start gap-2">
          <input type="checkbox" checked={overrides.includes(id)} onChange={(event) => {
            const checked = event.currentTarget.checked;
            if (target) setUsedTarget(target.token);
            setRegenerate((prior) => checked ? [...prior, id] : prior.filter((item) => item !== id));
            setSelection((prior) => ({ ...prior, [id]: checked }));
          }} />
          Regenerate {current.plan?.entries.find(({ fieldId }) => fieldId === id)?.source === 'saved-answer' ? 'saved answer' : 'approved AI answer'} · {originalQuestion.slice(0, 120)}
        </label>)}
      </div>
      <label className="mt-2 block">Additional applicant facts for this request
        <textarea className={inputClass} rows={2} maxLength={maxApplicantNotesLength} value={notes}
          onChange={(event) => setNotes(event.currentTarget.value)} />
      </label>
    </details>}
    {manual && current.documents && <details>
      <summary className="cursor-pointer font-medium">Choose document sections for the next prompt</summary>
      <div className="mt-2 grid grid-cols-2 gap-1">{sectionNames.map((section) => <label key={section} className="flex items-center gap-1">
        <input type="checkbox" checked={!excluded.includes(section)} onChange={(event) => {
          const include = event.currentTarget.checked;
          setExcluded((prior) => include ? prior.filter((item) => item !== section) : [...prior, section]);
        }} />{section}
      </label>)}</div>
    </details>}
    {focusedQuestion && <div className="space-y-2 border-t border-slate-200 pt-2">
      <p className="font-medium">{focusedQuestion.originalQuestion}</p>
      <label className="block">Additional applicant facts for this request
        <textarea className={inputClass} rows={2} maxLength={maxApplicantNotesLength} value={notes}
          onChange={(event) => setNotes(event.currentTarget.value)} />
      </label>
      <button type="button" className={secondaryButton} disabled={blocked || Boolean(activeSession && pending) || !providerReady}
        onClick={() => void run(prepare)}>Draft this answer for review</button>
    </div>}
    <div className="flex flex-wrap gap-2">
      {manual && questions.length > 0 && <button type="button" className={secondaryButton} disabled={blocked || !selected.length || selected.length > maxGenerationQuestions}
        onClick={() => void run(prepare)}>{activeSession ? 'Regenerate Selected' : 'Generate AI Answers'}</button>}
      {activeSession && (pending || applying) && <>
        <button type="button" className={secondaryButton} disabled={!generating && !applying && blocked} onClick={() => void run(async () => {
          if (provider.type !== 'CHATGPT_ASSISTED') await apiCommand('cancel', activeSession.request.requestId);
          else await store({ ...activeSession, status: 'cancelled' }, activeSession.request.requestId);
          setPreview(false);
          setImporting(false);
          setResponse('');
        })}>Cancel Generation</button>
      </>}
      {proposals.length > 0 && <button type="button" className={secondaryButton} onClick={() => setReviewing(!showReview)}
        aria-expanded={showReview}>Review Answers</button>}
    </div>
    {selected.length > maxGenerationQuestions && <p>Select up to {maxGenerationQuestions} questions per request.</p>}
    {activeSession && importingPossible && preview && <div className="space-y-2 border-t border-slate-200 pt-2">
      <p>Review the prompt before sharing it. ApplyPilot opens ChatGPT in a separate tab. You paste the prompt yourself.</p>
      {activeSession.request.applicant.documentContext?.warning && <p role="status" className="text-amber-900">
        {activeSession.request.applicant.documentContext.warning}
      </p>}
      <label className="block font-medium">Batch prompt and applicant context
        <textarea className={`${inputClass} font-mono text-xs`} rows={8} readOnly value={chatGpt.prompt(activeSession.request)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondaryButton} disabled={blocked} onClick={() => void run(() => handoff(true, false))}>Copy Prompt</button>
        <button type="button" className={secondaryButton} disabled={blocked} onClick={() => void run(() => handoff(false, true))}>Open ChatGPT</button>
      </div>
    </div>}
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'text-rose-800' : 'text-sky-900'}>{feedback.text}</p>}
    {activeSession?.error && <p role="alert" className="text-rose-800">{activeSession.error}</p>}
    {activeSession?.issues.length ? <ul aria-label="Import validation" className="list-disc space-y-1 pl-4 text-amber-900">
      {activeSession.issues.map(({ questionId, message }, index) => <li key={index} className="wrap-anywhere">
        {[labelFor(questionId), message].filter(Boolean).join(' — ')}
      </li>)}
    </ul> : null}
    {needs.length > 0 && <div className="space-y-1">
      <h3 className="font-semibold">Additional information needed</h3>
      {needs.map(({ questionId, missingInformation }) => <div key={questionId} className="wrap-anywhere">
        <p>{labelFor(questionId)}</p>
        <ul className="list-disc pl-4">{missingInformation.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </div>)}
    </div>}
    {showReview && proposals.length > 0 && <div className="space-y-2 border-t border-slate-200 pt-2">
      <ul className="max-h-48 space-y-2 overflow-auto" aria-label="Generated answers">
        {proposals.map(({ fieldId, label, answer, approved }) => <li key={fieldId} className="wrap-anywhere">
          <p className="font-medium">{label}{approved && ' · Approved'}</p><p className="whitespace-pre-wrap">{answer}</p>
        </li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        {provider.type === 'CHATGPT_ASSISTED' && <button type="button" className={secondaryButton} disabled={blocked || !available} onClick={() => void run(async () => {
          if (!await approveAll()) throw new Error('Could not keep the approvals. Try again.');
        })}>Approve All Valid Answers</button>}
        <button type="button" className={primaryButton} disabled={blocked || (!available && !approved)} onClick={() => void run(async () => {
          if (!await approveAll(true)) throw new Error('Could not autofill the approved answers. Review the form and retry.');
        })}>Approve and Autofill</button>
        <button type="button" className={secondaryButton} onClick={reviewFields}>Edit or approve individual answers</button>
      </div>
    </div>}
  </section>;
}
