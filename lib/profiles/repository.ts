import { profileContextRevision, type ApplicantProfile, type ProfileCollection, type ProfileData, type SavedAnswer } from '../../models/profile';
import { parseProfileCollection, ProfileValidationError, profileSchemaVersion } from './validation';
import { normalizeQuestion, protectedQuestion, reviewSavedAnswer, savedScopeWarning } from '../../core/classification/SavedAnswerContext';
import { findSavedDuplicates } from '../../core/classification/SavedAnswerMatcher';
import { decodeSavedAnswers, encodeSavedAnswers } from './answer-transfer';
import { emptyLibraryMetadata, type AnswerCategory } from '../../models/saved-answer';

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

function stampAnswers(answers: SavedAnswer[], previous: SavedAnswer[], timestamp: string, profileId: string, legacyEditor = false): SavedAnswer[] {
  const byId = new Map(previous.map((answer) => [answer.id, answer]));
  return answers.map((answer) => {
    const original = byId.get(answer.id);
    const { question, answer: text, category, keywords } = answer;
    const unchanged = original?.question === question && original.answer === text && original.category === category &&
      (original.companyScope ?? '') === (answer.companyScope ?? '') && (original.jobScope ?? '') === (answer.jobScope ?? '') &&
      JSON.stringify(original.keywords) === JSON.stringify(keywords);
    const metadata = answer.library ? { ...answer.library, profileId, normalizedQuestion: normalizeQuestion(question),
      usageCount: original?.library?.usageCount ?? answer.library.usageCount, usageEvents: original?.library?.usageEvents ?? answer.library.usageEvents,
      ...(legacyEditor && !unchanged ? { approved: false, reviewedAt: '', questionContext: '', constraints: '' } : {}),
    } : undefined;
    const { library: before } = original ?? {};
    const metadataUnchanged = JSON.stringify(before) === JSON.stringify(metadata);
    return { ...answer, ...(metadata ? { library: metadata } : {}), lastUsedAt: original?.lastUsedAt ?? answer.lastUsedAt,
      createdAt: original?.createdAt ?? timestamp, updatedAt: unchanged && metadataUnchanged ? original.updatedAt : timestamp };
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

  const copyProfile = (profile: ApplicantProfile, name: string, timestamp: string): ApplicantProfile => {
    const id = newId();
    return {
      ...profile, id, name, createdAt: timestamp, updatedAt: timestamp, contextUpdatedAt: timestamp,
      workExperience: profile.workExperience.map((record) => ({ ...record, id: newId() })),
      education: profile.education.map((record) => ({ ...record, id: newId() })),
      savedAnswers: profile.savedAnswers.map((record) => ({ ...record, id: newId(), createdAt: timestamp, updatedAt: timestamp,
        ...(record.library ? { library: { ...record.library, profileId: id, approved: false, enabled: false, reviewedAt: '', usageEvents: [], usageCount: 0 } } : {}),
      })),
    };
  };

  function updateAnswers(profile: ApplicantProfile, answers: SavedAnswer[]) {
    profile.contextUpdatedAt = profileContextRevision(profile);
    profile.updatedAt = nextTimestamp(profile.updatedAt);
    profile.savedAnswers = stampAnswers(answers, profile.savedAnswers, profile.updatedAt, profile.id);
  }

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
        current.profiles.push({ ...data, id, createdAt: timestamp, updatedAt: timestamp, savedAnswers: stampAnswers(data.savedAnswers, [], timestamp, id, true) });
        current.activeProfileId ??= id;
      });
    },
    update(id: string, data: ProfileData, expected: string) {
      return change((current) => {
        const original = findProfile(current, id);
        checkRevision(original, expected);
        const updatedAt = nextTimestamp(original.updatedAt);
        current.profiles[current.profiles.indexOf(original)] = {
          ...data, id, createdAt: original.createdAt, updatedAt, contextUpdatedAt: updatedAt,
          savedAnswers: stampAnswers(data.savedAnswers, original.savedAnswers, updatedAt, id, true),
        };
      });
    },
    async listAnswers(id: string, query = '', category?: AnswerCategory) {
      const search = query.trim().toLowerCase();
      return findProfile(await read(), id).savedAnswers.filter((answer) =>
        (!category || answer.library?.semanticCategory === category) &&
        [answer.question, answer.answer, ...answer.keywords].some((value) => value.toLowerCase().includes(search)));
    },
    async getAnswer(id: string, answerId: string) {
      return findProfile(await read(), id).savedAnswers.find((answer) => answer.id === answerId);
    },
    saveAnswers(id: string, expected: string, incoming: SavedAnswer[],
      mode: 'create' | 'update' | 'alternative' | 'approve' | 'auto' = 'create', activeOnly = false) {
      return change((current) => {
        const profile = findProfile(current, id);
        checkRevision(profile, expected);
        if (activeOnly && current.activeProfileId !== id) throw new ProfileStoreError('The active applicant changed.');
        const answers = [...profile.savedAnswers];
        for (let answer of incoming) {
          if (!answer.library || answer.library.profileId !== id || protectedQuestion(answer.question) || protectedQuestion(answer.answer)) {
            throw new ProfileStoreError('This answer cannot be saved for reuse.');
          }
          const warning = savedScopeWarning(answer);
          if (warning) throw new ProfileStoreError(warning);
          const existing = answers.findIndex((entry) => entry.id === answer.id);
          if (mode === 'update' || mode === 'approve') {
            if (existing < 0) throw new ProfileStoreError('This saved answer is no longer available.');
            const original = answers[existing]!;
            if (mode === 'approve' && (original.question !== answer.question || original.answer !== answer.answer)) {
              throw new ProfileStoreError('Save edits before approving this answer.');
            }
            if (mode === 'update') answer = { ...answer, library: { ...answer.library, approved: false, reviewedAt: '' } };
            answers[existing] = answer;
            continue;
          }
          if (mode === 'auto' && answers.some((entry) => normalizeQuestion(entry.question) === normalizeQuestion(answer.question) &&
            entry.library?.applicationId === answer.library?.applicationId)) continue;
          if (existing >= 0 || mode === 'create' && findSavedDuplicates(answers, answer.question).length) {
            throw new ProfileStoreError('A related saved answer already exists. Choose an update or save an alternative.');
          }
          answers.push(answer);
        }
        if (answers.length !== profile.savedAnswers.length || mode === 'update' || mode === 'approve') updateAnswers(profile, answers);
      });
    },
    changeAnswer(id: string, answerId: string, expected: string, action: 'archive' | 'restore' | 'enable' | 'disable' | 'delete') {
      return change((current) => {
        const profile = findProfile(current, id);
        checkRevision(profile, expected);
        if (!profile.savedAnswers.some((answer) => answer.id === answerId)) throw new ProfileStoreError('This saved answer is no longer available.');
        const next = profile.savedAnswers.flatMap((answer) => {
          if (answer.id !== answerId) return [answer];
          if (action === 'delete') return [];
          const upgraded = answer.library ? answer : reviewSavedAnswer(answer, profile, '', 'LEGACY', 'PROFILE_SPECIFIC', false, '');
          const library = { ...upgraded.library! };
          if (action === 'archive' || action === 'restore') library.archived = action === 'archive';
          else library.enabled = action === 'enable';
          return [{ ...upgraded, library }];
        });
        updateAnswers(profile, next);
      });
    },
    async exportAnswers(id: string) {
      return encodeSavedAnswers(id, findProfile(await read(), id).savedAnswers);
    },
    importAnswers(id: string, expected: string, json: string) {
      const incoming = decodeSavedAnswers(json, id);
      return change((current) => {
        const profile = findProfile(current, id);
        checkRevision(profile, expected);
        const used = new Set(profile.savedAnswers.map((answer) => answer.id.toLowerCase()));
        if (incoming.some((answer) => used.has(answer.id.toLowerCase()))) throw new ProfileStoreError('The import contains an existing answer ID.');
        updateAnswers(profile, [...profile.savedAnswers, ...incoming]);
      });
    },
    markAnswersUsed(id: string, events: { answerId: string; answerRevision: string; eventId: string }[]) {
      return change((current) => {
        const profile = current.profiles.find((item) => item.id === id);
        if (!profile) return;
        const timestamp = nextTimestamp();
        for (const { answerId, answerRevision, eventId } of events) {
          const answer = profile.savedAnswers.find((item) => item.id === answerId && item.updatedAt === answerRevision);
          if (!answer) continue;
          const metadata = answer.library ?? { ...emptyLibraryMetadata, profileId: id, normalizedQuestion: normalizeQuestion(answer.question) };
          if (metadata.usageEvents.includes(eventId)) continue;
          answer.library = { ...metadata, usageEvents: [...metadata.usageEvents, eventId].slice(-128), usageCount: metadata.usageCount + 1 };
          answer.lastUsedAt = timestamp;
        }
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
        for (const profile of incoming.profiles) {
          profile.savedAnswers = profile.savedAnswers.map((answer) => answer.library ? {
            ...answer, library: { ...answer.library, source: 'IMPORTED', approved: false, reviewedAt: '', enabled: false, usageEvents: [] },
          } : answer);
        }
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
