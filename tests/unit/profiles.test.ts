import { describe, expect, it } from 'vitest';
import { profileCompleteness } from '../../lib/profiles/completeness';
import { emptyEducation, emptyEmployment, emptyProfile, emptySavedAnswer, type ApplicantProfile, type ProfileCollection } from '../../models/profile';
import { createProfileRepository, decodeProfileImport } from '../../lib/profiles/repository';
import { parseProfileCollection, validateProfile } from '../../lib/profiles/validation';
import { profileContextRevision } from '../../models/profile';
import { reviewSavedAnswer } from '../../core/classification/SavedAnswerContext';
import { decodeSavedAnswers, encodeSavedAnswers } from '../../lib/profiles/answer-transfer';

const timestamp = '2026-01-01T00:00:00.000Z';
const profileData = (name = 'Engineering') => ({ ...emptyProfile(), name });

function memoryStorage(initial?: unknown) {
  let stored = initial;
  let tail: Promise<unknown> = Promise.resolve();
  const listeners = new Set<() => void>();
  return {
    async read() { return structuredClone(stored); },
    async write(value: ProfileCollection) {
      stored = structuredClone(value);
      for (const listener of listeners) listener();
    },
    exclusive<T>(operation: () => Promise<T>) {
      const next = tail.then(operation);
      tail = next.catch(() => undefined);
      return next;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

function setup(initial?: unknown) {
  const area = memoryStorage(initial);
  const repo = createProfileRepository(area, () => new Date(timestamp));
  return { area, repo };
}

function first(collection: ProfileCollection): ApplicantProfile {
  const profile = collection.profiles[0];
  if (!profile) throw new Error('Expected a profile in the collection');
  return profile;
}
describe('saved answer library storage', () => {
  async function library() {
    const { repo, area } = setup();
    const profile = first(await repo.create(profileData()));
    const answer = reviewSavedAnswer({
      ...emptySavedAnswer(), question: 'Describe your React experience.', answer: 'I built a React dashboard.',
    }, profile, 'none', 'MANUAL', 'PROFILE_SPECIFIC', true, timestamp);
    return { repo, area, profile, answer };
  }

  it('persists a manual answer, handles duplicates explicitly, invalidates edits, and archives, restores and deletes', async () => {
    const { repo, area, profile, answer } = await library();
    const created = first(await repo.saveAnswers(profile.id, profile.updatedAt, [answer]));
    expect(await createProfileRepository(area).getAnswer(profile.id, answer.id)).toMatchObject({
      answer: answer.answer, library: { approved: true, profileId: profile.id },
    });
    expect(await repo.listAnswers(profile.id, 'dashboard', 'FRAMEWORK_EXPERIENCE')).toHaveLength(1);
    expect(profileContextRevision(created)).toBe(profileContextRevision(profile));
    const alternative = { ...answer, id: crypto.randomUUID(), question: 'Describe your React experience', answer: 'I tested React components.' };
    await expect(repo.saveAnswers(profile.id, created.updatedAt, [alternative])).rejects.toThrow(/related saved answer/);
    const withAlternative = first(await repo.saveAnswers(profile.id, created.updatedAt, [alternative], 'alternative'));
    const edited = first(await repo.saveAnswers(profile.id, withAlternative.updatedAt, [{ ...answer, answer: 'I maintained a React dashboard.' }], 'update'));
    expect(edited.savedAnswers[0]?.library).toMatchObject({ approved: false, reviewedAt: '' });
    const disabled = first(await repo.changeAnswer(profile.id, answer.id, edited.updatedAt, 'disable'));
    expect(disabled.savedAnswers[0]?.library?.enabled).toBe(false);
    const archived = first(await repo.changeAnswer(profile.id, answer.id, disabled.updatedAt, 'archive'));
    expect(archived.savedAnswers[0]?.library?.archived).toBe(true);
    const restored = first(await repo.changeAnswer(profile.id, answer.id, archived.updatedAt, 'restore'));
    expect(restored.savedAnswers[0]?.library?.archived).toBe(false);
    expect(first(await repo.changeAnswer(profile.id, answer.id, restored.updatedAt, 'delete')).savedAnswers.map(({ id }) => id)).toEqual([alternative.id]);
  });

  it('round trips versioned data, rejects invalid, duplicate and cross-profile imports, and requires review', async () => {
    const { repo, profile, answer } = await library();
    let saved = first(await repo.saveAnswers(profile.id, profile.updatedAt, [answer]));
    const json = await repo.exportAnswers(profile.id);
    expect(JSON.parse(json)).toMatchObject({ schemaVersion: 1, profileId: profile.id, answers: [{ id: answer.id }] });
    expect(json).not.toContain('legalFirstName');
    expect(() => decodeSavedAnswers('invalid json', profile.id)).toThrow();
    expect(() => decodeSavedAnswers(json.replace('"schemaVersion": 1', '"schemaVersion": 5'), profile.id)).toThrow();
    expect(() => decodeSavedAnswers(json, crypto.randomUUID())).toThrow();
    expect(() => decodeSavedAnswers(json.replaceAll('PROFILE_SPECIFIC', 'INVALID'), profile.id)).toThrow();
    expect(() => decodeSavedAnswers(encodeSavedAnswers(profile.id, [answer, answer]), profile.id)).toThrow();
    expect(() => decodeSavedAnswers(encodeSavedAnswers(profile.id, [{ ...answer, question: '' }]), profile.id)).toThrow();
    await expect(repo.importAnswers(profile.id, saved.updatedAt, json)).rejects.toThrow(/existing answer ID/);
    saved = first(await repo.changeAnswer(profile.id, answer.id, saved.updatedAt, 'delete'));
    const restored = first(await repo.importAnswers(profile.id, saved.updatedAt, json));
    expect(restored.savedAnswers[0]?.library).toMatchObject({ source: 'IMPORTED', approved: false, enabled: false, usageCount: 0 });
  });

  it('deduplicates automatic AI saves and verified reuse events while preserving alternatives', async () => {
    const { repo, profile, answer } = await library();
    const application = { ...answer, library: { ...answer.library!, source: 'AI_GENERATED' as const,
      scope: 'APPLICATION_SPECIFIC' as const, applicationId: 'fixture-application' } };
    const created = first(await repo.saveAnswers(profile.id, profile.updatedAt, [application], 'auto', true));
    const repeated = first(await repo.saveAnswers(profile.id, created.updatedAt, [{ ...application, id: crypto.randomUUID() }], 'auto', true));
    expect(repeated.savedAnswers).toHaveLength(1);
    const version = repeated.savedAnswers[0]!.updatedAt;
    const event = { answerId: answer.id, answerRevision: version, eventId: 'session.field' };
    await Promise.all([repo.markAnswersUsed(profile.id, [event]), repo.markAnswersUsed(profile.id, [event])]);
    await repo.markAnswersUsed(profile.id, [{ ...event, answerRevision: 'stale', eventId: 'stale.field' }]);
    expect(await repo.getAnswer(profile.id, answer.id)).toMatchObject({ lastUsedAt: timestamp, library: { usageCount: 1 } });
    expect((await repo.get(profile.id))?.updatedAt).toBe(repeated.updatedAt);
    const protectedAnswer = { ...application, id: crypto.randomUUID(), question: 'Enter your social security number' };
    await expect(repo.saveAnswers(profile.id, repeated.updatedAt, [protectedAnswer], 'alternative')).rejects.toThrow(/cannot be saved/);
  });
});

describe('profile repository', () => {
  it('creates incomplete profiles with UUIDs, timestamps, and a single active profile', async () => {
    const { repo } = setup();
    const profile = first(await repo.create(profileData(' Engineering ')));
    expect(profile).toMatchObject({ name: 'Engineering', createdAt: timestamp, updatedAt: timestamp });
    expect(profile.id).toMatch(/^[\da-f-]{36}$/i);
    const collection = await repo.create(profileData('Design'));
    expect(collection.activeProfileId).toBe(profile.id);
    expect(await repo.get(profile.id)).toEqual(profile);
  });

  it('edits and renames with stable creation timestamps and version conflict checks', async () => {
    const { repo } = setup();
    const original = first(await repo.create(profileData()));
    const updated = first(await repo.update(original.id, profileData('Design'), original.updatedAt));
    expect(updated).toMatchObject({ id: original.id, createdAt: original.createdAt, name: 'Design' });
    expect(updated.updatedAt > original.updatedAt).toBe(true);
    await expect(repo.update(original.id, profileData('Stale'), original.updatedAt)).rejects.toThrow(/changed in another panel/);
    const renamed = first(await repo.rename(updated.id, 'Research', updated.updatedAt));
    expect(renamed.name).toBe('Research');
  });

  it('timestamps saved answers according to whether they changed', async () => {
    const { repo } = setup();
    const data = profileData();
    const answer = { ...emptySavedAnswer(), question: 'Example?', answer: 'Example response' };
    data.savedAnswers = [answer];
    const original = first(await repo.create(data));
    expect(original.savedAnswers[0]).toMatchObject({ id: answer.id, createdAt: timestamp, updatedAt: timestamp });
    const unchanged = first(await repo.rename(original.id, 'Updated name', original.updatedAt));
    expect(unchanged.savedAnswers).toEqual(original.savedAnswers);
    const updated = first(await repo.update(original.id, { ...unchanged, savedAnswers: [{ ...answer, answer: 'Revised example' }] }, unchanged.updatedAt));
    expect(updated.savedAnswers[0]).toMatchObject({ id: answer.id, createdAt: timestamp, updatedAt: updated.updatedAt });
  });

  it('switches active profiles and selects a fallback when the active profile is deleted', async () => {
    const { repo } = setup();
    const original = first(await repo.create(profileData()));
    const other = (await repo.create(profileData('Design'))).profiles.find((profile) => profile.id !== original.id);
    if (!other) throw new Error('Expected the second profile');
    expect((await repo.setActive(other.id)).activeProfileId).toBe(other.id);
    expect((await repo.remove(other.id, other.updatedAt)).activeProfileId).toBe(original.id);
    expect(await repo.remove(original.id, original.updatedAt)).toMatchObject({ profiles: [], activeProfileId: null });
    await expect(repo.setActive(original.id)).rejects.toThrow(/no longer available/);
  });

  it('duplicates a full profile with fresh IDs for nested records', async () => {
    const { repo } = setup();
    const data = profileData();
    data.workExperience = [{ ...emptyEmployment(), company: 'Example Co' }];
    data.education = [{ ...emptyEducation(), school: 'Example School' }];
    data.savedAnswers = [{ ...emptySavedAnswer(), question: 'Example?', answer: 'Yes' }];
    const original = first(await repo.create(data));
    const duplicated = await repo.duplicate(original.id);
    const copy = duplicated.profiles.find((profile) => profile.id !== original.id);
    expect(duplicated.activeProfileId).toBe(original.id);
    expect(copy).toMatchObject({ name: 'Engineering (copy)', workExperience: [{ company: 'Example Co' }], education: [{ school: 'Example School' }], savedAnswers: [{ answer: 'Yes' }] });
    expect(copy?.workExperience[0]?.id).not.toBe(original.workExperience[0]?.id);
    expect(copy?.education[0]?.id).not.toBe(original.education[0]?.id);
    expect(copy?.savedAnswers[0]?.id).not.toBe(original.savedAnswers[0]?.id);
  });

  it('persists across repository instances, serializes simultaneous writes, and reports subscription changes', async () => {
    const { repo, area } = setup();
    const second = createProfileRepository(area);
    let changes = 0;
    const unsubscribe = second.subscribe(() => changes++);
    await Promise.all([repo.create(profileData('First')), second.create(profileData('Second'))]);
    expect((await createProfileRepository(area).read()).profiles.map(({ name }) => name)).toEqual(['First', 'Second']);
    expect(changes).toBe(2);
    unsubscribe();
    await repo.create(profileData('Third'));
    expect(changes).toBe(2);
  });

  it('exports and imports profiles without overwriting originals on merge', async () => {
    const { repo } = setup();
    const original = first(await repo.create(profileData()));
    const exported = decodeProfileImport(await repo.exportJson());
    const merged = await repo.importProfiles(exported, 'merge', await repo.read());
    expect(merged.profiles.map(({ name }) => name)).toEqual(['Engineering', 'Engineering (imported)']);
    expect(merged.profiles[1]?.id).not.toBe(original.id);
    expect(await repo.importProfiles(exported, 'replace', merged)).toEqual(exported);
    await expect(repo.importProfiles(exported, 'replace', merged)).rejects.toThrow(/changed since you opened the import/);
  });

  it('keeps corrupted storage untouched and refuses writes that could overwrite it', async () => {
    const invalid = { schemaVersion: 1, profiles: [{ name: 'Previously saved' }], activeProfileId: null };
    const { repo, area } = setup(invalid);
    await expect(repo.read()).rejects.toThrow(/existing data has been kept/);
    await expect(repo.create(profileData())).rejects.toThrow(/existing data has been kept/);
    expect(await area.read()).toEqual(invalid);
  });

  it('migrates schema 0 and persists schema 1 after the next successful mutation', async () => {
    const id = crypto.randomUUID();
    const legacy = { schemaVersion: 0, profiles: [{ id, name: 'Legacy', createdAt: timestamp, updatedAt: timestamp }] };
    const { repo, area } = setup(legacy);
    expect(await repo.read()).toMatchObject({ schemaVersion: 1, activeProfileId: null, profiles: [{ eligibility: { authorizedToWork: 'unspecified' } }] });
    expect(await area.read()).toEqual(legacy);
    await repo.setActive(id);
    expect(await area.read()).toMatchObject({ schemaVersion: 1, activeProfileId: id });
  });
});

describe('profile validation and completeness', () => {
  it('rejects invalid dates, contact fields, salary ranges, and negative experience', () => {
    const data = emptyProfile();
    data.personal.email = 'invalid-email';
    data.professional.linkedInUrl = 'javascript:alert(1)';
    data.professional.websiteUrl = 'https://user:password@example.invalid';
    data.professional.yearsOfExperience = -1;
    data.workExperience = [{ ...emptyEmployment(), startDate: '2025-02-30', endDate: '2024-01-01', currentlyEmployed: true }];
    data.education = [{ ...emptyEducation(), startDate: '2024-09-01', endDate: '2024-01-01' }];
    data.jobPreferences.salaryMinimum = 80;
    data.jobPreferences.salaryMaximum = 50;
    expect(validateProfile(data)).toEqual(expect.arrayContaining([
      'Profile name is required.', 'Enter a valid email address.', 'LinkedIn needs a valid HTTP or HTTPS URL.',
      'Personal website needs a valid HTTP or HTTPS URL.', 'Years of experience must be a non-negative number.',
      'Employment record 1 dates must be real dates in YYYY-MM-DD format.', 'Employment record 1 cannot have an end date while marked current.',
      'Education record 1 end date cannot precede its start date.', 'Minimum salary cannot exceed maximum salary.',
    ]));
  });

  it('rejects duplicate record IDs and normalized duplicate tags', () => {
    const data = profileData();
    const record = emptyEmployment();
    data.workExperience = [record, { ...record, id: record.id.toUpperCase() }];
    data.skills.technical = ['TypeScript', ' typescript '];
    expect(validateProfile(data)).toEqual(expect.arrayContaining(['Profile records must have unique UUIDs.', 'Skills (technical) must contain unique, non-empty entries.']));
  });

  it('allows missing eligibility and preserves explicit yes and no distinctly', async () => {
    const { repo } = setup();
    const profile = first(await repo.create(profileData()));
    const { eligibility, ...withoutEligibility } = profile;
    const parse = (value: unknown) => first(parseProfileCollection({ schemaVersion: 1, profiles: [value], activeProfileId: null }));
    expect(parse(withoutEligibility).eligibility).toEqual(eligibility);
    expect(parse({ ...profile, eligibility: { authorizedToWork: 'no', requiresSponsorshipNow: 'yes' } }).eligibility)
      .toMatchObject({ authorizedToWork: 'no', requiresSponsorshipNow: 'yes', requiresSponsorshipInFuture: 'unspecified' });
    expect(() => parse({ ...profile, eligibility: { authorizedToWork: false } })).toThrow();
  });

  it('rejects malformed files, unknown or sensitive fields, future versions, and duplicate profile IDs', async () => {
    const { repo } = setup();
    const collection = await repo.create(profileData());
    const profile = first(collection);
    for (const invalid of [
      'broken JSON', '{}', JSON.stringify({ ...collection, schemaVersion: 99 }),
      JSON.stringify({ ...collection, profiles: [profile, profile] }),
      JSON.stringify({ ...collection, profiles: [{ ...profile, personal: { ...profile.personal, passportNumber: 'dummy' } }] }),
      JSON.stringify({ ...collection, activeProfileId: crypto.randomUUID() }),
    ]) expect(() => decodeProfileImport(invalid)).toThrow();
  });

  it('scores relevant fields and leaves eligibility and other optional sensitive fields out', () => {
    const data = profileData();
    data.eligibility.authorizedToWork = 'yes';
    data.personal.addressLine1 = 'Example address';
    expect(profileCompleteness(data)).toBe(0);
    data.personal.legalFirstName = 'Test';
    data.professional.yearsOfExperience = 0;
    expect(profileCompleteness(data)).toBe(15);
  });
});
