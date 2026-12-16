import { browser } from 'wxt/browser';
import { queueTransaction } from './documents';

const epochKey = 'application.queue.browser-session';
const channelName = 'applypilot-application-queue';
const retentionMs = 24 * 60 * 60_000;
let epoch: Promise<string> | undefined;

export async function queueEpoch(): Promise<string> {
  epoch ??= navigator.locks.request(epochKey, async () => {
    const stored = (await browser.storage.session.get(epochKey))[epochKey];
    if (typeof stored === 'string') return stored;
    const id = crypto.randomUUID();
    await browser.storage.session.set({ [epochKey]: id });
    return id;
  }).then((id) => id).catch((error: unknown) => { epoch = undefined; throw error; });
  return epoch;
}

export interface QueueRecord<T> {
  key: string;
  epoch: string;
  updatedAt: number;
  value: T;
}

const range = (prefix: string) => IDBKeyRange.bound(prefix, prefix + '\uffff');

export async function readQueueRecord<T>(key: string) {
  const id = await queueEpoch();
  const stored = await queueTransaction('readonly', (store) => store.get(key)) as QueueRecord<T> | undefined;
  return stored && stored.epoch === id ? stored.value : undefined;
}

export async function listQueueRecords<T>(prefix: string) {
  const id = await queueEpoch();
  const records = await queueTransaction('readonly', (store) => store.getAll(range(prefix))) as QueueRecord<T>[];
  return records.filter(({ epoch }) => epoch === id);
}

function announce(key: string) {
  const channel = new BroadcastChannel(channelName);
  channel.postMessage(key);
  channel.close();
}

export async function writeQueueRecord<T>(key: string, value: T) {
  const record: QueueRecord<T> = { key, value, epoch: await queueEpoch(), updatedAt: Date.now() };
  await queueTransaction('readwrite', (store) => store.put(record, key));
  announce(key);
}

export async function deleteQueueRecords(prefix: string) {
  await queueTransaction('readwrite', (store) => store.delete(range(prefix)));
  announce(prefix);
}

export function watchQueueRecords(prefix: string, changed: (key: string) => void) {
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = ({ data }) => {
    if (typeof data === 'string' && (data.startsWith(prefix) || prefix.startsWith(data))) changed(data);
  };
  return () => channel.close();
}

export async function cleanQueueRecords() {
  const id = await queueEpoch();
  const records = await queueTransaction('readonly', (store) => store.getAll()) as QueueRecord<unknown>[];
  const cutoff = Date.now() - retentionMs;
  for (const { key, updatedAt, epoch } of records) {
    if (epoch === id && updatedAt >= cutoff) continue;
    await navigator.locks.request(key, async () => {
      const latest = await queueTransaction('readonly', (store) => store.get(key)) as QueueRecord<unknown> | undefined;
      if (latest && (latest.epoch !== id || latest.updatedAt < cutoff)) await deleteQueueRecords(key);
    });
  }
}
