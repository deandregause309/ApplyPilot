import { browser } from 'wxt/browser';
import { analysisStorageKey, createMappingRepository } from '../classification/MappingRepository';

export const mappingRepository = createMappingRepository({
  async read() {
    return (await browser.storage.local.get(analysisStorageKey))[analysisStorageKey];
  },
  async write(value) {
    await browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    await browser.storage.local.set({ [analysisStorageKey]: value });
  },
  async exclusive(operation) {
    return await navigator.locks.request(analysisStorageKey, operation);
  },
  subscribe(listener) {
    const onChanged: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
      if (area === 'local' && Object.hasOwn(changes, analysisStorageKey)) listener();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  },
});
