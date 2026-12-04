import type { ApplicantProfile, ProfileCollection, ProfileData, SavedAnswer } from '../../models/profile';
import { parseProfileCollection, ProfileValidationError, profileSchemaVersion } from './validation';

export const profilesStorageKey = 'applicantProfiles';
type ImportMode = 'merge' | 'replace';

interface ProfileStorage {
  read(): Promise<unknown>;
  write(value: ProfileCollection): Promise<void>;
  subscribe(listener: () => void): () => void;
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
}

export class ProfileStoreError extends Error {}

export function decodeProfileImport(json: string): ProfileCollection {
  let input: unknown;
  try {
    input = JSON.parse(json.replace(/^\uFEFF/, ''));
  } catch {
    throw new ProfileValidationError(['Select a valid JSON file.']);
  }
  return parseProfileCollection(input);
}

function findProfile(collection: ProfileCollection, id: string): ApplicantProfile {
  const profile = collection.profiles.find((item) => item.id === id);
  if (!profile) throw new ProfileStoreError('This profile is no longer available.');
  return profile;
}

function checkRevision(profile: ApplicantProfile, expected: string) {
  if (profile.updatedAt !== expected) {
    throw new ProfileStoreError('This profile changed in another panel. Keep a copy of your edits, then reopen the profile.');
  }
}

function stampAnswers(answers: SavedAnswer[], previous: SavedAnswer[], timestamp: string): SavedAnswer[] {
  const byId = new Map(previous.map((answer) => [answer.id, answer]));
  return answers.map((answer) => {
    const original = byId.get(answer.id);
    const { question, answer: text, category, keywords } = answer;
    const unchanged = original?.question === question && original.answer === text && original.category === category &&
      JSON.stringify(original.keywords) === JSON.stringify(keywords);
    return { ...answer, createdAt: original?.createdAt ?? timestamp, updatedAt: unchanged ? original.updatedAt : timestamp };
  });
}

export function createProfileRepository(storage: ProfileStorage, now = () => new Date()) {
  const newId = () => crypto.randomUUID();
  const nextTimestamp = (previous?: string) => new Date(Math.max(now().getTime(), previous ? Date.parse(previous) + 1 : 0)).toISOString();

  const read = async (): Promise<ProfileCollection> => {
    const raw = await storage.read();
    if (raw === undefined) return { schemaVersion: profileSchemaVersion, profiles: [], activeProfileId: null };
    try {
      return parseProfileCollection(raw);
    } catch {
      throw new ProfileStoreError('Saved profiles could not be read. The existing data has been kept.');
    }
  };

  const change = (operation: (current: ProfileCollection) => void) => storage.exclusive(async () => {
    const current = await read();
    operation(current);
    const validated = parseProfileCollection(current);
    await storage.write(validated);
    return validated;
  });

  const copyProfile = (profile: ApplicantProfile, name: string, timestamp: string): ApplicantProfile => ({
    ...profile, id: newId(), name, createdAt: timestamp, updatedAt: timestamp,
    workExperience: profile.workExperience.map((record) => ({ ...record, id: newId() })),
    education: profile.education.map((record) => ({ ...record, id: newId() })),
    savedAnswers: profile.savedAnswers.map((record) => ({ ...record, id: newId(), createdAt: timestamp, updatedAt: timestamp })),
  });

  return {
    read,
    subscribe: storage.subscribe,
    async get(id: string) {
      return (await read()).profiles.find((profile) => profile.id === id);
    },
    create(data: ProfileData) {
      return change((current) => {
        const timestamp = nextTimestamp();
        const id = newId();
        current.profiles.push({ ...data, id, createdAt: timestamp, updatedAt: timestamp, savedAnswers: stampAnswers(data.savedAnswers, [], timestamp) });
        current.activeProfileId ??= id;
      });
    },
    update(id: string, data: ProfileData, expected: string) {
      return change((current) => {
        const original = findProfile(current, id);
        checkRevision(original, expected);
        const updatedAt = nextTimestamp(original.updatedAt);
        current.profiles[current.profiles.indexOf(original)] = {
          ...data, id, createdAt: original.createdAt, updatedAt, savedAnswers: stampAnswers(data.savedAnswers, original.savedAnswers, updatedAt),
        };
      });
    },
    rename(id: string, name: string, expected: string) {
      return change((current) => {
        const profile = findProfile(current, id);
        checkRevision(profile, expected);
        profile.name = name;
        profile.updatedAt = nextTimestamp(profile.updatedAt);
      });
    },
    remove(id: string, expected: string) {
      return change((current) => {
        const profile = findProfile(current, id);
        checkRevision(profile, expected);
        current.profiles = current.profiles.filter((item) => item.id !== id);
        if (current.activeProfileId === id) current.activeProfileId = current.profiles[0]?.id ?? null;
      });
    },
    duplicate(id: string) {
      return change((current) => {
        const profile = findProfile(current, id);
        const name = `${profile.name} (copy)`;
        let copyName = name;
        let suffix = 2;
        while (current.profiles.some((item) => item.name === copyName)) copyName = `${name} ${suffix++}`;
        current.profiles.push(copyProfile(profile, copyName, nextTimestamp()));
      });
    },
    setActive(id: string) {
      return change((current) => { current.activeProfileId = findProfile(current, id).id; });
    },
    async exportJson() {
      return JSON.stringify(await read(), null, 2);
    },
    importProfiles(input: ProfileCollection, mode: ImportMode, expected: ProfileCollection) {
      return change((current) => {
        const incoming = parseProfileCollection(input);
        if (mode === 'replace') {
          if (JSON.stringify(expected) !== JSON.stringify(current)) {
            throw new ProfileStoreError('Saved profiles changed since you opened the import. Review the file and try again.');
          }
          current.profiles = incoming.profiles;
          current.activeProfileId = incoming.activeProfileId;
          return;
        }

        const ids = new Set(current.profiles.map(({ id }) => id.toLowerCase()));
        const imported = incoming.profiles.map((profile) => ids.has(profile.id.toLowerCase())
          ? copyProfile(profile, `${profile.name} (imported)`, nextTimestamp())
          : profile);
        const importedActiveIndex = incoming.profiles.findIndex(({ id }) => id === incoming.activeProfileId);
        current.profiles.push(...imported);
        current.activeProfileId ??= imported[importedActiveIndex]?.id ?? current.profiles[0]?.id ?? null;
      });
    },
  };
}

export type ProfileRepository = ReturnType<typeof createProfileRepository>;
