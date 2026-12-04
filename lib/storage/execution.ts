import { browser } from 'wxt/browser';
import { defaultExecutionSettings, type ExecutionSettings } from '../../models/execution';
import { isExecutionSettings } from '../messaging/execution';

const key = 'preferences.execution.v1';
export async function readExecutionSettings(): Promise<ExecutionSettings> {
  const raw: unknown = (await browser.storage.local.get(key))[key];
  return isExecutionSettings(raw) ? raw : defaultExecutionSettings;
}
export async function saveExecutionSettings(patch: Partial<ExecutionSettings>) {
  return navigator.locks.request(key, async () => {
    const next = { ...await readExecutionSettings(), ...patch };
    if (!isExecutionSettings(next)) throw new Error('Invalid execution settings');
    await browser.storage.local.set({ [key]: next });
    return next;
  });
}
