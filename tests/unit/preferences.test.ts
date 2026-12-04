import { describe, expect, it, vi } from 'vitest';
import { createPreferencesStorage } from '../../lib/storage/preferences';

describe('panel preference storage', () => {
  const key = 'preferences.defaultSection';

  it.each([undefined, null, 'unknown', 'toString', 5])('defaults to Autofill for a missing or invalid value (%s)', async (value) => {
    const storage = createPreferencesStorage({
      get: vi.fn().mockResolvedValue({ [key]: value }),
      set: vi.fn(),
    });

    await expect(storage.getDefaultSection()).resolves.toBe('autofill');
  });

  it('writes and reads the default section using a dedicated storage key', async () => {
    const values = { 'other-setting': 'keep' };
    const area = {
      get: vi.fn(async () => values),
      set: vi.fn(async (patch: Record<string, string>) => { Object.assign(values, patch); }),
    };

    await createPreferencesStorage(area).setDefaultSection('resumes');
    await expect(createPreferencesStorage(area).getDefaultSection()).resolves.toBe('resumes');
    expect(area.set).toHaveBeenCalledWith({ [key]: 'resumes' });
    expect(area.get).toHaveBeenCalledWith(key);
    expect(values['other-setting']).toBe('keep');
  });

  it('propagates failures so the panel can report them', async () => {
    const error = new Error('Storage unavailable');
    const storage = createPreferencesStorage({
      get: vi.fn().mockRejectedValue(error),
      set: vi.fn().mockRejectedValue(error),
    });

    await expect(storage.getDefaultSection()).rejects.toThrow(error);
    await expect(storage.setDefaultSection('profiles')).rejects.toThrow(error);
  });
});
