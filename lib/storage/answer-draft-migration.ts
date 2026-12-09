function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export const answerDraftPrefix = 'application.answer-drafts.';

export function removeLegacyDrafts(raw: unknown) {
  if (!isRecord(raw) || !isRecord(raw.drafts)) return raw;
  const genuine = Object.entries(raw.drafts).filter(([, draft]) => {
    if (!isRecord(draft) || !isRecord(draft.override)) return true;
    const { source, answer, proposal } = draft.override;
    const provider = isRecord(proposal) && isRecord(proposal.provider) ? proposal.provider.id : undefined;
    // Phase 8.3 generated proposals in memory. Discard legacy records only when they carry its explicit source or marker.
    return source !== 'mock' && source !== 'MOCK' && provider !== 'mock' &&
      !(typeof answer === 'string' && /^\[MOCK TEST ANSWER \d+\](?:\s|$)/.test(answer));
  });
  return genuine.length === Object.keys(raw.drafts).length ? raw : { ...raw, drafts: Object.fromEntries(genuine) };
}
