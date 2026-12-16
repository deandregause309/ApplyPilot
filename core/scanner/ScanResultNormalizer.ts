import type { ScannedField } from '../../models/field';
import { maxFields, scanSchemaVersion, type ScanResult, type ScanSection } from '../../models/scanner';
import { detectApplication } from '../detection/ApplicationDetector';
import type { resolveAdapter } from '../ats/AdapterRegistry';
import type { traverse } from './DOMTraverser';
import type { createLocatorGenerator } from './SelectorGenerator';
import { enrichJobMetadata } from '../ats/JobContext';
import { traceScan } from '../../lib/messaging/ScanTrace';

function embeddedApplicationUrl(frame: HTMLIFrameElement) {
  const src = frame.getAttribute('src');
  if (!src || frame.hidden || frame.getAttribute('aria-hidden') === 'true') return;
  try {
    const url = new URL(src, frame.ownerDocument.URL);
    if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2000) return;
    if (/\b(?:job |employment )?application\b/i.test(frame.title) ||
      /\/(?:apply|application|embed\/job_app)(?:\/|$)/i.test(url.pathname)) return url.href;
  } catch { /* Invalid URLs cannot identify an application. */ }
}

export function normalizeScanResult({ document, scanId, start, fields, sections, dom, candidateLimitReached, skippedFields = 0, getLocators, integration }: {
  document: Document;
  scanId: string;
  start: number;
  fields: ScannedField[];
  sections: ScanSection[];
  dom: ReturnType<typeof traverse>;
  candidateLimitReached: boolean;
  skippedFields?: number;
  getLocators: ReturnType<typeof createLocatorGenerator>;
  integration: ReturnType<typeof resolveAdapter>;
}): ScanResult {
  const { platform, status, forms, mappingScope, job: adapterJob } = integration;
  const warnings: string[] = [];
  let enrichment: ReturnType<typeof enrichJobMetadata> | undefined;
  let jobContextIncomplete = false;
  const jobContextFailure = (error: unknown) => {
    if (!jobContextIncomplete) traceScan('job-context-failed', { scanId, code: 'JOB_CONTEXT_UNAVAILABLE' }, error);
    jobContextIncomplete = true;
  };
  try {
    enrichment = enrichJobMetadata(document, platform.id, adapterJob, jobContextFailure);
  } catch (error) {
    jobContextFailure(error);
  }
  if (jobContextIncomplete) warnings.push('Some job details could not be read. Detected fields are still available.');
  const job = enrichment?.job ?? adapterJob;
  const jobContext = enrichment?.jobContext;
  if (skippedFields) warnings.push(`${skippedFields} form ${skippedFields === 1 ? 'field could' : 'fields could'} not be read. Check the form for missing fields.`);
  if (dom.truncated || fields.length === maxFields || candidateLimitReached) warnings.push('The scan reached its traversal or field limit.');
  if (dom.frames.some((frame) => !frame.accessible)) warnings.push('Some embedded frames were inaccessible and were skipped.');
  const requiredCount = fields.filter((field) => field.required).length;
  const application = detectApplication(document, fields.filter(({ frameId }) => frameId === 'main'), platform);
  if (application.status !== 'detected') {
    const frameFields = new Map<string, ScannedField[]>();
    for (const field of fields) {
      if (field.frameId === 'main') continue;
      const list = frameFields.get(field.frameId) ?? [];
      list.push(field);
      frameFields.set(field.frameId, list);
    }
    const embedded = dom.roots.flatMap(({ root, frameId }) => root.nodeType === 9 && frameFields.has(frameId) ?
      [detectApplication(root as Document, frameFields.get(frameId)!, platform)] : [])
      .find(({ status }) => status === 'detected');
    if (embedded) {
      application.status = embedded.status;
      application.confidence = embedded.confidence;
      application.title ??= embedded.title;
      application.company ??= embedded.company;
      application.location ??= embedded.location;
    }
  }
  if (adapterJob && platform.id !== 'greenhouse') {
    application.title = job?.title?.value ?? null;
    application.company = job?.company?.value ?? null;
  } else {
    application.title = job?.title?.value ?? application.title;
    application.company = job?.company?.value ?? application.company;
  }
  application.location = job?.location?.value ?? application.location ?? null;
  if (forms) {
    application.status = forms.size && fields.some((field) => field.visible) ? 'detected' : forms.size ? 'possible' : 'none';
    application.confidence = application.status === 'detected' ? 'high' : application.status === 'possible' ? 'medium' : 'low';
  }
  const result: ScanResult = {
    schemaVersion: scanSchemaVersion, id: scanId, scannedAt: new Date().toISOString(), durationMs: 0,
    application, platform, adapter: status, sections, fields, warnings,
    ...(mappingScope ? { mappingScope } : {}),
    ...(job && Object.keys(job).length ? { job } : {}),
    ...(jobContext && Object.keys(jobContext).length ? { jobContext } : {}),
    frames: [{ id: 'main', parentId: null, access: 'accessible', locator: null }, ...dom.frames.map(({ frame, parent, id, accessible }) => ({
      id, parentId: parent.frameId, access: accessible ? 'accessible' as const : 'inaccessible' as const,
      locator: getLocators(frame, parent.shadowPath, null, null)[0] ?? null,
      ...(!accessible && { applicationUrl: embeddedApplicationUrl(frame) }),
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
