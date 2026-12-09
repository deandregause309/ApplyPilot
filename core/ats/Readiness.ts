import type { ScanResult } from '../../models/scanner';
import type { ExecutionSession } from '../../models/execution';
import { manualOnly, unresolvedCombobox } from '../execution/ElementResolver';

export function assessReadiness(scan: ScanResult, session: ExecutionSession | null, newlyDetected: ReadonlySet<string>) {
  const operations = new Map(session?.results.map((result) => [result.fieldId, result]));
  const deferred = new Map(session?.deferred.map((item) => [item.id, item]));
  const stale = session?.scope.scanId === scan.id;
  const issues = scan.fields.filter(({ visible }) => visible).flatMap((field) => {
    const result = operations.get(field.id);
    const manual = field.type !== 'file' && manualOnly(field);
    const unsupported = field.type === 'unsupported' || unresolvedCombobox(field) || deferred.get(field.id)?.reason === 'unsupported';
    const attached = field.type === 'file' && field.hasValue === true;
    const completed = !stale && field.hasValue === true;
    const invalid = (stale && result?.validation === 'invalid') || field.invalid === true || field.adapter?.invalid === true;
    const failedAttachment = field.type === 'file' && result?.error && result.status !== 'SKIPPED_EXISTING_VALUE';
    const reason = invalid ? 'Invalid value' :
      field.required && failedAttachment ? 'Attachment was not verified. Check it on the website.' :
      field.required && field.type === 'file' && (stale || !attached) ? 'Required attachment missing or unverified' :
      field.required && unsupported && !attached ? 'Required unsupported control' :
      newlyDetected.has(field.id) ? 'New question requires approval' :
      manual && (!completed || !field.required) ? 'Manual review' :
      deferred.get(field.id)?.reason === 'review' && !completed ? 'Answer requires review' :
      field.required && !completed ? field.hasValue === false && !stale ? 'Required field is empty' : 'Required state unverified' : null;
    return reason ? [{ field, reason }] : [];
  });
  const required = scan.fields.filter((field) => field.required && field.visible);
  const incomplete = new Set(issues.map(({ field }) => field.id));
  const completed = required.filter((field) => !stale && field.hasValue === true && !incomplete.has(field.id)).length;
  const limited = scan.warnings.length > 0 || Boolean(scan.adapter?.warnings.length);
  return { required: required.length, completed, issues, stale,
    allDetectedComplete: !stale && !limited && scan.application.status === 'detected' && required.length === completed };
}
