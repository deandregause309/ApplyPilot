import { browser } from 'wxt/browser';
import { profileRepository } from '../storage/profiles';
import { contentResponseMs, executionEnvelope, executionProtocolVersion, executionReply,
  isExecutionReply, isSecureApplicationOrigin, type ExecutionCommand, type ExecutionRecoveryRequest, type ExecutionRequest } from './execution';
import { restrictedPage, routeScan } from './scan-routing';
import { callingCode } from '../../core/ats/GreenhouseOptions';
import { traceExecution, transportError, transportIssue } from './ExecutionTrace';
import type { ExecutionStage, OperationStatus, TransportCode } from '../../models/execution';
import { documentRepository, readDocumentPreferences } from '../storage/documents';
import { expectAttachmentTarget } from './attachment-target';
import { MiB } from '../../models/document';
import { resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { readApplicationResumes } from '../storage/application-resumes';
import { applicationResumeIdentity } from '../../core/documents/ApplicationResumeIdentity';
import { applicationId } from '../../core/classification/ApplicationQuestions';
import { readGenerationPreferences } from '../storage/ai';
import { normalizeApplicationUrl } from '../../core/applications/identity';
import { mappingRepository } from '../storage/classification';
import { defaultSavedAnswerPreferences } from '../../models/saved-answer';
import { contextualScope, resumeAnswerContext, savedContextWarning, savedScopeWarning } from '../../core/classification/SavedAnswerContext';
import { normalizeMultiline } from '../../core/classification/FreeText';

function encodeBinary(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16_384) parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 16_384)));
  return btoa(parts.join(''));
}

export async function routeExecution(request: ExecutionRequest | ExecutionRecoveryRequest, owner: string, background: boolean | 'profile' = false) {
  const backgroundText = background === true;
  const { tabId, windowId, profileId, profileUpdatedAt, requestId, scope, action } = request;
  let stage: ExecutionStage = 'WORKER_RECEIVED';
  const reply = (issue: Parameters<typeof executionReply>[1], code?: TransportCode) =>
    executionReply(requestId, issue, null, { stage, ...(code ? { code } : {}) });
  const cleanup = action === 'stop' || action === 'finish';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let target: ReturnType<typeof expectAttachmentTarget> | undefined;
  let pageUrl: string | undefined;
  try {
    if (action === 'recover' && !backgroundText) return reply('INVALID_PAYLOAD');
    if (backgroundText && (action === 'begin' && request.approved.some(({ kind, overwrite }) =>
      overwrite || !['SET_TEXTAREA', 'SET_CONTENTEDITABLE'].includes(kind)) ||
      action === 'step' && (request.operation.overwrite || !['SET_TEXTAREA', 'SET_CONTENTEDITABLE'].includes(request.operation.kind)))) return reply('INVALID_PAYLOAD');
    if (Date.now() >= request.expiresAt) return reply('REQUEST_EXPIRED');
    if ((action === 'begin' || action === 'step') && !isSecureApplicationOrigin(scope.origin)) return reply('INSECURE_PAGE');
    if (!cleanup) {
      const tab = background ? await browser.tabs.get(tabId) : (await browser.tabs.query({ active: true, windowId }))[0];
      // A loading subframe does not change the document. The content script also verifies the page and scan IDs.
      if (tab?.id !== tabId || tab.windowId !== windowId || tab.discarded || tab.pendingUrl && tab.pendingUrl !== tab.url) return reply('TAB_CHANGED');
      if (restrictedPage(tab.url)) return reply('NO_ACCESS');
      if (tab.url && new URL(tab.url).origin !== request.scope.origin) return reply('DOCUMENT_CHANGED');
      pageUrl = normalizeApplicationUrl(tab.url);
    }
    if (action === 'begin' || action === 'step') {
      const profiles = await profileRepository.read();
      const profile = profiles.profiles.find((item) => item.id === profileId && item.updatedAt === profileUpdatedAt);
      if (!profile || !background && profiles.activeProfileId !== profileId) return reply('PROFILE_CHANGED');
      if (action === 'step' && request.operation.value.type === 'text' && request.operation.value.expectedCallingCode !== undefined &&
        request.operation.value.expectedCallingCode !== callingCode(profile.personal.countryCallingCode)) return reply('PROFILE_CHANGED');
      const textValue = action === 'step' && request.operation.value.type === 'text' ? request.operation.value : undefined;
      const documentState = textValue && (textValue.savedAnswer || textValue.documentContextRevision !== undefined) ?
        await resolveExecutionResume(tabId, windowId, scope, pageUrl, profileId) : undefined;
      if (textValue && (textValue.savedAnswer || textValue.documentContextRevision !== undefined) && !documentState) {
        return reply('DOCUMENT_CONTEXT_CHANGED');
      }
      if (textValue?.savedAnswer) {
        const { id, revision, match } = textValue.savedAnswer;
        const answer = profile.savedAnswers.find((item) => item.id === id && item.updatedAt === revision);
        const metadata = answer?.library;
        const preferences = (await mappingRepository.read()).settings.savedAnswers ?? defaultSavedAnswerPreferences;
        if (!answer || !preferences.enabled || metadata?.archived || metadata?.enabled === false ||
          normalizeMultiline(answer.answer) !== textValue.text && answer.answer.trim() !== textValue.text) return reply('STALE_PLAN');
          if (action === 'step' && !request.operation.reviewed && (!metadata || metadata.source === 'LEGACY')) return reply('STALE_PLAN');
        if (metadata && metadata.source !== 'LEGACY') {
          if (savedScopeWarning(answer) || action === 'step' && !request.operation.reviewed && (!metadata.approved ||
            contextualScope(answer.question, answer.answer) || !(match === 'EXACT' && preferences.exact || match === 'NORMALIZED' && preferences.normalized))) {
            return reply('STALE_PLAN');
          }
          if ((match === 'SIMILAR' || match === 'PARTIAL') && !preferences.similar) return reply('STALE_PLAN');
          if (savedContextWarning(answer, profile, resumeAnswerContext(documentState?.savedResume), preferences.freshnessDays)) return reply('STALE_PLAN');
        }
      }
      if (textValue?.documentContextRevision !== undefined &&
        textValue.documentContextRevision !== (documentState?.context?.revision ?? '')) {
        return reply('DOCUMENT_CONTEXT_CHANGED');
      }
    }
    const { sessionId, planId, pageId, scanId, origin } = scope;
    const expiresAt = Math.min(request.expiresAt, Date.now() + contentResponseMs);
    const base = { type: 'applypilot/execution-command' as const, owner, requestId, protocol: executionProtocolVersion,
      expiresAt, scope: { sessionId, planId, pageId, scanId, origin } };
    let documentId: string | undefined;
    let attachedId: string | undefined;
    const timeout = Symbol();
    const deliver = (command: ExecutionCommand, documentId?: string) => Promise.race([
      browser.tabs.sendMessage(tabId, command, documentId ? { documentId } : { frameId: 0 }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(timeout), Math.max(0, expiresAt - Date.now())); }),
    ]).finally(() => clearTimeout(timer));
    let command: ExecutionCommand;
    switch (action) {
      case 'begin': {
        const { retries, operationTimeout, verificationTimeout, highlightFailures, rescan, detailedReports, dropdowns } = request.settings;
        command = { ...base, action, ...(backgroundText && { backgroundText: true }),
          ...(background === 'profile' && { backgroundProfile: true }),
          settings: { retries, operationTimeout, verificationTimeout, highlightFailures, rescan, detailedReports, dropdowns },
          approved: request.approved.map(({ id, fieldId, frameId, kind, reviewed, overwrite, attachment }) =>
            ({ id, fieldId, frameId, kind, reviewed, overwrite, ...(attachment ? { attachment } : {}) })) };
        break;
      }
      case 'step': {
        const { id, fieldId, frameId, kind, reviewed, overwrite, value, attachment } = request.operation;
        if (value.type === 'document') {
          const { reference } = value;
          const failure = (status: OperationStatus) => {
            const time = Date.now();
            return executionReply(requestId, null, { id, fieldId, frameId, sessionId, status, handler: null, startedAt: time,
              completedAt: time, durationMs: 0, attempts: 0, verificationMs: 0, verification: 'unavailable', validation: 'unavailable',
              undo: false, error: status }, { stage: 'WORKER_VALIDATED' });
          };
          try {
            const preferences = await readDocumentPreferences();
            if ((reference.category === 'RESUME' ? !preferences.attachResume : !preferences.attachCoverLetter) ||
              overwrite && preferences.protectExisting) return failure('ATTACHMENT_UNAVAILABLE');
            const stored = await documentRepository.selected(profileId, reference.category);
            if (!stored || stored.metadata.id !== reference.documentId || stored.metadata.checksum !== reference.checksum ||
              stored.metadata.size > preferences.maxMiB * MiB) return failure('ATTACHMENT_UNAVAILABLE');
            const operation = { id, fieldId, frameId, kind, reviewed, overwrite, attachment, value: { type: 'document' as const, reference } };
            target = expectAttachmentTarget(requestId, tabId, origin);
            const checked = await deliver({ ...base, action: 'check-file', operation });
            if (checked === timeout) return reply('CONTENT_TIMEOUT');
            if (!isExecutionReply(checked) || checked.requestId !== requestId) return reply('UNEXPECTED_REPLY');
            if (checked.issue || checked.result) return checked;
            documentId = target.target.documentId;
            if (!documentId) return reply('DOCUMENT_CHANGED');
            const buffer = await stored.binary.arrayBuffer();
            const active = await documentRepository.selected(profileId, reference.category);
            const profiles = await profileRepository.read();
            const tab = background ? await browser.tabs.get(tabId) : (await browser.tabs.query({ active: true, windowId }))[0];
            if (tab?.id !== tabId || tab.windowId !== windowId || tab.discarded || tab.status === 'loading') return reply('TAB_CHANGED');
            if (!background && profiles.activeProfileId !== profileId || !profiles.profiles.some((profile) => profile.id === profileId &&
              profile.updatedAt === profileUpdatedAt)) return reply('PROFILE_CHANGED');
            if (active?.metadata.id !== stored.metadata.id || active.metadata.checksum !== reference.checksum) return failure('ATTACHMENT_UNAVAILABLE');
            const { filename, mime, size, checksum } = stored.metadata;
            attachedId = stored.metadata.id;
            command = { ...base, action, operation: { ...operation, value: { ...operation.value,
              payload: { filename, mime, size, checksum, base64: encodeBinary(buffer) } } } };
          } catch { return failure('ATTACHMENT_UNAVAILABLE'); }
          break;
        }
        const projected = value.type === 'text' ? { type: value.type, text: value.text,
          ...(value.expectedCallingCode ? { expectedCallingCode: value.expectedCallingCode } : {}) } :
          value.type === 'checked' ? { type: value.type, checked: value.checked } :
          value.type === 'options' ? { type: value.type, ids: value.ids, partial: value.partial } :
          { type: value.type, answer: value.answer, semantic: value.semantic, country: value.country, additional: value.additional };
        command = { ...base, action, operation: { id, fieldId, frameId, kind, reviewed, overwrite, value: projected } };
        break;
      }
      case 'undo': case 'recover': command = { ...base, action, operationId: request.operationId }; break;
      default: command = { ...base, action };
    }
    stage = 'WORKER_VALIDATED';
    traceExecution(requestId, stage);
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) return reply('REQUEST_EXPIRED');
    stage = 'CONTENT_DISPATCHED';
    traceExecution(requestId, stage);
    const response: unknown = await deliver(command, documentId);
    if (response === timeout) { traceExecution(requestId, 'TRANSPORT_FAILURE', 'CONTENT_TIMEOUT'); return reply('CONTENT_TIMEOUT'); }
    if (response == null) return reply('CONTENT_UNAVAILABLE');
    const envelope = executionEnvelope(response, 'applypilot/execution-reply');
    if (envelope?.requestId === requestId && !envelope.compatible) return reply('PROTOCOL_MISMATCH');
    if (!isExecutionReply(response) || response.requestId !== requestId) return reply('UNEXPECTED_REPLY');
    if (response.result && (response.result.sessionId !== request.scope.sessionId ||
      (action === 'step' && (response.result.id !== request.operation.id || response.result.fieldId !== request.operation.fieldId ||
        response.result.frameId !== request.operation.frameId)) ||
      ((action === 'undo' || action === 'recover') && response.result.id !== request.operationId))) return reply('UNEXPECTED_REPLY');
    if (action === 'step' && request.operation.value.type === 'text' && request.operation.value.savedAnswer &&
      response.result?.status === 'FILLED' && response.result.verification === 'verified') {
      const { id, revision } = request.operation.value.savedAnswer;
      await profileRepository.markAnswersUsed(profileId, [{ answerId: id, answerRevision: revision,
        eventId: scope.sessionId + '.' + response.result.id }]).catch(() => {});
    }
    if (attachedId && response.result && ['FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED'].includes(response.result.status)) {
      await documentRepository.update(attachedId, (metadata) => ({ ...metadata, lastUsedAt: new Date().toISOString() })).catch(() => {});
    }
    return response;
  } catch (error) {
    const code = transportError(error);
    traceExecution(requestId, 'TRANSPORT_FAILURE', code);
    return reply(stage === 'CONTENT_DISPATCHED' ? transportIssue(code, 'content') : 'INTERNAL_ERROR', code);
  } finally { target?.done(); clearTimeout(timer); }
}

async function resolveExecutionResume(tabId: number, windowId: number, { pageId, origin }: ExecutionRequest['scope'],
  pageUrl: string | undefined, profileId: string) {
  const [reply, snapshot, preferences, ai] = await Promise.all([
    routeScan({ type: 'applypilot/scanner-request', action: 'latest', tabId, windowId, requestId: crypto.randomUUID() }, 'scanned-tab'),
    documentRepository.list(), readDocumentPreferences(), readGenerationPreferences(),
  ]);
  const scan = reply.state?.latest;
  const url = reply.state?.pageUrl ?? normalizeApplicationUrl(scan?.application.url);
  if (reply.issue || !scan || !url || reply.state?.pageId !== pageId || (pageUrl ? url !== pageUrl : new URL(url).origin !== origin)) return;
  const choices = await readApplicationResumes({ tabId, pageId, pageUrl: url, profileId, applicationId: applicationId(scan, pageId),
    identity: applicationResumeIdentity(scan, url) });
  return resolveApplicationResume(choices, snapshot, profileId, preferences, ai.includeResume);
}
