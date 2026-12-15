import { browser } from 'wxt/browser';
import type { ApplicationResumeScope, ResumeAssociation, ResumeAssociations } from '../../models/application-resume';

const prefix = 'application.resume-association.v1.';
export const resumeAssociationKey = ({ identity, profileId }: ApplicationResumeScope) =>
  identity && prefix + JSON.stringify([profileId, identity.key]);

export async function readResumeAssociations(scope: ApplicationResumeScope): Promise<ResumeAssociations> {
  const key = resumeAssociationKey(scope);
  return key ? (await browser.storage.local.get(key))[key] as ResumeAssociations | undefined ?? {} : {};
}

export function updateResumeAssociation(scope: ApplicationResumeScope, slot: keyof ResumeAssociations,
  update: (current: ResumeAssociation | undefined) => ResumeAssociation | null | undefined) {
  const key = resumeAssociationKey(scope);
  if (!key) throw new Error('Scan this application before choosing a resume.');
  return navigator.locks.request(key, async () => {
    const associations = await readResumeAssociations(scope);
    const next = update(associations[slot]);
    if (next === undefined) return;
    if (next) associations[slot] = next;
    else delete associations[slot];
    if (Object.keys(associations).length) await browser.storage.local.set({ [key]: associations });
    else await browser.storage.local.remove(key);
    return true;
  });
}

export function resumeAssociationRevision(associations: ResumeAssociations = {}) {
  return JSON.stringify([associations.tailored, associations.library, associations.master].map((item) =>
    item && [item.revision, item.status]));
}

export function watchResumeAssociations(notify: (key: string) => void) {
  const listener: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(changes)) if (key.startsWith(prefix)) notify(key);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}
