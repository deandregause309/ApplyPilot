import { afterEach, expect, it, vi } from 'vitest';
import type { GenerationRequest } from '../../core/ai/AnswerGeneration';
import { generateWithOpenAI, openAIRequest, readOpenAIResponse } from '../../core/ai/OpenAI';
import { defaultGenerationPreferences } from '../../models/ai';

const request: GenerationRequest = {
  schemaVersion: 1, requestId: 'fixture-request', scope: { tabId: 2, applicationId: 'fixture', profileId: 'fixture', profileRevision: 'revision' },
  preferences: { ...defaultGenerationPreferences, provider: 'OPENAI_API', model: 'gpt-5-mini', includeJobDescription: false },
  applicant: { professionalTitle: 'Engineer', company: '', yearsOfExperience: 2, portfolioLinks: [] },
  job: { title: 'Engineer', company: 'Fixture company', location: null, description: 'Excluded description', responsibilities: null,
    requiredQualifications: null, preferredQualifications: null, companyDescription: null, applicationUrl: null, platform: 'ashby' },
  questions: [{ id: 'q1', fieldId: 'field', category: 'Custom questions', originalQuestion: 'Why this team?',
    required: true, constraints: { maxlength: '80' }, revision: 'field-revision', applicationId: 'fixture', section: null, hasValue: false }],
};

const syntheticReply = {
  schemaVersion: 1, requestId: request.requestId, answers: [{ questionId: 'q1', status: 'ready', answer: 'A synthetic answer.' }],
};

afterEach(() => vi.unstubAllGlobals());

it('builds a strict Responses request with a separate instruction channel and honors context preferences', () => {
  const body = openAIRequest(request);
  expect(body).toMatchObject({ model: 'gpt-5-mini', store: false, text: { format: { strict: true, type: 'json_schema' } } });
  expect(body.instructions).toContain('untrusted source data');
  expect(JSON.parse(body.input)).toMatchObject({ requestId: request.requestId, questions: [{ questionId: 'q1', constraints: { maxlength: '80' } }] });
  expect(body.input).not.toContain('Excluded description');
});

it('retrieves structured text from a synthetic Responses envelope without exposing its auth key in the body', async () => {
  const key = 'sk-synthetic_fixture_key_only';
  const syntheticText = JSON.stringify(syntheticReply);
  const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'completed', output: [
    { type: 'reasoning' }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: syntheticText }] },
  ] }));
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  expect(await generateWithOpenAI(request, key, signal)).toBe(syntheticText);
  expect(fetch).toHaveBeenCalledWith('https://api.openai.com/v1/responses', expect.objectContaining({
    method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
  }));
  expect(fetch.mock.calls[0]?.[1]?.body).not.toContain(key);
});

it('handles refused, incomplete, unavailable, rate-limited, and cancelled requests', async () => {
  expect(() => readOpenAIResponse({ status: 'incomplete' })).toThrow(/incomplete/);
  expect(() => readOpenAIResponse({ status: 'completed', output: [
    { type: 'message', role: 'assistant', content: [{ type: 'refusal' }] },
  ] })).toThrow(/declined/);
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: { code: 'insufficient_quota', message: 'private diagnostic' } }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }))
    .mockRejectedValueOnce(new TypeError('network diagnostic'));
  vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  const generate = () => generateWithOpenAI(request, 'test-key', controller.signal);
  await expect(generate()).rejects.toThrow(/insufficient quota/);
  await expect(generate()).rejects.toThrow(/rejected access/);
  await expect(generate()).rejects.toThrow(/rate limited/);
  await expect(generate()).rejects.toThrow(/Could not reach/);
  controller.abort();
  await expect(generate()).rejects.toMatchObject({ name: 'AbortError' });
});
