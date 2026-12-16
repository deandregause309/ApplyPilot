import { browser } from 'wxt/browser';
import { defaultDocumentPreferences, documentCategories, documentMimes, type ApplicantDocument, type DocumentCategory,
  type DocumentPreferences, type DocumentSelection } from '../../models/document';

const preferencesKey = 'preferences.documents.v1';
const databaseName = 'applypilot-documents';
const channelName = 'applypilot-documents-changed';
type StoredDocument = { id: string; metadata: ApplicantDocument; binary: Blob };
let database: Promise<IDBDatabase> | undefined;

function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 1) {
        const documents = request.result.createObjectStore('documents', { keyPath: 'id' });
        documents.createIndex('duplicate', ['metadata.profileId', 'metadata.category', 'metadata.checksum'], { unique: true });
        request.result.createObjectStore('selections', { keyPath: ['profileId', 'category'] });
      }
      request.result.createObjectStore('applicationQueue');
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); database = undefined; };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close other ApplyPilot panels and try again.'));
  }).catch((error: unknown) => { database = undefined; throw error; });
  return database;
}

function result<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function queueTransaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const tx = (await open()).transaction('applicationQueue', mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('The application queue transaction was interrupted.'));
  });
  try {
    const [value] = await Promise.all([result(run(tx.objectStore('applicationQueue'))), done]);
    return value;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new Error('Local storage is full. Free space before queuing another application.', { cause: error });
    }
    throw error;
  }
}

async function transaction<T>(mode: IDBTransactionMode, run: (documents: IDBObjectStore, selections: IDBObjectStore) => Promise<T>) {
  const tx = (await open()).transaction(['documents', 'selections'], mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Document storage transaction was interrupted.'));
  });
  try {
    const value = await run(tx.objectStore('documents'), tx.objectStore('selections'));
    await done;
    return value;
  } catch (error) {
    try { tx.abort(); } catch { /* IndexedDB may already have aborted. */ }
    await done.catch(() => {});
    if (error instanceof DOMException && error.name === 'ConstraintError') throw new Error('This file is already saved for this profile and category.', { cause: error });
    if (error instanceof DOMException && error.name === 'QuotaExceededError') throw new Error('Local storage is full. Free space before adding another document.', { cause: error });
    throw error;
  }
}

function announce() {
  const channel = new BroadcastChannel(channelName);
  channel.postMessage('changed');
  channel.close();
}

function verified(value: StoredDocument | undefined): StoredDocument | undefined {
  const item = value?.metadata;
  if (!item || value?.id !== item.id || typeof item.id !== 'string' || typeof item.profileId !== 'string' ||
    typeof item.name !== 'string' || typeof item.filename !== 'string' || typeof item.updatedAt !== 'string' ||
    typeof item.checksum !== 'string' || !/^[a-f\d]{64}$/.test(item.checksum) || !documentCategories.includes(item.category) ||
    !Object.hasOwn(documentMimes, item.format) || item.mime !== documentMimes[item.format] ||
    !(value.binary instanceof Blob) || item.size !== value.binary.size || !item.size ||
    typeof item.extraction?.originalText !== 'string' || item.extraction.correctedText !== undefined &&
    typeof item.extraction.correctedText !== 'string' || !Array.isArray(item.extraction.warnings) ||
    !item.extraction.warnings.every((warning) => typeof warning === 'string')) return undefined;
  return value;
}

export const documentRepository = {
  async list(profileId?: string) {
    return transaction('readonly', async (documents, selections) => {
      const range = profileId === undefined ? undefined : IDBKeyRange.bound([profileId], [profileId, []]);
      const [rows, active] = await Promise.all([
        result(range ? documents.index('duplicate').getAll(range) : documents.getAll()), result(selections.getAll(range)),
      ]);
      return { documents: (rows as StoredDocument[]).flatMap((row) => verified(row) ? [row.metadata] : []),
        selections: active as DocumentSelection[] };
    });
  },
  async read(id: string) {
    return transaction('readonly', async (documents) => verified(await result(documents.get(id))));
  },
  async selected(profileId: string, category: DocumentCategory) {
    return transaction('readonly', async (documents, selections) => {
      const selection = await result(selections.get([profileId, category])) as DocumentSelection | undefined;
      if (!selection) return undefined;
      const row = verified(await result(documents.get(selection.documentId)));
      return row?.metadata.profileId === profileId && row.metadata.category === category ? row : undefined;
    });
  },
  async save(metadata: ApplicantDocument, binary: Blob) {
    await transaction('readwrite', async (documents, selections) => {
      await result(documents.add({ id: metadata.id, metadata, binary }));
      if (!await result(selections.get([metadata.profileId, metadata.category]))) {
        await result(selections.put({ profileId: metadata.profileId, category: metadata.category, documentId: metadata.id }));
      }
    });
    announce();
  },
  async saveApplicationResume(metadata: ApplicantDocument, binary: Blob) {
    const saved = await transaction('readwrite', async (documents) => {
      const duplicate = verified(await result(documents.index('duplicate').get([metadata.profileId, metadata.category, metadata.checksum])));
      if (duplicate) return duplicate.metadata;
      await result(documents.add({ id: metadata.id, metadata, binary }));
      return metadata;
    });
    if (saved.id === metadata.id) announce();
    return saved;
  },
  async update(id: string, edit: (current: ApplicantDocument) => ApplicantDocument, expectedRevision?: string) {
    await transaction('readwrite', async (documents, selections) => {
      const row = verified(await result(documents.get(id)));
      if (!row || expectedRevision && row.metadata.updatedAt !== expectedRevision) throw new Error('This document changed. Open it again and retry.');
      const next = edit(row.metadata);
      if (next.profileId !== row.metadata.profileId) {
        const key = [row.metadata.profileId, row.metadata.category];
        const active = await result(selections.get(key)) as DocumentSelection | undefined;
        if (active?.documentId === id) await result(selections.delete(key));
      }
      await result(documents.put({ ...row, metadata: next }));
    });
    announce();
  },
  async select(profileId: string, category: DocumentCategory, documentId: string | null) {
    await transaction('readwrite', async (documents, selections) => {
      if (!documentId) { await result(selections.delete([profileId, category])); return; }
      const row = verified(await result(documents.get(documentId)));
      if (!row || row.metadata.profileId !== profileId || row.metadata.category !== category) throw new Error('Choose a document belonging to this applicant.');
      await result(selections.put({ profileId, category, documentId }));
    });
    announce();
  },
  async remove(id: string) {
    await transaction('readwrite', async (documents, selections) => {
      const keys = await result(selections.getAll()) as DocumentSelection[];
      for (const entry of keys) {
        if (entry.documentId === id) await result(selections.delete([entry.profileId, entry.category]));
      }
      await result(documents.delete(id));
    });
    announce();
  },
  subscribe(refresh: () => void) {
    const channel = new BroadcastChannel(channelName);
    channel.onmessage = refresh;
    return () => channel.close();
  },
};

export async function readDocumentPreferences(): Promise<DocumentPreferences> {
  const raw = (await browser.storage.local.get(preferencesKey))[preferencesKey] as Partial<DocumentPreferences> | undefined;
  return { resumeContext: raw?.resumeContext === true, attachedResumeContext: raw?.attachedResumeContext === true,
    coverLetterContext: raw?.coverLetterContext === true,
    attachResume: raw?.attachResume === true, attachCoverLetter: raw?.attachCoverLetter === true,
    protectExisting: raw?.protectExisting !== false,
    maxMiB: Number.isInteger(raw?.maxMiB) && raw!.maxMiB! >= 1 && raw!.maxMiB! <= 20 ? raw!.maxMiB! : defaultDocumentPreferences.maxMiB,
    contextLimit: Number.isInteger(raw?.contextLimit) && raw!.contextLimit! >= 1000 && raw!.contextLimit! <= 30_000 ?
      raw!.contextLimit! : defaultDocumentPreferences.contextLimit };
}

export async function saveDocumentPreferences(patch: Partial<DocumentPreferences>) {
  await navigator.locks.request(preferencesKey, async () => {
    await browser.storage.local.set({ [preferencesKey]: { ...await readDocumentPreferences(), ...patch } });
  });
  announce();
}
