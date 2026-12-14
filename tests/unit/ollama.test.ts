import { afterEach, expect, it, vi } from 'vitest';
import { env } from 'node:process';
import { checkOllama, generateOllamaBatches, ollama, ollamaChatRequest } from '../../core/ai/Ollama';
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
    .mockResolvedValueOnce(Response.json({ done: false, message: { content } }))
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(Response.json({ details: {}, remote_host: 'https://example.test' }));
  vi.stubGlobal('fetch', fetch);
  await expect(generate()).resolves.toBe(content);
  expect(fetch).toHaveBeenNthCalledWith(3, 'http://localhost:11434/api/chat',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(ollamaChatRequest(request)) }));
  await expect(generate()).rejects.toThrow('incomplete');
  await expect(generate()).rejects.toThrow('remote service');
  expect(fetch).toHaveBeenCalledTimes(8);
});

it('retries a response cut off by the output limit once in JSON mode', async () => {
  const partial = () => Response.json({ done: true, done_reason: 'length', message: { content: '{"answers":[' } });
  const content = JSON.stringify({ schemaVersion: 1, requestId: request.requestId, answers: [
    { questionId: 'q1', status: 'ready', answer: 'A registered agent receives legal notices.' },
  ] });
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(partial()).mockResolvedValueOnce(Response.json({ done: true, message: { content } }))
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(partial()).mockResolvedValueOnce(partial());
  vi.stubGlobal('fetch', fetch);
  await expect(generate()).resolves.toBe(content);
  const retry = JSON.parse(fetch.mock.calls[3]![1].body);
  expect(retry).toMatchObject({ format: 'json', options: { temperature: 0 } });
  expect(retry.messages[1]).toEqual(ollamaChatRequest(request).messages[1]);
  await expect(generate()).rejects.toThrow('output limit');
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

it('processes bounded required batches first and retains their answers after an optional batch fails', async () => {
  const first = request.questions[0]!;
  const required = Array.from({ length: 7 }, (_, index) => ({ ...first, id: `required-${index}` }));
  const optional = { ...first, id: 'optional', required: false };
  const calls: string[][] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const input = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    calls.push(input.questions.map(({ questionId }: { questionId: string }) => questionId));
    if (!input.questions[0].required) return Response.json({}, { status: 500 });
    return Response.json({ done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
      answers: input.questions.map(({ questionId }: { questionId: string }) => ({ questionId, status: 'ready', answer: 'A definition.' })),
    }) } });
  }));
  const progress = vi.fn<(processed: number) => Promise<void>>().mockResolvedValue(undefined);
  const result = await generateOllamaBatches({ ...request, questions: [optional, ...required] }, new AbortController().signal, progress);
  expect(calls).toEqual([required.slice(0, 5).map(({ id }) => id), required.slice(5).map(({ id }) => id), ['optional'], ['optional']]);
  expect(progress.mock.calls).toEqual([[0], [5], [7]]);
  expect(JSON.parse(result.output)).toMatchObject({ requestId: request.requestId, answers: required.map(({ id }) => ({ questionId: id })) });
  expect(result.issues).toMatchObject([{ questionId: optional.id, message: expect.stringContaining('500') }]);
});

it('retries only an omitted question and records its independent retry', async () => {
  const [first] = request.questions;
  const questions = [first!, { ...first!, id: 'q2' }, { ...first!, id: 'q3' }];
  const sent: string[][] = [];
  const record = vi.fn(async () => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const input = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    const ids = input.questions.map(({ questionId }: { questionId: string }) => questionId);
    sent.push(ids);
    const results = sent.length === 1 ? ids.filter((id: string) => id !== 'q2') : ids;
    return Response.json({ done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
      answers: results.map((questionId: string) => ({ questionId, status: 'ready', answer: 'A definition.' })),
    }) } });
  }));
  const result = await generateOllamaBatches({ ...request, questions }, new AbortController().signal, async () => {}, { record });
  expect(sent).toEqual([['q1', 'q2', 'q3'], ['q2']]);
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toHaveLength(3);
  expect(record).toHaveBeenCalledWith({ q1: expect.objectContaining({ attempts: 1, sent: true }),
    q2: expect.objectContaining({ attempts: 2, sent: true }), q3: expect.objectContaining({ attempts: 1, sent: true }) });
});

it('passes a factual correction to the retry and keeps only the supported answer', async () => {
  const prompts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const body = JSON.parse(String(init?.body));
    prompts.push(body.messages[0].content);
    const input = JSON.parse(body.messages[1].content);
    const answer = prompts.length === 1 ? 'Receives legal documents and guarantees immunity.' : 'Receives legal documents.';
    return Response.json({ done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
      answers: [{ questionId: 'q1', status: 'ready', answer }],
    }) } });
  }));
  const result = await generateOllamaBatches(request, new AbortController().signal, async () => {}, {
    validate: (output) => ({ issues: output.includes('guarantees') ?
      [{ code: 'invalid-answer', questionId: 'q1', message: 'Remove the unsupported guarantee.' }] : [] }),
  });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('This is a correction attempt. Remove the unsupported guarantee.');
  expect(JSON.parse(result.output).answers).toEqual([{ questionId: 'q1', status: 'ready', answer: 'Receives legal documents.' }]);
});

it('assembles a repaired answer from exact cited sentences and does not accept free-form repair text', async () => {
  const tailored = { ...request,
    questions: request.questions.map((question) => ({ ...question, originalQuestion: 'Describe a technical project you delivered.' })),
    applicant: { ...request.applicant, documentContext: { sections: [], tailored: true as const }, resumeEvidence: { q1: [{
      id: 'R1', section: 'Projects' as const, concepts: [],
      text: 'I built a sandbox portal. The portal reduced provisioning time from 40 minutes to 10 minutes.',
    }] } },
  };
  let forged = false;
  let dispatchedMessages: unknown;
  const captureEvidence = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const body = JSON.parse(String(init?.body));
    dispatchedMessages = body.messages;
    const input = JSON.parse(body.messages[1].content);
    expect(input.applicantSentences.map(({ id }: { id: string }) => id)).toEqual(['R1.1', 'R1.2', 'S1.1']);
    const answer = forged ? { answer: 'I saved $5 million.', sentences: ['R2.1'] } : { sentences: ['R1.1', 'R1.2'] };
    return Response.json({ done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
      answers: [{ questionId: 'q1', status: 'ready', ...answer }],
    }) } });
  }));
  const repair = () => ollama.generate(tailored, new AbortController().signal, undefined, ['Remove the unsupported measurement.'],
    false, captureEvidence);
  expect(JSON.parse(await repair()).answers).toEqual([{ questionId: 'q1', status: 'ready', evidence: ['R1'],
    answer: 'I built a sandbox portal. The portal reduced provisioning time from 40 minutes to 10 minutes.' }]);
  expect(captureEvidence).toHaveBeenLastCalledWith(expect.objectContaining({ resumeIncluded: true, messages: dispatchedMessages }));
  forged = true;
  expect(JSON.parse(await repair()).answers[0].answer).toBeUndefined();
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
