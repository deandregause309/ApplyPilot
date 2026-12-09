import type { ScanSnapshot } from '../execution/ElementResolver';

function content({ result }: ScanSnapshot) {
  const { application, platform, job, jobContext, mappingScope, sections, fields, frames, warnings, adapter } = result;
  return JSON.stringify({
    application, platform, job, jobContext, mappingScope, sections, warnings,
    adapter: adapter && { ...adapter, durationMs: undefined },
    frames: frames.map((frame) => ({ ...frame, locator: undefined })),
    fields: fields.map((field) => ({
      ...field, scanId: undefined, locators: undefined, visibility: field.visible ? 'rendered' : field.visibility,
      options: field.options.map((option) => ({ ...option, locator: undefined })),
    })),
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
