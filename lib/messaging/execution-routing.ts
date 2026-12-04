import { browser } from 'wxt/browser';
import { profileRepository } from '../storage/profiles';
import { executionReply, isExecutionReply, type ExecutionCommand, type ExecutionRequest } from './execution';
import { restrictedPage } from './scan-routing';
import { callingCode } from '../../core/ats/GreenhouseOptions';

export async function routeExecution(request: ExecutionRequest, owner: string | undefined) {
  const { tabId, windowId, profileId, profileUpdatedAt, requestId, scope, action } = request;
  const reply = (issue: Parameters<typeof executionReply>[1]) => executionReply(requestId, issue);
  if (!owner) return reply('INVALID_REQUEST');
  const cleanup = action === 'stop' || action === 'finish';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!cleanup) {
      const [tab] = await browser.tabs.query({ active: true, windowId });
      if (tab?.id !== tabId || tab.status === 'loading') return reply('TAB_CHANGED');
      if (restrictedPage(tab.url)) return reply('NO_ACCESS');
      if (tab.url && new URL(tab.url).origin !== request.scope.origin) return reply('STALE_PLAN');
    }
    if (action === 'begin' || action === 'step') {
      const profiles = await profileRepository.read();
      const profile = profiles.profiles.find((item) => item.id === profileId && item.updatedAt === profileUpdatedAt);
      if (profiles.activeProfileId !== profileId || !profile) return reply('PROFILE_CHANGED');
      if (action === 'step' && request.operation.value.type === 'text' && request.operation.value.expectedCallingCode !== undefined &&
        request.operation.value.expectedCallingCode !== callingCode(profile.personal.countryCallingCode)) return reply('INVALID_REQUEST');
    }
    const { sessionId, planId, pageId, scanId, origin } = scope;
    const base = { type: 'applypilot/execution-command' as const, owner, requestId, scope: { sessionId, planId, pageId, scanId, origin } };
    let command: ExecutionCommand;
    switch (action) {
      case 'begin': {
        const { retries, operationTimeout, verificationTimeout, highlightFailures, rescan, detailedReports } = request.settings;
        command = { ...base, action, settings: { retries, operationTimeout, verificationTimeout, highlightFailures, rescan, detailedReports },
          approved: request.approved.map(({ id, fieldId, frameId, kind, reviewed, overwrite }) => ({ id, fieldId, frameId, kind, reviewed, overwrite })) };
        break;
      }
      case 'step': {
        const { id, fieldId, frameId, kind, reviewed, overwrite, value } = request.operation;
        const projected = value.type === 'text' ? { type: value.type, text: value.text,
          ...(value.expectedCallingCode ? { expectedCallingCode: value.expectedCallingCode } : {}) } :
          value.type === 'checked' ? { type: value.type, checked: value.checked } :
          value.type === 'options' ? { type: value.type, ids: value.ids } :
          { type: value.type, answer: value.answer, semantic: value.semantic };
        command = { ...base, action, operation: { id, fieldId, frameId, kind, reviewed, overwrite, value: projected } };
        break;
      }
      case 'undo': command = { ...base, action, operationId: request.operationId }; break;
      default: command = { ...base, action };
    }
    const response: unknown = await Promise.race([
      browser.tabs.sendMessage(tabId, command, { frameId: 0 }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), 4200); }),
    ]);
    if (!isExecutionReply(response) || response.requestId !== requestId) return reply('DISCONNECTED');
    if (response.result && (response.result.sessionId !== request.scope.sessionId ||
      (action === 'step' && response.result.id !== request.operation.id) ||
      (action === 'undo' && response.result.id !== request.operationId))) return reply('INVALID_REQUEST');
    return response;
  } catch {
    return reply(action === 'begin' ? 'NO_ACCESS' : 'DISCONNECTED');
  } finally { clearTimeout(timer); }
}
