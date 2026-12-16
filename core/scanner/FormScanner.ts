import { browserId } from '../../lib/browser-id';
import type { ScannedField } from '../../models/field';
import { maxFields, type ScanSection } from '../../models/scanner';
import { createElementRegistry } from './ElementRegistry';
import { discoverFields } from './FieldDetector';
import { groupDateRanges, groupFields, type LogicalField } from './FieldGroupDetector';
import { createMetadataExtractor } from './MetadataExtractor';
import { normalizeScanResult } from './ScanResultNormalizer';
import { sectionFor } from './SectionDetector';
import { createLocatorGenerator } from './SelectorGenerator';
import { createVisibilityDetector } from './VisibilityDetector';
import { resolveAdapter } from '../ats/AdapterRegistry';
import type { AdapterPreferences } from '../../models/ats';
import { readControlState } from './ControlState';
import { manualOnly } from '../execution/ElementResolver';
import { isMultiline } from '../classification/FreeText';
import { sameFieldIdentity, type fieldIdentity } from './FieldIdentity';
import { unique } from './DOM';
import { traceScan } from '../../lib/messaging/ScanTrace';

type TextareaIdentity = { element: Element; identity: ReturnType<typeof fieldIdentity>; id: string };

export function createFormScanner() {
  const registry = createElementRegistry();
  const { idFor, groupId } = registry;
  let valueRevisions = new WeakMap<Element, { state: string; revision: string }>();
  let priorTextareas = new Map<string, TextareaIdentity>();

  function scan(document: Document, preferences?: AdapterPreferences) {
    const start = performance.now();
    const scanId = browserId();
    const vision = createVisibilityDetector();
    const getLocators = createLocatorGenerator();
    const { candidates, byElement, dom, candidateLimitReached } = discoverFields(document, idFor, vision);
    const integration = resolveAdapter({ document, roots: dom.roots, frames: dom.frames }, preferences);
    const scoped = integration.forms ? candidates.filter(({ form, element }) => form && integration.forms?.has(form) &&
      !(element.matches('input[aria-hidden="true"][tabindex="-1"]:not([type="file"])'))) : candidates;
    const extractMetadata = createMetadataExtractor({ vision, idFor, getLocators, byElement });
    const targets = new Map<string, Element>();
    const liveFields = new Map<string, NonNullable<ReturnType<typeof extractMetadata>> & { valueState: string | null }>();
    const sectionElements = new Map<string, Element>();
    const sections = new Map<string, ScanSection>();
    const fields: ScannedField[] = [];
    const documents = new Set<Element>();
    const scopedElements = new Set(scoped.map(({ element }) => element));
    const textareas = new Map<string, TextareaIdentity>();
    let skippedFields = 0;

    function readField(logical: LogicalField) {
      const section = sectionFor(logical.candidate.element);
      const control = logical.candidate.backing ?? logical.candidate.element;
      const visibleDocumentGroup = logical.candidate.type === 'file' ? integration.adapter.documentGroup?.(control) ?? null : null;
      if (logical.candidate.type === 'file' && (documents.has(control) ||
        visibleDocumentGroup && logical.candidate.backing && scopedElements.has(control))) return;
      const metadata = extractMetadata(logical, section, scanId, fields.length, visibleDocumentGroup);
      if (!metadata) return;
      const { field } = metadata;
      const adapterSection = integration.adapter.sectionFor?.(logical.candidate.element);
      if (adapterSection) {
        field.section = adapterSection.label;
        field.sectionId = idFor(adapterSection.element);
      }
      integration.adapter.enhanceField?.(field, logical.candidate);
      let replaced: Element | undefined;
      if (isMultiline(field) && !field.adapter?.record) {
        const locator = field.locators.find(({ strategy, selector }) => ['id', 'name', 'test-attribute'].includes(strategy) &&
          unique(metadata.identity.root, selector, metadata.element));
        if (locator) {
          const key = JSON.stringify([field.frameId, locator.shadowPath, locator.selector]);
          const prior = priorTextareas.get(key);
          if (prior && !prior.element.isConnected && !targets.has(prior.id) && sameFieldIdentity(prior.identity, metadata.identity)) {
            registry.reuseId(metadata.element, prior.id);
            field.id = prior.id;
            replaced = prior.element;
          }
          textareas.set(key, { element: metadata.element, identity: metadata.identity, id: field.id });
        }
      }
      const valueState = field.hasValue && field.interactable && (!manualOnly(field) || field.file?.native) ? readControlState(metadata) : null;
      if (valueState !== null) {
        const previous = valueRevisions.get(replaced ?? metadata.element);
        const revision = previous?.state === valueState ? previous.revision : browserId();
        valueRevisions.set(metadata.element, { state: valueState, revision });
        field.valueRevision = revision;
      } else valueRevisions.delete(metadata.element);
      if (field.file?.native && field.visible) documents.add(control);
      targets.set(field.id, metadata.target);
      liveFields.set(field.id, { ...metadata, valueState });
      const actualSection = adapterSection ?? section;
      if (actualSection && field.sectionId) {
        sectionElements.set(field.sectionId, actualSection.element);
        sections.set(field.sectionId, { id: field.sectionId, label: actualSection.label, frameId: field.frameId });
      }
      fields.push(field);
    }
    for (const logical of groupFields(scoped, idFor, groupId)) {
      if (fields.length >= maxFields) break;
      try {
        readField(logical);
      } catch (error) {
        skippedFields++;
        traceScan('field-extraction-failed', { scanId, frameId: logical.candidate.owner.frameId, code: 'FIELD_UNREADABLE' }, error);
      }
    }
    groupDateRanges(fields, sectionElements, groupId);
    const result = normalizeScanResult({ document, scanId, start, fields, sections: [...sections.values()], dom, candidateLimitReached, skippedFields,
      getLocators, integration });
    registry.replaceTargets(targets);
    priorTextareas = textareas;
    return { result, roots: dom.roots, frames: dom.frames, liveFields };
  }

  return { scan, resolve: registry.resolve, clear() {
    registry.clear();
    valueRevisions = new WeakMap();
    priorTextareas.clear();
  } };
}
