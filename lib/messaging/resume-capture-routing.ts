import { browser } from 'wxt/browser';
import { normalizeApplicationUrl } from '../../core/applications/identity';
import { sameApplicationResumeScope, type ApplicationResume } from '../../models/application-resume';
import { documentMimes, MiB, type ApplicantDocument } from '../../models/document';
import { readGenerationPreferences } from '../storage/ai';
import { readDocumentPreferences } from '../storage/documents';
import { readTabResumes, updateTabResumes } from '../storage/application-resumes';
import { profileRepository } from '../storage/profiles';
import { parseResumeType, resumeCaptureTimeout, type ResumeCapture, type ResumeParse } from './application-resume';
import { isSecureApplicationOrigin } from './execution';
import { applicationJobKey, type ApplicationJob } from '../../core/ai/ApplicationQueue';
import { readQueueRecord } from '../storage/application-queue';

const parserPath = '/resume-parser.html';
let opening: Promise<void> | undefined;

async function openParser() {
  opening ??= (async () => {
    const contexts = await browser.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [browser.runtime.getURL(parserPath)] });
    if (!contexts.length) await browser.offscreen.createDocument({ url: parserPath, reasons: ['DOM_PARSER', 'WORKERS'],
      justification: 'Read user-selected resume documents locally with DOMParser and the PDF worker.' });
  })().finally(() => { opening = undefined; });
  await opening;
}

function insufficientFile(filename: string, size: number, maxMiB: number) {
  if (!size) return 'The selected resume is empty.';
  if (size > maxMiB * MiB) return `The resume exceeds the ${maxMiB} MB local limit.`;
  if (!Object.hasOwn(documentMimes, filename.split('.').pop()?.toLowerCase() ?? '')) return 'Choose a PDF, DOCX, or UTF-8 TXT resume.';
}

export async function routeResumeCapture(message: ResumeCapture, sender: Parameters<Parameters<typeof browser.runtime.onMessage.addListener>[0]>[1]) {
  const { tab, frameId, documentId, url } = sender;
  if (sender.id !== browser.runtime.id || tab?.id === undefined || frameId !== 0 || !documentId ||
    sender.documentLifecycle && sender.documentLifecycle !== 'active' ||
    normalizeApplicationUrl(url) !== message.pageUrl || !isSecureApplicationOrigin(new URL(message.pageUrl).origin)) return false;
  const currentTab = await browser.tabs.get(tab.id);
  if (currentTab.url && normalizeApplicationUrl(currentTab.url) !== message.pageUrl) return false;

  const [profiles, preferences, ai, state, job] = await Promise.all([
    profileRepository.read(), readDocumentPreferences(), readGenerationPreferences(), readTabResumes(tab.id),
    message.action === 'observe' && !message.userSelected ? readQueueRecord<ApplicationJob>(applicationJobKey(tab.id)) : undefined,
  ]);
  const attachmentOwner = state.attachment?.revision === message.revision && state.attachment.browserDocumentId === documentId ?
    state.attachment.scope.profileId : undefined;
  const registeredOwner = job?.pageId === message.pageId && job.applicationId === message.applicationId &&
    job.applicationUrl === message.pageUrl ? job.applicantProfileId : undefined;
  const profileId = message.action === 'observe' && message.userSelected ? profiles.activeProfileId :
    attachmentOwner ?? registeredOwner ?? profiles.activeProfileId;
  if (!profileId || !profiles.profiles.some(({ id }) => id === profileId)) return false;
  if (!profileId) return false;
  const scope = { tabId: tab.id, pageId: message.pageId, applicationId: message.applicationId, pageUrl: message.pageUrl, profileId };
  const enabled = ai.includeResume;

  if (message.action === 'observe') {
    const { revision, selection, observedAt, filename, mime, size, userSelected } = message;
    const issue = selection === 'file' && enabled ? insufficientFile(filename!, size!, preferences.maxMiB) : undefined;
    const status = selection === 'removed' ? 'removed' : selection === 'unavailable' ? 'unavailable' :
      !enabled ? 'detected' : issue ? 'failed' : 'extracting';
    const stored = await updateTabResumes(tab.id, (state) => {
      const previous = state.attachment;
      const samePage = previous && previous.browserDocumentId === documentId &&
        sameApplicationResumeScope({ ...previous.scope, profileId }, scope);
      if (samePage && previous.scope.profileId !== profileId && !userSelected) return;
      if (samePage && previous.capturedAt > observedAt) return;
      if (samePage && selection === 'unavailable' && previous.status !== 'removed' &&
        (!filename || !previous.filename || filename === previous.filename)) return;
      if (samePage && selection === 'removed' && previous.status === 'removed') return;
      if (samePage && previous.revision === revision && (previous.status === status && status !== 'extracting' || previous.status === 'ready' ||
        previous.status === 'failed' || previous.status === 'extracting' && Date.now() - previous.capturedAt < resumeCaptureTimeout)) return;
      const attachment: ApplicationResume = { scope, browserDocumentId: documentId, source: 'ATTACHED', revision, status,
        capturedAt: observedAt, filename, size, mime, replaced: Boolean(samePage && previous.revision !== revision && previous.status !== 'removed'),
        message: issue };
      return { next: { ...state, attachment }, result: status === 'extracting' };
    });
    return stored === true;
  }

  const { attachment } = state;
  if (!attachment || attachment.browserDocumentId !== documentId || !sameApplicationResumeScope(attachment.scope, scope) ||
    attachment.revision !== message.revision || attachment.status !== 'extracting' || !attachment.filename ||
    !attachment.size || !enabled) return false;
  const finish = async (document: ApplicantDocument | undefined, error?: string) => {
    const allowed = (await readGenerationPreferences()).includeResume;
    return updateTabResumes(scope.tabId, (state) => {
      if (state.attachment?.revision !== attachment.revision || state.attachment.status !== 'extracting') return;
      return { next: { ...state, attachment: { ...attachment,
        status: !allowed ? 'detected' : document?.extraction.status === 'ready' ? 'ready' : 'failed',
        document: allowed ? document : undefined, message: allowed ? error ?? document?.extraction.warnings[0] : undefined } }, result: true };
    });
  };
  if (message.action === 'failed') return finish(undefined, 'The selected resume could not be read. Select the file again.');
  if (message.base64.length !== 4 * Math.ceil(attachment.size / 3) || attachment.size > preferences.maxMiB * MiB) {
    return finish(undefined, 'The selected resume could not be transferred in full.');
  }
  try {
    await openParser();
    const response = await browser.runtime.sendMessage({ type: parseResumeType, profileId, filename: attachment.filename,
      mime: attachment.mime ?? '', size: attachment.size, maxMiB: preferences.maxMiB, base64: message.base64 } satisfies ResumeParse) as
      { document?: ApplicantDocument; error?: string } | null;
    return finish(response?.document, response?.error ?? (response?.document ? undefined : 'Local resume parsing failed.'));
  } catch {
    return finish(undefined, 'Local resume parsing failed. Select the file again or choose a local fallback.');
  }
}
