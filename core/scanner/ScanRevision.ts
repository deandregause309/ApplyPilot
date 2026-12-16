import type { ScanSnapshot } from '../execution/ElementResolver';
import type { OperationRef } from '../../models/execution';
import type { ScannedField } from '../../models/field';

function fieldShape(field: ScannedField) {
  return { ...field, scanId: undefined, locators: undefined, visibility: field.visible ? 'rendered' : field.visibility,
    options: field.options.map((option) => ({ ...option, locator: undefined })) };
}

function content({ result }: ScanSnapshot) {
  const { application, platform, job, jobContext, mappingScope, sections, fields, frames, warnings, adapter } = result;
  return JSON.stringify({
    application, platform, job, jobContext, mappingScope, sections, warnings,
    adapter: adapter && { ...adapter, durationMs: undefined },
    frames: frames.map((frame) => ({ ...frame, locator: undefined })),
    fields: fields.map(fieldShape),
  });
}

export function equivalentExecutionFields(previous: ScanSnapshot, next: ScanSnapshot, approved: readonly OperationRef[]) {
  if (previous.result.application.status !== next.result.application.status || previous.result.application.url !== next.result.application.url ||
    previous.result.platform.id !== next.result.platform.id || previous.result.mappingScope !== next.result.mappingScope ||
    previous.result.adapter?.id !== next.result.adapter?.id) return false;
  return approved.every(({ fieldId }) => {
    const before = previous.liveFields.get(fieldId);
    const after = next.liveFields.get(fieldId);
    return before && after && before.element === after.element && before.target === after.target &&
      before.identity.form === after.identity.form && before.groupContainer === after.groupContainer &&
      before.optionElements.length === after.optionElements.length &&
      before.optionElements.every((option, index) => option === after.optionElements[index]) &&
      JSON.stringify(fieldShape(before.field)) === JSON.stringify(fieldShape(after.field));
  });
}

export function equivalentScan(previous: ScanSnapshot, next: ScanSnapshot) {
  if (previous.roots.length !== next.roots.length || previous.liveFields.size !== next.liveFields.size ||
    previous.roots.some(({ root }, index) => root !== next.roots[index]?.root)) return false;
  for (const [id, before] of previous.liveFields) {
    const after = next.liveFields.get(id);
    if (!after || before.element !== after.element || before.target !== after.target ||
      before.identity.form !== after.identity.form || before.groupContainer !== after.groupContainer ||
      before.optionElements.length !== after.optionElements.length ||
      before.optionElements.some((option, index) => option !== after.optionElements[index])) return false;
  }
  return content(previous) === content(next);
}
