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
import { resolveAdapter } from '../ats/AdapterRegistry';
import { documentGroup } from '../ats/GreenhouseFields';
import type { AdapterPreferences } from '../../models/ats';

export function createFormScanner() {
  const registry = createElementRegistry();
  const { idFor, groupId } = registry;

  function scan(document: Document, preferences?: AdapterPreferences) {
    const start = performance.now();
    const scanId = crypto.randomUUID();
    const vision = createVisibilityDetector();
    const getLocators = createLocatorGenerator();
    const { candidates, byElement, dom, candidateLimitReached } = discoverFields(document, idFor, vision);
    const integration = resolveAdapter({ document, roots: dom.roots, frames: dom.frames }, preferences);
    const scoped = integration.forms ? candidates.filter(({ form, element }) => form && integration.forms?.has(form) &&
      !(element.matches('input[aria-hidden="true"][tabindex="-1"]:not([type="file"])'))) : candidates;
    const extractMetadata = createMetadataExtractor({ vision, idFor, getLocators, byElement });
    const targets = new Map<string, Element>();
    const liveFields = new Map<string, NonNullable<ReturnType<typeof extractMetadata>>>();
    const sectionElements = new Map<string, Element>();
    const sections = new Map<string, ScanSection>();
    const fields: ScannedField[] = [];
    const documents = new Set<Element>();
    const scopedElements = new Set(scoped.map(({ element }) => element));

    for (const logical of groupFields(scoped, idFor, groupId)) {
      if (fields.length >= maxFields) break;
      const section = sectionFor(logical.candidate.element);
      const control = logical.candidate.backing ?? logical.candidate.element;
      const visibleDocumentGroup = integration.adapter.id === 'greenhouse' && logical.candidate.type === 'file' ? documentGroup(control) : null;
      if (visibleDocumentGroup && (documents.has(control) ||
        logical.candidate.backing && scopedElements.has(control))) continue;
      const metadata = extractMetadata(logical, section, scanId, fields.length, visibleDocumentGroup);
      if (!metadata) continue;
      if (visibleDocumentGroup) documents.add(control);
      const { field, target } = metadata;
      const adapterSection = integration.adapter.sectionFor?.(logical.candidate.element);
      if (adapterSection) {
        field.section = adapterSection.label;
        field.sectionId = idFor(adapterSection.element);
      }
      integration.adapter.enhanceField?.(field, logical.candidate);
      targets.set(field.id, target);
      liveFields.set(field.id, metadata);
      const actualSection = adapterSection ?? section;
      if (actualSection && field.sectionId) {
        sectionElements.set(field.sectionId, actualSection.element);
        sections.set(field.sectionId, { id: field.sectionId, label: actualSection.label, frameId: field.frameId });
      }
      fields.push(field);
    }
    groupDateRanges(fields, sectionElements, groupId);
    const result = normalizeScanResult({ document, scanId, start, fields, sections: [...sections.values()], dom, candidateLimitReached, getLocators, integration });
    registry.replaceTargets(targets);
    return { result, roots: dom.roots, frames: dom.frames, liveFields };
  }

  return { scan, clear: registry.clear, resolve: registry.resolve };
}
