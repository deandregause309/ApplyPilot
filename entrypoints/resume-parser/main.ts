import { browser } from 'wxt/browser';
import { prepareDocument } from '../../core/documents/DocumentService';
import { documentByteLimit, MiB } from '../../models/document';
import { base64Limit, parseResumeType, type ResumeParse } from '../../lib/messaging/application-resume';

browser.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.id !== browser.runtime.id || sender.tab || sender.url !== browser.runtime.getURL('/background.js') ||
    !message || typeof message !== 'object' || (message as Partial<ResumeParse>).type !== parseResumeType) return;
  const { base64, filename, mime, size, maxMiB, profileId } = message as ResumeParse;
  if (typeof base64 !== 'string' || typeof filename !== 'string' || typeof mime !== 'string' ||
    typeof profileId !== 'string' || !Number.isSafeInteger(size) || !Number.isSafeInteger(maxMiB) ||
    size <= 0 || size > Math.min(maxMiB * MiB, documentByteLimit) ||
    base64.length > base64Limit || base64.length !== 4 * Math.ceil(size / 3)) { respond(null); return; }
  void (async () => {
    const decoded = atob(base64);
    if (decoded.length !== size) throw new Error('The selected file could not be read.');
    const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    const { metadata } = await prepareDocument(new File([bytes], filename, { type: mime }), profileId, 'RESUME', maxMiB, () => {});
    return { document: metadata };
  })().then(respond, (error: unknown) => respond({ error: error instanceof Error ? error.message : 'Local resume parsing failed.' }));
  return true;
});
