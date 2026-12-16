import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { defaultGenerationPreferences, ollamaEndpoint, textareaAutofillModes, writingLanguages, writingLengths, type GenerationPreferences } from '../../models/ai';
import { readGenerationPreferences, saveGenerationPreferences } from '../../lib/storage/ai';
import { localAIConnection } from '../../lib/messaging/ollama-connection';
import type { OllamaConnection } from '../../core/ai/Ollama';
import { inputClass, secondaryButton } from '../profiles/controls';

const contextOptions = {
  includeResume: 'Include enabled resume context',
} as const;

export function AISettings() {
  const [preferences, setPreferences] = useState(defaultGenerationPreferences);
  const [endpoint, setEndpoint] = useState(defaultGenerationPreferences.endpoint);
  const [timeout, setTimeoutValue] = useState(String(defaultGenerationPreferences.timeoutSeconds));
  const [models, setModels] = useState<string[]>([]);
  const [connectionState, setConnectionState] = useState<OllamaConnection['state']>();
  const [status, setStatus] = useState('Checking Ollama…');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void readGenerationPreferences().then(async (saved) => {
      if (!active) return;
      setPreferences(saved);
      setEndpoint(saved.endpoint);
      setTimeoutValue(String(saved.timeoutSeconds));
      const connection = await localAIConnection();
      if (!active) return;
      setModels(connection.models);
      setConnectionState(connection.state);
      setStatus(connection.message);
    }).catch(() => { if (active) setStatus('Could not load the Ollama connection. Try Test Connection.'); })
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, []);

  async function save(patch: Partial<GenerationPreferences>, test = false) {
    setBusy(true);
    setError('');
    if (test || patch.model) {
      setConnectionState(undefined);
      setStatus('Checking Ollama…');
    }
    try {
      setPreferences(await saveGenerationPreferences(patch));
      if (test || patch.model) {
        const connection = await localAIConnection();
        setModels(connection.models);
        setConnectionState(connection.state);
        setStatus(connection.message);
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save Local AI settings. Try again.');
      if (test || patch.model) setStatus('Connection check failed');
    } finally { setBusy(false); }
  }

  function testConnection() {
    const url = ollamaEndpoint(endpoint);
    const seconds = Number(timeout);
    if (!url) { setError('Enter a loopback HTTP endpoint such as http://localhost:11434.'); return; }
    if (!Number.isInteger(seconds) || seconds < 5 || seconds > 240) {
      setError('Enter a request timeout from 5 to 240 seconds.');
      return;
    }
    setEndpoint(url);
    void save({ endpoint: url, timeoutSeconds: seconds }, true);
  }

  return <section aria-labelledby="ai-settings-heading" className="mt-5 space-y-3 rounded-xl border border-slate-200 bg-white p-4">
    <h2 id="ai-settings-heading" className="font-semibold">Local AI</h2>
    <p className="text-xs text-slate-700">Ollama is now ApplyPilot’s AI provider. Applicant details stay on this computer.</p>
    <fieldset disabled={!loaded || busy} className="space-y-3 text-sm">
      <label className="block">Local API endpoint
        <input className={inputClass} value={endpoint} spellCheck={false} onChange={(event) => setEndpoint(event.currentTarget.value)} />
      </label>
      <label className="block">Request timeout in seconds
        <input className={inputClass} type="number" min={5} max={240} value={timeout}
          onChange={(event) => setTimeoutValue(event.currentTarget.value)} />
      </label>
      <button type="button" className={secondaryButton} onClick={testConnection}>Test Connection</button>
      <p role="status">{status}</p>
      {status.includes('OLLAMA_ORIGINS') && <p className="text-xs wrap-anywhere">
        <code>OLLAMA_ORIGINS=chrome-extension://{browser.runtime.id}</code>
      </p>}
      <label className="block">Installed model
        <select className={inputClass} value={preferences.model} disabled={!models.length}
          onChange={(event) => void save({ model: event.currentTarget.value })}>
          {!models.includes(preferences.model) && <option value={preferences.model} disabled>
            {preferences.model}{connectionState === 'no-models' || connectionState === 'model-unavailable' ? ' (unavailable)' : ' (not checked)'}
          </option>}
          {models.map((model) => <option key={model}>{model}</option>)}
        </select>
      </label>
      <label className="block">Answer language
        <select className={inputClass} value={preferences.language} onChange={(event) =>
          void save({ language: event.currentTarget.value as GenerationPreferences['language'] })}>
          {writingLanguages.map((value) => <option key={value}>{value}</option>)}
        </select>
      </label>
      <label className="block">Textarea autofill
        <select className={inputClass} value={preferences.textareaMode} onChange={(event) =>
          void save({ textareaMode: event.currentTarget.value as GenerationPreferences['textareaMode'] })}>
          {Object.entries(textareaAutofillModes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="block">Answer length
        <select className={inputClass} value={preferences.length} onChange={(event) =>
          void save({ length: event.currentTarget.value as GenerationPreferences['length'] })}>
          {writingLengths.map((value) => <option key={value}>{value}</option>)}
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
