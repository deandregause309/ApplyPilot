import { browser } from 'wxt/browser';
import { sameApplicationResumeScope, type ApplicationResume, type ApplicationResumeScope, type ResumeAssociations } from '../../models/application-resume';
import { readResumeAssociations, resumeAssociationKey } from './resume-associations';

const prefix = 'application.resume.v1.';
const keyFor = (tabId: number) => prefix + tabId;
type TabResumes = { attachment?: ApplicationResume; fallback?: ApplicationResume;
  jobDescription?: { scope: ApplicationResumeScope; text: string; revision: string } };

export async function readTabResumes(tabId: number): Promise<TabResumes> {
  const key = keyFor(tabId);
  return (await browser.storage.session.get(key))[key] as TabResumes | undefined ?? {};
}

export async function updateTabResumes<T>(tabId: number, update: (state: TabResumes) =>
  { next: TabResumes; result: T } | undefined): Promise<T | undefined> {
  const key = keyFor(tabId);
  return navigator.locks.request(key, async () => {
    const change = update(await readTabResumes(tabId));
    if (!change) return;
    await browser.storage.session.set({ [key]: change.next });
    return change.result;
  });
}

export type ApplicationResumes = TabResumes & { associations?: ResumeAssociations };

export async function readApplicationResumes(scope: ApplicationResumeScope): Promise<ApplicationResumes> {
  const [{ attachment, fallback, jobDescription }, associations] = await Promise.all([
    readTabResumes(scope.tabId), readResumeAssociations(scope),
  ]);
  const samePage = attachment && sameApplicationResumeScope({ ...attachment.scope, profileId: scope.profileId }, scope);
  return {
    associations,
    attachment: samePage && attachment.scope.profileId === scope.profileId ? attachment :
      samePage && attachment.status !== 'removed' ? { scope, source: 'ATTACHED', revision: attachment.revision, status: 'unavailable',
        capturedAt: attachment.capturedAt, message: 'Select this applicant’s resume for this application.' } as ApplicationResume : undefined,
    fallback: fallback && sameApplicationResumeScope(fallback.scope, scope) ? fallback : undefined,
    jobDescription: jobDescription && sameApplicationResumeScope(jobDescription.scope, scope) ? jobDescription : undefined,
  };
}

export function watchApplicationResumes(scope: ApplicationResumeScope, notify: () => void) {
  const associationKey = resumeAssociationKey(scope);
  const listener: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area === 'session' && keyFor(scope.tabId) in changes || area === 'local' && associationKey && associationKey in changes) notify();
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

export function watchResumeReplacements(notify: (tabId: number, attachmentChanged: boolean, fallbackChanged: boolean, jobChanged: boolean) => void) {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    for (const [key, change] of Object.entries(changes)) {
      if (!key.startsWith(prefix)) continue;
      const old = change.oldValue as TabResumes | undefined;
      const next = change.newValue as TabResumes | undefined;
      const attachmentChanged = old?.attachment?.revision !== next?.attachment?.revision;
      const fallbackChanged = old?.fallback?.revision !== next?.fallback?.revision;
      const jobChanged = old?.jobDescription?.revision !== next?.jobDescription?.revision;
      if (attachmentChanged || fallbackChanged || jobChanged) {
        notify(Number(key.slice(prefix.length)), attachmentChanged, fallbackChanged, jobChanged);
      }
    }
  });
}

export async function removeApplicationResumes(tabId: number) {
  const key = keyFor(tabId);
  await navigator.locks.request(key, () => browser.storage.session.remove(key));
}

export async function removeOtherPageResumes(tabId: number, pageUrl: string) {
  await updateTabResumes(tabId, (state) => {
    const attachment = state.attachment?.scope.pageUrl === pageUrl ? state.attachment : undefined;
    const fallback = state.fallback?.scope.pageUrl === pageUrl ? state.fallback : undefined;
    const jobDescription = state.jobDescription?.scope.pageUrl === pageUrl ? state.jobDescription : undefined;
    if (attachment !== state.attachment || fallback !== state.fallback || jobDescription !== state.jobDescription) {
      return { next: { attachment, fallback, jobDescription }, result: true };
    }
  });
}
