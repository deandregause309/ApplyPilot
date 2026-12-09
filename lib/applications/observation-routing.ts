import { browser } from 'wxt/browser';
import { trackedJob, identifyJob, normalizeApplicationUrl } from '../../core/applications/identity';
import { transition } from '../../core/applications/status';
import { isScanState } from '../messaging/scanner';
import { applicationRepository, readTrackingPreferences } from '../storage/applications';
import { profileRepository } from '../storage/profiles';

type Sender = Parameters<Parameters<typeof browser.runtime.onMessage.addListener>[0]>[1];
const prefix = 'application-observation.';
const attemptLifetime = 5 * 60_000;
interface Binding { documentId: string; pageId: string; url: string; identity: string; applicationId: string; profileId: string }
interface Observation { binding?: Binding; pending?: Binding & { at: number } }

function matchesPending(pending: NonNullable<Observation['pending']>, url: string, documentId: string) {
  if (Date.now() - pending.at > attemptLifetime) return false;
  if (pending.documentId === documentId && pending.url === url) return true;
  const identity = identifyJob(url);
  return Boolean(identity && identity.platform !== 'generic' && identity.key === pending.identity &&
    new URL(pending.url).origin === new URL(url).origin);
}

export function isObservation(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && 'type' in value && value.type === 'applypilot/application-observation';
}

export async function routeObservation(message: Record<string, unknown>, sender: Sender) {
  const url = normalizeApplicationUrl(sender.url);
  const { tab, documentId, frameId } = sender;
  if (sender.id !== browser.runtime.id || frameId !== 0 || tab?.id === undefined || !documentId || !url ||
    sender.documentLifecycle && sender.documentLifecycle !== 'active' || typeof message.pageId !== 'string' ||
    !/^[\da-f-]{36}$/i.test(message.pageId)) return false;
  const action = message.action;
  if (action !== 'enabled' && action !== 'detected' && action !== 'attempt' && action !== 'confirmed') return false;
  const key = prefix + tab.id;
  const pageId = message.pageId;
  return navigator.locks.request(key, async () => {
    const preferences = await readTrackingPreferences();
    if (!preferences.discovery && !preferences.confirmation && action !== 'enabled') return false;
    const observation = (await browser.storage.session.get(key))[key] as Observation | undefined ?? {};
    if (action === 'enabled') {
      const identity = !preferences.discovery && preferences.confirmation ? identifyJob(url) : undefined;
      const profileId = identity && (await profileRepository.read()).activeProfileId;
      const known = profileId && identity && await applicationRepository.find(profileId, identity.key);
      return { discovery: preferences.discovery, confirmation: preferences.confirmation,
        known: Boolean(known), pending: preferences.confirmation && Boolean(observation.pending && matchesPending(observation.pending, url, documentId)) };
    }
    if (action === 'detected') {
      const state: unknown = { pageId, auto: true, latest: message.latest };
      if (!isScanState(state) || !state.latest) return false;
      const job = trackedJob(state.latest, url, preferences.snapshots);
      const { activeProfileId } = await profileRepository.read();
      if (!job || !activeProfileId) return false;
      const application = await applicationRepository.discover(job, activeProfileId, preferences, { visit: true, pageId });
      if (!application || !preferences.confirmation) return Boolean(application);
      observation.binding = { documentId, pageId, url, applicationId: application.id, identity: job.identity.key, profileId: activeProfileId };
    } else if (action === 'attempt' && preferences.confirmation) {
      const binding = observation.binding;
      const { activeProfileId } = await profileRepository.read();
      if (!binding || binding.documentId !== documentId || binding.pageId !== pageId || binding.url !== url ||
        binding.profileId !== activeProfileId) return false;
      const at = Date.now();
      const record = await applicationRepository.update(binding.applicationId, (item, settings) => {
        if (!settings.confirmation || item.profileId !== binding.profileId || item.identity.key !== binding.identity ||
          item.status === 'ARCHIVED' || item.submittedAt !== undefined) return false;
        transition(item, 'SUBMISSION_UNCONFIRMED', 'website', at, settings.events);
      });
      if (!record) return false;
      observation.pending = { ...binding, at };
    } else if (action === 'confirmed' && preferences.confirmation) {
      const pending = observation.pending;
      if (!pending || !matchesPending(pending, url, documentId)) return false;
      await applicationRepository.update(pending.applicationId, (record, settings) => {
        if (!settings.confirmation || record.profileId !== pending.profileId || record.identity.key !== pending.identity ||
          record.status !== 'SUBMISSION_UNCONFIRMED') return false;
        transition(record, 'APPLIED', 'website', Date.now(), settings.events);
      });
      delete observation.pending;
    } else return false;
    await browser.storage.session.set({ [key]: observation });
    return true;
  });
}

export function removeObservation(tabId: number) {
  const key = prefix + tabId;
  return navigator.locks.request(key, () => browser.storage.session.remove(key));
}
