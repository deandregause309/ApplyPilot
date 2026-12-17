import { afterEach, describe, expect, it, vi } from 'vitest';
import { generalKnowledgeQuestion, missingIncidentFacts, supportsRequestedExperience, unsupportedEmployer, usesApplicantVoice } from '../../core/ai/BackgroundDraftPolicy';
import { codexBridge } from '../../core/ai/CodexLocal';
import { decodeGenerationPreferences } from '../../lib/storage/ai';
import { defaultOllamaModel, migrateOllamaModel } from '../../models/ai';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('automatic local AI drafts', () => {
  const definition = { category: 'Custom questions', originalQuestion: 'What is a registered agent and why is it important?' };

  it('migrates legacy providers and enables automatic autofill while preserving language choices', () => {
    expect(decodeGenerationPreferences(undefined)).toMatchObject({
      provider: 'OLLAMA_LOCAL', model: defaultOllamaModel, endpoint: 'http://localhost:11434',
    });
    expect(decodeGenerationPreferences({ provider: 'CHATGPT_ASSISTED' }).provider).toBe('OLLAMA_LOCAL');
    expect(decodeGenerationPreferences({ provider: 'OPENAI_API', model: 'gpt-5-mini', autoFillDrafts: false, language: 'French' })).toMatchObject({
      provider: 'OLLAMA_LOCAL', model: defaultOllamaModel, autoFillDrafts: true, textareaMode: 'ALL_TEXTAREAS', language: 'French',
    });
  });

  it('upgrades the former model in settings and queue snapshots while preserving other selections', () => {
    const legacy = { provider: 'OLLAMA_LOCAL', model: 'qwen2.5:7b', endpoint: 'http://127.0.0.1:11435',
      textareaMode: 'REQUIRED_ONLY', timeoutSeconds: 180, includeResume: false, language: 'French' } as const;
    const migrated = migrateOllamaModel(legacy);
    expect(migrated).toEqual({ ...legacy, model: defaultOllamaModel, ollamaModelMigrated: true });
    expect(migrateOllamaModel(migrated)).toBe(migrated);
    expect(decodeGenerationPreferences(legacy)).toMatchObject(migrated);
    const alternative = { ...legacy, model: 'gemma3:4b' };
    expect(migrateOllamaModel(alternative)).toBe(alternative);
    expect(decodeGenerationPreferences(alternative).model).toBe(alternative.model);
    expect(decodeGenerationPreferences({ ...legacy, ollamaModelMigrated: true }).model).toBe(legacy.model);
  });

  it('preserves the applicant’s Required only textarea setting', () => {
    expect(decodeGenerationPreferences({ provider: 'OLLAMA_LOCAL', textareaMode: 'REQUIRED_ONLY' }).textareaMode).toBe('REQUIRED_ONLY');
  });

  it('recognizes a general definition without an applicant claim', () => {
    expect(generalKnowledgeQuestion(definition)).toBe(true);
    expect(usesApplicantVoice('A registered agent receives official notices for a business.')).toBe(false);
  });

  it('distinguishes questions and answers that reference the applicant', () => {
    expect(usesApplicantVoice('The applicant has extensive compliance experience.')).toBe(true);
    expect(generalKnowledgeQuestion({ ...definition, originalQuestion: 'What is your experience?' })).toBe(false);
    expect(generalKnowledgeQuestion({ ...definition, category: 'Project experience' })).toBe(false);
  });

  it('keeps a prior role’s dates from counting toward a different technology', () => {
    const question = 'Describe your 3+ years of professional Go experience.';
    expect(supportsRequestedExperience(question, ['React Engineer (2019–2024)\n\n2025–2026: Go migration'])).toBe(false);
    expect(supportsRequestedExperience(question, ['Delivered a React dashboard from 2019 to 2024.\n\nGo prototype'])).toBe(false);
    expect(supportsRequestedExperience(question, ['Backend Engineer (2019–2024)\n\nDelivered a production Go service.'])).toBe(false);
    expect(supportsRequestedExperience(question, ['From 2019 to 2024 I worked at Example Corp, where I delivered a production Go service.'])).toBe(false);
    expect(supportsRequestedExperience(question, ['From 2019 to 2024 I maintained a production Go service.'])).toBe(true);
  });

  it('rejects an employer absent from the cited evidence', () => {
    expect(unsupportedEmployer('At Example Technologies, I led a review.', ['At Harborline Systems I led a review.'])).toBe('At Example Technologies');
    expect(unsupportedEmployer('At Harborline Systems I led a review.', ['At Harborline Systems I led a review.'])).toBeUndefined();
  });

  it('asks for a documented incident, cause and fix instead of extrapolating from generic experience', () => {
    const question = 'Tell us about an incident you led the review for. What was the root cause, and what systemic fix came out of it?';
    expect(missingIncidentFacts(question, ['Maintained deployment pipelines.'])).toMatch(/incident whose review you led/);
    expect(missingIncidentFacts(question, ['Led an outage review.'])).toMatch(/root cause/);
    expect(missingIncidentFacts(question, ['Led an outage review caused by a retry loop.'])).toMatch(/systemic fix/);
    expect(missingIncidentFacts(question, ['Led an outage review. The root cause was an unbounded retry loop. Fixed it by capping retries.'])).toBeUndefined();
  });
});

describe('Codex bridge client', () => {
  it('sends cancellation to the fixed loopback URL and reports a bad pairing', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetcher);
    const command = { action: 'cancel', requestId: 'fixture-request' };
    await expect(codexBridge('fixture-token', command)).rejects.toThrow('pairing failed');
    expect(fetcher).toHaveBeenCalledWith('http://127.0.0.1:37641/v1', expect.objectContaining({
      method: 'POST', credentials: 'omit', redirect: 'error', body: JSON.stringify(command),
    }));
  });

  it('distinguishes a bridge timeout from caller cancellation', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => { init.signal?.throwIfAborted(); return new Response('{}'); }));
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    await expect(codexBridge('fixture-token', { action: 'status' })).rejects.toThrow('timed out');
    const cancelled = AbortSignal.abort(new Error('cancelled by applicant'));
    await expect(codexBridge('fixture-token', { action: 'status' }, cancelled)).rejects.toThrow('cancelled by applicant');
  });
});
