import type { ScannedField } from '../../models/field';
import { maxFields, type ScanSection } from '../../models/scanner';
import { createElementRegistry } from './ElementRegistry';
import { discoverFields } from './FieldDetector';
import { groupDateRanges, groupFields } from './FieldGroupDetector';
import { createMetadataExtractor } from './MetadataExtractor';
import { normalizeScanResult } from './ScanResultNormalizer';
import { sectionFor } from './SectionDetector';
import { createLocatorGenerator } from './SelectorGenerator';
import { createVisibilityDetector } from './VisibilityDetector';

export function createFormScanner() {
  const registry = createElementRegistry();
  const { idFor, groupId } = registry;

  function scan(document: Document) {
    const start = performance.now();
    const scanId = crypto.randomUUID();
    const vision = createVisibilityDetector();
    const getLocators = createLocatorGenerator();
    const { candidates, byElement, dom, candidateLimitReached } = discoverFields(document, idFor, vision);
    const extractMetadata = createMetadataExtractor({ vision, idFor, getLocators, byElement });
    const targets = new Map<string, Element>();
    const liveFields = new Map<string, NonNullable<ReturnType<typeof extractMetadata>>>();
    const sectionElements = new Map<string, Element>();
    const sections = new Map<string, ScanSection>();
    const fields: ScannedField[] = [];

    for (const logical of groupFields(candidates, idFor, groupId)) {
      if (fields.length >= maxFields) break;
      const section = sectionFor(logical.candidate.element);
      const metadata = extractMetadata(logical, section, scanId, fields.length);
      if (!metadata) continue;
      const { field, target } = metadata;
      targets.set(field.id, target);
      liveFields.set(field.id, metadata);
      if (section && field.sectionId) {
        sectionElements.set(field.sectionId, section.element);
        sections.set(field.sectionId, { id: field.sectionId, label: section.label, frameId: field.frameId });
      }
      fields.push(field);
    }
    groupDateRanges(fields, sectionElements, groupId);
    const result = normalizeScanResult({ document, scanId, start, fields, sections: [...sections.values()], dom, candidateLimitReached, getLocators });
    registry.replaceTargets(targets);
    return { result, roots: dom.roots, frames: dom.frames, liveFields };
  }

  return { scan, clear: registry.clear, resolve: registry.resolve };
}
