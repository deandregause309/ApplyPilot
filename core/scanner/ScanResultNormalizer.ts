import type { ScannedField } from '../../models/field';
import { maxFields, scanSchemaVersion, type ScanResult, type ScanSection } from '../../models/scanner';
import { detectApplication } from '../detection/ApplicationDetector';
import type { resolveAdapter } from '../ats/AdapterRegistry';
import type { traverse } from './DOMTraverser';
import type { createLocatorGenerator } from './SelectorGenerator';

export function normalizeScanResult({ document, scanId, start, fields, sections, dom, candidateLimitReached, getLocators, integration }: {
  document: Document;
  scanId: string;
  start: number;
  fields: ScannedField[];
  sections: ScanSection[];
  dom: ReturnType<typeof traverse>;
  candidateLimitReached: boolean;
  getLocators: ReturnType<typeof createLocatorGenerator>;
  integration: ReturnType<typeof resolveAdapter>;
}): ScanResult {
  const { platform, status, forms, mappingScope } = integration;
  const warnings: string[] = [];
  if (dom.truncated || fields.length === maxFields || candidateLimitReached) warnings.push('The scan reached its traversal or field limit.');
  if (dom.frames.some((frame) => !frame.accessible)) warnings.push('Some embedded frames were inaccessible and were skipped.');
  const requiredCount = fields.filter((field) => field.required).length;
  const application = detectApplication(document, fields, platform);
  if (forms) {
    application.status = forms.size && fields.some((field) => field.visible) ? 'detected' : forms.size ? 'possible' : 'none';
    application.confidence = application.status === 'detected' ? 'high' : application.status === 'possible' ? 'medium' : 'low';
  }
  const result: ScanResult = {
    schemaVersion: scanSchemaVersion, id: scanId, scannedAt: new Date().toISOString(), durationMs: 0,
    application, platform, adapter: status, sections, fields, warnings,
    ...(mappingScope ? { mappingScope } : {}),
    frames: [{ id: 'main', parentId: null, access: 'accessible', locator: null }, ...dom.frames.map(({ frame, parent, id, accessible }) => ({
      id, parentId: parent.frameId, access: accessible ? 'accessible' as const : 'inaccessible' as const,
      locator: getLocators(frame, parent.shadowPath, null, null)[0] ?? null,
    }))],
    counts: { total: fields.length, required: requiredCount, optional: fields.length - requiredCount,
      files: fields.filter((field) => field.type === 'file').length, unsupported: fields.filter((field) => field.type === 'unsupported').length },
  };
  result.durationMs = Math.round((performance.now() - start) * 10) / 10;
  return result;
}

export function sanitizedScanJson(result: ScanResult) {
  // A debug export contains only extension-generated structure and enums. Site-authored
  // labels, IDs, option text, URLs and selectors can themselves contain personal data.
  return JSON.stringify({
    schemaVersion: result.schemaVersion, id: result.id, scannedAt: result.scannedAt, durationMs: result.durationMs,
    application: { status: result.application.status, confidence: result.application.confidence },
    platform: { id: result.platform.id, confidence: result.platform.confidence }, counts: result.counts,
    frames: result.frames.map(({ id, parentId, access }) => ({ id, parentId, access })),
    fields: result.fields.map((field) => ({
      id: field.id, scanId: field.scanId, frameId: field.frameId, sectionId: field.sectionId, groupId: field.groupId,
      type: field.type, labelSource: field.labelSource, visible: field.visible, visibility: field.visibility, required: field.required,
      disabled: field.disabled, readOnly: field.readOnly, order: field.order, source: field.source, confidence: field.confidence,
      optionsStatus: field.optionsStatus, optionsCount: field.options.length, warningCount: field.warnings.length,
    })),
    warningCount: result.warnings.length,
  }, null, 2);
}
