import type { ApplicantDocument } from '../../models/document';
import type { ExecutionSession } from '../../models/execution';
import type { ApplicationRecord, DocumentUsage, EventType, ExecutionSummary, TrackedJob } from '../../models/application';
import type { AutofillPlan } from '../../models/classification';
import type { PreparedOperation } from '../../core/execution/Preflight';
import { addEvent, transition } from '../../core/applications/status';
import { failedOperation } from '../execution/ExecutionCoordinator';
import { applicationRepository, readTrackingPreferences } from '../storage/applications';

export type TrackPreparation = (type: EventType, key: string, edit?: (record: ApplicationRecord, retainEvents: boolean) => boolean | void) => Promise<void>;
export function preparationTracker(job: TrackedJob, profileId: string): TrackPreparation {
  const scope = 'applypilot-preparation:' + JSON.stringify([profileId, job.identity.key]);
  return async (type, key, edit) => {
    await navigator.locks.request(scope, async () => {
      let record = await applicationRepository.find(profileId, job.identity.key);
      if (!record && (type === 'AI_GENERATION_STARTED' || type === 'AUTOFILL_STARTED')) {
        record = await applicationRepository.discover(job, profileId, await readTrackingPreferences());
      }
      if (!record) return;
      return applicationRepository.update(record.id, (item, preferences) => {
        if (item.identity.key !== job.identity.key || item.events.some(({ id }) => id === key)) return false;
        if (edit?.(item, preferences.events) === false) return false;
        const at = Date.now();
        const source = type.startsWith('AI_') ? 'ai' : 'autofill';
        if (type === 'AUTOFILL_STARTED' || type === 'AI_GENERATION_STARTED' || type === 'PREPARATION_STARTED') {
          item.preparedAt ??= at;
          transition(item, 'IN_PROGRESS', source, at, preferences.events);
        }
        addEvent(item, { id: key, type, source, at }, preferences.events);
      });
    }).catch(() => {});
  };
}

export function documentUsage(document: ApplicantDocument, at = Date.now()): DocumentUsage {
  return { id: document.id, filename: document.filename, revision: document.updatedAt, at };
}

export function recordExecution(track: TrackPreparation, session: ExecutionSession, plan: AutofillPlan,
  operations: PreparedOperation[], documents: ApplicantDocument[]) {
  const applied = session.results.filter(({ status, verification }) => status === 'FILLED' && verification === 'verified');
  const filled = new Set(applied.map(({ fieldId }) => fieldId));
  const verified = session.results.filter((result) => !failedOperation(result) && result.verification === 'verified' &&
    !['FILE_SELECTED', 'UPLOAD_PENDING', 'SKIPPED_EXISTING_VALUE'].includes(result.status)).length;
  const outcome: ExecutionSummary['outcome'] = session.status === 'COMPLETED' ? 'AUTOFILL_COMPLETED' : verified ? 'AUTOFILL_PARTIAL' : 'AUTOFILL_FAILED';
  const id = session.scope.sessionId;
  track(outcome, `execution:${id}`, (item) => {
    if (item.executions.some((execution) => execution.id === id)) return false;
    const summary: ExecutionSummary = { id, at: session.completedAt ?? Date.now(), outcome, verified, attempted: session.operations.length,
      saved: plan.entries.flatMap(({ fieldId, savedAnswerId }) => savedAnswerId && filled.has(fieldId) ? [savedAnswerId] : []),
      manual: plan.entries.filter(({ fieldId, source }) => source === 'override' && filled.has(fieldId)).length };
    item.executions = [...item.executions, summary].slice(-1000);
    for (const operation of operations) {
      const reference = operation.operation.attachment;
      const result = session.results.find(({ id }) => id === operation.operation.id);
      const document = documents.find(({ id }) => id === reference?.documentId);
      const attachment = result?.status;
      if (!document || (attachment !== 'FILE_SELECTED' && attachment !== 'UPLOAD_PENDING' && attachment !== 'UPLOAD_CONFIRMED')) continue;
      const snapshot = { ...documentUsage(document), attachment };
      if (reference?.category === 'RESUME') item.attachedResume = snapshot;
      if (reference?.category === 'COVER_LETTER') item.coverLetter = snapshot;
    }
  });
  if (plan.entries.some(({ savedAnswerId }) => savedAnswerId)) track('SAVED_ANSWERS_RESOLVED', `reuse:${id}`);
}
