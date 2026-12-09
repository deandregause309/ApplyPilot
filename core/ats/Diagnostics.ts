import type { ExecutionSession } from '../../models/execution';
import type { ScanResult } from '../../models/scanner';
import { adapterHandlerIds } from '../../models/execution';
import { attachmentCategory } from '../documents/Attachment';

export function adapterDiagnostics(scan: ScanResult, session: ExecutionSession | null, classificationMs: number | null, classifiedFields: number | null = null) {
  const specializedFields = scan.fields.filter((field) => field.adapter?.control).length;
  const results = session?.results ?? [];
  const specialized = results.filter(({ handler }) => adapterHandlerIds.some((id) => id === handler));
  const generic = results.filter(({ handler }) => handler && !adapterHandlerIds.some((id) => id === handler));
  const count = (rows: typeof results) => rows.filter(({ status }) =>
    ['FILLED', 'ALREADY_CORRECT', 'FILE_SELECTED', 'UPLOAD_PENDING', 'UPLOAD_CONFIRMED'].includes(status)).length;
  const failures: Record<string, number> = {};
  for (const { error } of results) {
    if (error) failures[error] = (failures[error] ?? 0) + 1;
  }
  return {
    platform: scan.platform.id, confidence: scan.platform.confidence, adapter: scan.adapter?.id ?? 'generic',
    layout: scan.adapter?.layout ?? 'generic', version: scan.adapter?.version ?? null,
    evidence: scan.adapter?.evidence ?? [], warnings: scan.adapter?.warnings ?? [],
    fields: scan.counts.total, classifiedFields, specializedFields, fileFields: scan.counts.files,
    unsupportedControls: scan.counts.unsupported + scan.fields.filter((field) =>
      field.type === 'file' && (!field.file?.native || !attachmentCategory(field))).length,
    detectionMs: scan.adapter?.durationMs ?? null, scanMs: scan.durationMs, classificationMs,
    executionMs: session?.completedAt == null ? null : session.completedAt - session.startedAt,
    execution: { operations: results.length, successful: count(results), specialized: specialized.length,
      specializedSuccessful: count(specialized), generic: generic.length, genericSuccessful: count(generic), failures,
      verificationFailures: results.filter(({ verification }) => verification === 'rejected').length,
      undoAttempts: session?.restorations.length ?? 0,
      undoSuccessful: session?.restorations.filter(({ status }) => status === 'RESTORED').length ?? 0 },
  };
}
