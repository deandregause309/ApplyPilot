import { afterEach, describe, expect, it, vi } from 'vitest';
import { canFillBackgroundDraft } from '../../core/ai/BackgroundDraftPolicy';
import { codexBridge } from '../../core/ai/CodexLocal';
import { decodeGenerationPreferences } from '../../lib/storage/ai';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('automatic Codex drafts', () => {
  const definition = { category: 'Custom questions', originalQuestion: 'What is a registered agent and why is it important?' };

  it('defaults to Codex for an unconfigured installation and preserves explicit provider choices', () => {
    expect(decodeGenerationPreferences(undefined).provider).toBe('CODEX_LOCAL');
    expect(decodeGenerationPreferences({ provider: 'CHATGPT_ASSISTED' }).provider).toBe('CHATGPT_ASSISTED');
    expect(decodeGenerationPreferences({ provider: 'OPENAI_API', autoFillDrafts: false })).toMatchObject({
      provider: 'OPENAI_API', autoFillDrafts: false,
    });
  });

  it('can fill a general definition without making an applicant claim', () => {
    expect(canFillBackgroundDraft(definition, 'A registered agent receives official notices for a business.')).toBe(true);
  });

  it('routes applicant claims and unfamiliar question types to review', () => {
    expect(canFillBackgroundDraft(definition, 'The applicant has extensive compliance experience.')).toBe(false);
    expect(canFillBackgroundDraft({ ...definition, originalQuestion: 'What is your experience?' }, 'Five years.')).toBe(false);
    expect(canFillBackgroundDraft({ ...definition, category: 'Project experience' }, 'The project launched.')).toBe(false);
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
