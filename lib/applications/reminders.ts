import { browser } from 'wxt/browser';
import { applicationRepository, readTrackingPreferences } from '../storage/applications';

const alarmName = 'applypilot-follow-ups';
export function dueReminder(at: number, notifiedAt: number | undefined, now: number) {
  return at <= now && notifiedAt === undefined;
}

export function initializeReminders() {
  const check = () => navigator.locks.request(alarmName, async () => {
    const settings = await readTrackingPreferences();
    const now = Date.now();
    await applicationRepository.removeExpired(settings.retentionDays, now);
    if (!settings.reminders) return;
    for (const entry of await applicationRepository.dueFollowUps(now)) {
      const reminder = entry.followUp;
      if (!reminder || !dueReminder(reminder.at, reminder.notifiedAt, now) || entry.status === 'ARCHIVED') continue;
      // Serialize with reminder edits while checking and delivering the same reminder revision.
      await navigator.locks.request(`application-reminder:${entry.id}`, async () => {
        const current = await applicationRepository.read(entry.id);
        if (!current || current.status === 'ARCHIVED' || current.followUp?.id !== reminder.id ||
          !dueReminder(current.followUp.at, current.followUp.notifiedAt, now) || !(await readTrackingPreferences()).reminders) return;
        await browser.notifications.create(`applypilot-follow-up-${entry.id}`, {
          type: 'basic', iconUrl: browser.runtime.getURL('/icon/128.png'), title: 'ApplyPilot follow-up',
          message: reminder.message || [current.company, current.title].filter(Boolean).join(' · ') || 'Follow up on your application.',
        });
        await applicationRepository.update(entry.id, (record) => {
          if (record.followUp?.id !== reminder.id) return false;
          record.followUp.notifiedAt = now;
        });
      }).catch(() => {});
    }
  });
  async function start() {
    if (!await browser.alarms.get(alarmName)) await browser.alarms.create(alarmName, { periodInMinutes: 1 });
    await check();
  }
  const run = () => { void start().catch(() => {}); };
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === alarmName) void check().catch(() => {});
  });
  browser.runtime.onStartup.addListener(run);
  browser.runtime.onInstalled.addListener(run);
  run();
}
