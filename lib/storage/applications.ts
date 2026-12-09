import { browser } from 'wxt/browser';
import { classifyDuplicate, createDiscoveredApplication, addEvent, transition } from '../../core/applications/status';
import { defaultTrackingPreferences, historyRanges, type ApplicationRecord, type TrackedJob, type TrackingPreferences } from '../../models/application';

const databaseName = 'applypilot-applications';
const channelName = 'applypilot-applications-changed';
const preferencesKey = 'preferences.applications.v1';
let database: Promise<IDBDatabase> | undefined;

function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 2);
    let blocked = false;
    request.onupgradeneeded = (event) => {
      if (blocked) { request.transaction?.abort(); return; }
      const records = event.oldVersion === 0 ? request.result.createObjectStore('applications', { keyPath: 'id' }) :
        request.transaction!.objectStore('applications');
      if (event.oldVersion === 0) {
        records.createIndex('identity', ['profileId', 'identity.key'], { unique: true });
        records.createIndex('profile', 'profileId');
      }
      records.createIndex('followUp', 'followUp.at');
      records.createIndex('updated', 'updatedAt');
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); database = undefined; };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => { blocked = true; reject(new Error('Close other ApplyPilot panels and try again.')); };
  }).catch((error: unknown) => { database = undefined; throw error; });
  return database;
}

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>) {
  const tx = (await open()).transaction('applications', mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Application storage was interrupted.'));
  });
  try {
    const value = await run(tx.objectStore('applications'));
    await done;
    return value;
  } catch (error) {
    try { tx.abort(); } catch { /* The transaction already finished. */ }
    await done.catch(() => {});
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new Error('Local history storage is full. Export and remove older applications before retrying.', { cause: error });
    }
    throw error;
  }
}

function announce() {
  const channel = new BroadcastChannel(channelName);
  channel.postMessage('changed');
  channel.close();
}

export function subscribeApplications(listener: () => void) {
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = listener;
  return () => channel.close();
}

export async function readTrackingPreferences(): Promise<TrackingPreferences> {
  const value: unknown = (await browser.storage.local.get(preferencesKey))[preferencesKey];
  const settings = { ...defaultTrackingPreferences };
  if (!value || typeof value !== 'object') return settings;
  const stored = value as Record<string, unknown>;
  for (const key of ['discovery', 'duplicates', 'confirmation', 'reminders', 'snapshots', 'events'] as const) {
    if (typeof stored[key] === 'boolean') settings[key] = stored[key];
  }
  const range = historyRanges.find((item) => item !== 'Custom' && item === stored.range);
  if (range && range !== 'Custom') settings.range = range;
  if (typeof stored.retentionDays === 'number' && [0, 90, 365, 730].includes(stored.retentionDays)) settings.retentionDays = stored.retentionDays;
  return settings;
}

export async function saveTrackingPreferences(patch: Partial<TrackingPreferences>) {
  return navigator.locks.request(preferencesKey, async () => {
    const next = { ...await readTrackingPreferences(), ...patch };
    await browser.storage.local.set({ [preferencesKey]: next });
    return next;
  });
}

export function subscribeTrackingPreferences(listener: () => void) {
  const onChange: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, preferencesKey)) listener();
  };
  browser.storage.onChanged.addListener(onChange);
  return () => browser.storage.onChanged.removeListener(onChange);
}

const matching = (store: IDBObjectStore, profileId: string, key: string) =>
  result<ApplicationRecord | undefined>(store.index('identity').get([profileId, key]));

export const applicationRepository = {
  list(profileId?: string) {
    return transaction<ApplicationRecord[]>('readonly', (store) => result(profileId ? store.index('profile').getAll(profileId) : store.getAll()));
  },
  read(id: string) {
    return transaction<ApplicationRecord | undefined>('readonly', (store) => result(store.get(id)));
  },
  find(profileId: string, key: string) {
    return transaction('readonly', (store) => matching(store, profileId, key));
  },
  dueFollowUps(now: number) {
    return transaction<ApplicationRecord[]>('readonly', (store) =>
      result(store.index('followUp').getAll(IDBKeyRange.upperBound(now))));
  },
  async duplicates(job: TrackedJob, profileId: string) {
    return (await this.list(profileId)).flatMap((record) => {
      const kind = classifyDuplicate(record, job, profileId);
      return kind === 'different' ? [] : [{ record, kind }];
    });
  },
  async discover(job: TrackedJob, profileId: string, preferences: TrackingPreferences, options: { force?: boolean; visit?: boolean; pageId?: string } = {}) {
    const saved = await transaction('readwrite', async (store) => {
      const current = await matching(store, profileId, job.identity.key);
      if (!options.force && !preferences.discovery) return current ? { record: current, changed: false } : undefined;
      if (!options.visit && current) return { record: current, changed: false };
      const at = Date.now();
      const record = current ?? createDiscoveredApplication(job, profileId, preferences.snapshots, at);
      let changed = !current;
      for (const key of ['company', 'title', 'location', 'employmentType', 'workplaceType', 'jobUrl', 'applicationUrl'] as const) {
        if (job[key] && record[key] !== job[key]) { record[key] = job[key]; changed = true; }
      }
      if (preferences.snapshots && job.snapshot && Object.entries(job.snapshot).some(([key, value]) =>
        record.snapshot?.[key as keyof typeof job.snapshot] !== value)) {
        record.snapshot = { ...record.snapshot, ...job.snapshot };
        changed = true;
      }
      if (!current) addEvent(record, { id: 'discovered', at, source: 'scanner', type: 'APPLICATION_DISCOVERED' }, preferences.events);
      const visitId = options.pageId ? `visit:${options.pageId}` : undefined;
      if (options.visit && (!visitId || !record.recentVisits?.includes(visitId))) {
        record.visitedAt = at;
        if (visitId) record.recentVisits = [...(record.recentVisits ?? []), visitId].slice(-32);
        changed = true;
        addEvent(record, { id: visitId ?? crypto.randomUUID(), at, source: 'scanner', type: 'APPLICATION_VISITED' }, preferences.events);
        addEvent(record, { id: `scan:${options.pageId ?? at}`, at, source: 'scanner', type: 'SCAN_COMPLETED' }, preferences.events);
      }
      if (changed) {
        record.updatedAt = at;
        await result(store.put(record));
      }
      return { record, changed };
    });
    if (saved?.changed) announce();
    return saved?.record;
  },
  async update(id: string, edit: (record: ApplicationRecord, preferences: TrackingPreferences) => boolean | void) {
    const preferences = await readTrackingPreferences();
    const saved = await transaction('readwrite', async (store) => {
      const record: ApplicationRecord | undefined = await result(store.get(id));
      if (!record || edit(record, preferences) === false) return;
      record.updatedAt = Date.now();
      await result(store.put(record));
      return record;
    });
    if (saved) announce();
    return saved;
  },
  async import(records: ApplicationRecord[]) {
    const added = await transaction('readwrite', async (store) => {
      let count = 0;
      for (const record of records) {
        if (await result(store.getKey(record.id)) !== undefined || await matching(store, record.profileId, record.identity.key)) continue;
        await result(store.add(record));
        count++;
      }
      return count;
    });
    if (added) announce();
    return { added, skipped: records.length - added };
  },
  async remove(ids?: readonly string[]) {
    await navigator.locks.request('applypilot-follow-ups', () => transaction('readwrite', async (store) => {
      if (ids) await Promise.all(ids.map((id) => result(store.delete(id))));
      else await result(store.clear());
    }));
    announce();
  },
  async removeExpired(retentionDays: number, now = Date.now()) {
    if (!retentionDays) return;
    const count = await transaction('readwrite', async (store) => {
      const cutoff = now - retentionDays * 86_400_000;
      const rows: ApplicationRecord[] = await result(store.index('updated').getAll(IDBKeyRange.upperBound(cutoff, true)));
      const expired = rows.filter((item) => !item.followUp);
      await Promise.all(expired.map(({ id }) => result(store.delete(id))));
      return expired.length;
    });
    if (count) announce();
  },
  async excludeIdentity(id: string, expectedKey: string) {
    return this.update(id, (record, preferences) => {
      if (record.identity.key !== expectedKey) return false;
      record.excludedIdentity = expectedKey;
      record.identity.key = `excluded:${record.id}`;
      addEvent(record, { id: crypto.randomUUID(), at: Date.now(), source: 'user', type: 'IDENTITY_EXCLUDED' }, preferences.events);
    });
  },
  async setStatus(id: string, status: ApplicationRecord['status'], submittedAt?: number) {
    return navigator.locks.request(`application-reminder:${id}`, () => this.update(id, (record, preferences) => {
      transition(record, status, 'user', Date.now(), preferences.events, submittedAt);
      if (status === 'ARCHIVED') delete record.followUp;
    }));
  },
};
