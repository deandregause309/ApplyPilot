import { browser } from 'wxt/browser';
import { defaultAdapterPreferences, isAdapterPreferences, type AdapterPreferences } from '../../models/ats';

const key = 'preferences.adapters.v1';
export function decodeAdapterPreferences(raw: unknown): AdapterPreferences {
  return isAdapterPreferences(raw) ? raw : { ...defaultAdapterPreferences };
}
export async function readAdapterPreferences() {
  return decodeAdapterPreferences((await browser.storage.local.get(key))[key]);
}
export async function saveAdapterPreferences(changes: Partial<AdapterPreferences>) {
  return navigator.locks.request(key, async () => {
    const next = { ...await readAdapterPreferences(), ...changes };
    if (!isAdapterPreferences(next)) throw new Error('Invalid adapter preferences');
    await browser.storage.local.set({ [key]: next });
    return next;
  });
}
