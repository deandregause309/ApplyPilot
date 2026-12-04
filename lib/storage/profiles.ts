import { browser } from 'wxt/browser';
import { createProfileRepository, profilesStorageKey } from '../profiles/repository';

export const profileRepository = createProfileRepository({
  async read() {
    return (await browser.storage.local.get(profilesStorageKey))[profilesStorageKey];
  },
  async write(value) {
    await browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    return browser.storage.local.set({ [profilesStorageKey]: value });
  },
  subscribe(listener) {
    const onChanged: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
      if (area === 'local' && Object.hasOwn(changes, profilesStorageKey)) listener();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  },
  async exclusive(operation) {
    return await navigator.locks.request(profilesStorageKey, operation);
  },
});
