import { afterEach, expect, it, vi } from 'vitest';
import { env } from 'node:process';
import { checkOllama, ollama, ollamaChatRequest } from '../../core/ai/Ollama';
import type { GenerationRequest } from '../../core/ai/AnswerGeneration';
import { defaultGenerationPreferences, ollamaEndpoint } from '../../models/ai';
import { validateFreeText } from '../../core/classification/FreeText';

const preferences = defaultGenerationPreferences;
const tags = () => Response.json({ models: [{ model: preferences.model }, { name: 'qwen2.5:0.5b' },
  { model: 'example:cloud' }, { model: 'remote-alias', remote_host: 'https://example.test' }] });
const modelDetails = () => Response.json({ details: { format: 'gguf' } });
const request: GenerationRequest = {
  schemaVersion: 1, requestId: 'local-test', scope: { tabId: 1, applicationId: 'fixture', profileId: 'fixture', profileRevision: 'v1' },
  preferences, applicant: { professionalTitle: 'Private context', company: '', yearsOfExperience: null },
  job: { title: 'Engineer', company: 'Private employer', location: null, description: 'Private description', responsibilities: null,
    requiredQualifications: null, preferredQualifications: null, companyDescription: null, applicationUrl: null, platform: 'ashby' },
  questions: [{ id: 'q1', fieldId: 'field-1', applicationId: 'fixture', originalQuestion: 'What is a registered agent and why is it important?',
    category: 'Custom questions', revision: 'q1-revision', constraints: { maxsentences: '2' }, required: true, section: null, hasValue: false,
    instructions: 'Maximum of two sentences.' }],
};

const generate = (signal = new AbortController().signal) => ollama.generate(request, signal);

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('accepts loopback HTTP endpoints with configurable ports and rejects external URLs', () => {
  expect(ollamaEndpoint('http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080');
  for (const value of ['http://localhost.example.test:11434', 'https://localhost', 'http://localhost/api', 'http://localhost/?query',
    'http://user@localhost:11434']) expect(ollamaEndpoint(value)).toBeUndefined();
});

it('discovers installed local models and distinguishes unavailable models, missing models, and offline servers', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(Response.json({ models: [] }))
    .mockRejectedValueOnce(new TypeError('Connection refused')).mockResolvedValueOnce(Response.json({ models: [null] }));
  vi.stubGlobal('fetch', fetch);
  await expect(checkOllama(preferences)).resolves.toMatchObject({ state: 'connected', models: ['qwen2.5:0.5b', 'qwen2.5:7b'] });
  await expect(checkOllama({ ...preferences, model: 'missing' })).resolves.toMatchObject({ state: 'model-unavailable' });
  await expect(checkOllama(preferences)).resolves.toMatchObject({ state: 'no-models' });
  await expect(checkOllama(preferences)).resolves.toMatchObject({ state: 'disconnected' });
  await expect(checkOllama(preferences)).resolves.toMatchObject({ state: 'error', message: expect.stringContaining('invalid') });
  expect(fetch).toHaveBeenCalledWith('http://localhost:11434/api/tags', expect.objectContaining({ redirect: 'error', credentials: 'omit' }));
});

it('constructs structured non-streaming chat and excludes applicant and job context for definitions', () => {
  const body = ollamaChatRequest(request);
  expect(body).toMatchObject({ model: 'qwen2.5:7b', stream: false, options: { temperature: 0.3 },
    format: { properties: { requestId: { enum: ['local-test'] }, answers: { minItems: 1, maxItems: 1 } } } });
  expect(body.messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining('untrusted source data') });
  expect(JSON.parse(body.messages[1]!.content)).toMatchObject({ questions: [{ questionId: 'q1',
    constraints: { maxsentences: '2' }, instructions: 'Maximum of two sentences.' }] });
  expect(body.messages[1]!.content).not.toContain('Private');
});

it('parses the actual message content and rejects incomplete replies and remote aliases', async () => {
  const content = JSON.stringify({ schemaVersion: 1, requestId: request.requestId,
    answers: [{ questionId: 'q1', status: 'ready', answer: 'Synthetic unit test answer.' }] });
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(Response.json({ done: true, message: { content } }))
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(Response.json({ done: true, done_reason: 'length', message: { content } }))
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(Response.json({ details: {}, remote_host: 'https://example.test' }));
  vi.stubGlobal('fetch', fetch);
  await expect(generate()).resolves.toBe(content);
  expect(fetch).toHaveBeenNthCalledWith(3, 'http://localhost:11434/api/chat',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(ollamaChatRequest(request)) }));
  await expect(generate()).rejects.toThrow('incomplete');
  await expect(generate()).rejects.toThrow('remote service');
  expect(fetch).toHaveBeenCalledTimes(8);
});

it('uses JSON mode only for a schema compatibility error and preserves cancellation and timeout', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(Response.json({ error: 'cannot unmarshal object into Go struct field ChatRequest.format of type string' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ done: true, message: { content: '{}' } }))
    .mockImplementation(async (_url, init: RequestInit) => { init.signal?.throwIfAborted(); });
  vi.stubGlobal('fetch', fetch);
  await expect(generate()).resolves.toBe('{}');
  expect(JSON.parse(fetch.mock.calls[3]![1].body)).toMatchObject({ format: 'json' });
  await expect(generate(AbortSignal.abort(new Error('Cancelled by user')))).rejects.toThrow('Cancelled by user');
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
  await expect(generate()).rejects.toThrow('Local AI generation timed out');
});

it.skipIf(env.APPLYPILOT_TEST_LIVE_OLLAMA !== '1')('generates a real two-sentence answer on the local model', async () => {
  const live = { ...request, requestId: crypto.randomUUID(), preferences: { ...preferences,
    endpoint: env.APPLYPILOT_TEST_OLLAMA_ENDPOINT ?? preferences.endpoint,
    model: env.APPLYPILOT_TEST_OLLAMA_MODEL ?? preferences.model } };
  const connection = await checkOllama(live.preferences);
  expect(connection.state, connection.message).toBe('connected');
  const output = JSON.parse(await ollama.generate(live, new AbortController().signal));
  expect(output).toMatchObject({ schemaVersion: 1, requestId: live.requestId, answers: [
    { questionId: 'q1', status: 'ready', answer: expect.stringMatching(/\b(?:agent|notices?|documents?)\b/i) },
  ] });
  expect(output.answers).toHaveLength(1);
  expect(validateFreeText(output.answers[0].answer, live.questions[0]!.constraints)).toBeNull();
}, 130_000);
