import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { codexBridgeOrigin, defaultGenerationPreferences, openAIModelPattern, openAIOrigin, writingLanguages, writingLengths, writingStyles,
  type GenerationPreferences } from '../../models/ai';
import { readCodexBridgeToken, readGenerationPreferences, readOpenAIKey, saveGenerationPreferences, setCodexBridgeToken, setOpenAIKey } from '../../lib/storage/ai';
import { codexBridge } from '../../core/ai/CodexLocal';
import { inputClass, secondaryButton } from '../profiles/controls';

const contextOptions = {
  includeSummary: 'Include professional summary',
  includeWork: 'Include work experience',
  includeSkills: 'Include technical skills and certifications',
  includeEducation: 'Include education',
  includeResume: 'Include enabled resume and cover letter context',
  includeJobDescription: 'Include the job description and qualifications',
  includeSavedAnswers: 'Include eligible approved saved-answer references',
} as const;

export function AISettings() {
  const [preferences, setPreferences] = useState(defaultGenerationPreferences);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [model, setModel] = useState(defaultGenerationPreferences.model);
  const [key, setKey] = useState('');
  const [configured, setConfigured] = useState(false);
  const [granted, setGranted] = useState(false);
  const [bridgeToken, setBridgeToken] = useState('');
  const [bridgeStatus, setBridgeStatus] = useState('');
  useEffect(() => {
    let active = true;
    void Promise.all([readGenerationPreferences(), readOpenAIKey().then(Boolean),
      browser.permissions.contains({ origins: [openAIOrigin] })]).then(([data, hasKey, hasAccess]) => {
      if (active) { setPreferences(data); setModel(data.model); setConfigured(hasKey); setGranted(hasAccess); setLoaded(true); }
    }).catch(() => { if (active) setError('AI preferences could not be loaded. Reopen Settings to retry.'); });
    return () => { active = false; };
  }, []);

  async function save(patch: Partial<GenerationPreferences>) {
    setBusy(true);
    setError('');
    try { setPreferences(await saveGenerationPreferences(patch)); }
    catch { setError('Could not save AI preferences. Try again.'); }
    finally { setBusy(false); }
  }

  async function saveApi() {
    setError('');
    if (!openAIModelPattern.test(model.trim())) { setError('Enter a valid OpenAI model ID.'); return; }
    setBusy(true);
    try {
      if (key.trim()) { await setOpenAIKey(key); setConfigured(true); setKey(''); }
      setPreferences(await saveGenerationPreferences({ model: model.trim() }));
    } catch (error) { setError(error instanceof Error ? error.message : 'API settings could not be saved.'); }
    finally { setBusy(false); }
  }

  async function pairBridge() {
    setBusy(true);
    setError('');
    setBridgeStatus('');
    try {
      if (!await browser.permissions.request({ origins: [codexBridgeOrigin] })) throw new Error('Chrome declined access to the loopback bridge.');
      const token = bridgeToken.trim() || await readCodexBridgeToken();
      if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new Error('Paste the pairing token printed by the local bridge.');
      const status = await codexBridge(token, { action: 'status' });
      if (status.signedIn !== true) throw new Error('The bridge is reachable. Run codex login with ChatGPT in the bridge environment.');
      await setCodexBridgeToken(token);
      setBridgeToken('');
      setBridgeStatus('Codex is connected and signed in with ChatGPT.');
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not connect to Codex.'); }
    finally { setBusy(false); }
  }

  return <section aria-labelledby="ai-settings-heading" className="mt-5 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <h2 id="ai-settings-heading" className="font-semibold">AI answers</h2>
    <fieldset disabled={!loaded || busy} className="space-y-3 text-sm">
      <label className="block">AI provider
        <select className={inputClass} value={preferences.provider} onChange={(event) =>
          void save({ provider: event.currentTarget.value as GenerationPreferences['provider'] })}>
          <option value="CODEX_LOCAL">Codex Local</option>
          <option value="CHATGPT_ASSISTED">ChatGPT Assisted</option>
          <option value="OPENAI_API">OpenAI API</option>
        </select>
      </label>
      {preferences.provider === 'CODEX_LOCAL' ? <div className="space-y-2">
        <p>Start the local bridge with <code>npm run codex:bridge -- {browser.runtime.id}</code>, then pair it for this Chrome session.</p>
        <label className="block">Bridge pairing token<input className={inputClass} type="password" autoComplete="off"
          maxLength={64} spellCheck={false} value={bridgeToken} onChange={(event) => setBridgeToken(event.currentTarget.value)} /></label>
        <button type="button" className={secondaryButton} onClick={() => void pairBridge()}>Connect and check Codex</button>
        {bridgeStatus && <p role="status">{bridgeStatus}</p>}
        <label className="flex gap-2"><input type="checkbox" checked={preferences.autoFillDrafts}
          onChange={(event) => void save({ autoFillDrafts: event.currentTarget.checked })} /> Fill general-knowledge drafts automatically</label>
      </div> : preferences.provider === 'OPENAI_API' ? <div className="space-y-2">
        <p>Autofill sends required unanswered questions and the enabled context to OpenAI. Applicant claims stay in review.</p>
        <label className="block">OpenAI model ID<input className={inputClass} maxLength={120} value={model}
          onChange={(event) => setModel(event.currentTarget.value)} /></label>
        <label className="block">OpenAI API key<input className={inputClass} type="password" autoComplete="off" spellCheck={false}
          maxLength={503} placeholder={configured ? 'Key saved for this Chrome session' : undefined} value={key}
          onChange={(event) => setKey(event.currentTarget.value)} /></label>
        <p className="text-xs">The key is held in extension session storage until Chrome closes. It can be inspected from trusted extension contexts. Use a restricted project key and set a project budget.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondaryButton} onClick={() => void saveApi()}>Save API settings</button>
          {!granted && <button type="button" className={secondaryButton} onClick={() => void browser.permissions.request({ origins: [openAIOrigin] })
            .then((allowed) => { setGranted(allowed); setError(allowed ? '' : 'Chrome did not grant OpenAI API access.'); })
            .catch(() => setError('Could not request OpenAI API access.'))}>Allow OpenAI API access</button>}
          {configured && <button type="button" className={secondaryButton} onClick={() => void setOpenAIKey('')
            .then(() => { setConfigured(false); setKey(''); }).catch(() => setError('Could not remove the session key.'))}>Remove API key</button>}
        </div>
        <label className="flex gap-2"><input type="checkbox" checked={preferences.autoFillDrafts}
          onChange={(event) => void save({ autoFillDrafts: event.currentTarget.checked })} /> Fill general-knowledge drafts automatically</label>
      </div> : <p>Prepare one prompt, send it through your ChatGPT account, then import the full response in ApplyPilot.</p>}
      <label className="block">Writing language
        <select className={inputClass} value={preferences.language} onChange={(event) =>
          void save({ language: event.currentTarget.value as GenerationPreferences['language'] })}>
          {writingLanguages.map((value) => <option key={value}>{value}</option>)}
        </select>
      </label>
      <label className="block">Writing tone
        <select className={inputClass} value={preferences.style} onChange={(event) =>
          void save({ style: event.currentTarget.value as GenerationPreferences['style'] })}>
          {writingStyles.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <label className="block">Preferred answer length
        <select className={inputClass} value={preferences.length} onChange={(event) =>
          void save({ length: event.currentTarget.value as GenerationPreferences['length'] })}>
          {writingLengths.map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      {Object.entries(contextOptions).map(([key, label]) => {
        const option = key as keyof typeof contextOptions;
        return <label key={option} className="flex items-center gap-2">
          <input type="checkbox" checked={preferences[option]} onChange={(event) => void save({ [option]: event.currentTarget.checked })} />
          {label}
        </label>;
      })}
    </fieldset>
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
  </section>;
}
