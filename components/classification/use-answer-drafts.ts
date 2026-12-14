import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import type { AnswerOverride } from '../../models/classification';
import { answerDraftPrefix, removeLegacyDrafts } from '../../lib/storage/answer-draft-migration';

export interface AnswerDraft { field: string; override: AnswerOverride; approval?: string }
type Drafts = Record<string, AnswerDraft>;
type StoredDrafts = { scope?: string; drafts?: Drafts };

export function useAnswerDrafts(tabId: number, scope: string, profileId: string | undefined) {
  const legacyKey = answerDraftPrefix + tabId;
  const key = legacyKey + '.' + (profileId ?? 'none');
  const [drafts, setDrafts] = useState<Drafts>({});
  const [storageError, setStorageError] = useState(false);
  const [loadedScope, setLoadedScope] = useState<string>();
  const latest = useRef<Drafts>({});
  const changes = useRef(0);

  useEffect(() => {
    let active = true;
    const revision = changes.current;
    void browser.storage.session.get([key, legacyKey]).then((result) => {
      const saved = removeLegacyDrafts(result[key] ?? result[legacyKey]) as StoredDrafts | undefined;
      if (active && revision === changes.current && saved?.scope === scope && saved.drafts) {
        latest.current = saved.drafts;
        setDrafts(saved.drafts);
      }
      if (active) setLoadedScope(scope);
    }).catch(() => { if (active) setStorageError(true); });
    const onChanged: Parameters<typeof browser.storage.onChanged.addListener>[0] = (updates, area) => {
      if (area !== 'session' || !updates[key]) return;
      const saved = updates[key].newValue as StoredDrafts | undefined;
      if (saved?.scope === scope && saved.drafts) {
        const previous = (updates[key].oldValue as StoredDrafts | undefined)?.drafts;
        const background = Object.fromEntries(Object.entries(saved.drafts).filter(([id, draft]) => {
          const proposal = draft.override.proposal;
          return proposal && ['OLLAMA_LOCAL', 'Codex Local', 'OpenAI API'].includes(proposal.provider?.id ?? '') && !draft.approval &&
            previous?.[id]?.override.proposal?.id !== proposal.id && latest.current[id]?.override.source !== 'override';
        }));
        if (!Object.keys(background).length) return;
        changes.current++;
        latest.current = { ...latest.current, ...background };
        setDrafts(latest.current);
      }
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => { active = false; browser.storage.onChanged.removeListener(onChanged); };
  }, [key, legacyKey, scope]);

  function patchDrafts(existing: Drafts, patch: Record<string, AnswerDraft | null>, keepManual: boolean) {
    const next = { ...existing };
    for (const [id, draft] of Object.entries(patch)) {
      if (keepManual && existing[id]?.override.source === 'override') continue;
      if (draft) next[id] = draft;
      else delete next[id];
    }
    return next;
  }

  async function updateMany(patch: Record<string, AnswerDraft | null>, persist: boolean, keepManual = false): Promise<boolean> {
    changes.current++;
    const next = patchDrafts(latest.current, patch, keepManual);
    latest.current = next;
    setDrafts(next);
    if (!persist) return true;
    try {
      await navigator.locks.request(key, async () => {
        const storedKeys = await browser.storage.session.get([key, legacyKey]);
        const stored = removeLegacyDrafts(storedKeys[key] ?? storedKeys[legacyKey]) as StoredDrafts | undefined;
        const existing = stored?.scope === scope ? stored.drafts ?? {} : {};
        await browser.storage.session.set({ [key]: { scope, drafts: patchDrafts(existing, patch, keepManual) } });
      });
      return true;
    } catch {
      setStorageError(true);
      return false;
    }
  }

  return { drafts, updateMany, storageError, loaded: loadedScope === scope };
}
