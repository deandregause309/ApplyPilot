import { defaultAdapterPreferences, type AdapterId, type AdapterPreferences, type AdapterStatus } from '../../models/ats';
import { detectPlatform } from '../detection/PlatformDetector';
import type { AdapterContext, ATSAdapter } from './ATSAdapter';
import { detectGreenhouse } from './GreenhouseDetection';
import { enhanceGreenhouseField, greenhouseClassification, greenhouseSection } from './GreenhouseFields';
import { greenhouseCombobox, greenhousePhone } from './GreenhouseControls';
import { matchGreenhouseOptions } from './GreenhouseOptions';

const generic: ATSAdapter = { id: 'generic', version: '1.0.0', capabilities: [] };
const greenhouse: ATSAdapter = {
  id: 'greenhouse', version: '1.0.0',
  capabilities: ['form-discovery', 'field-evidence', 'option-matching', 'execution-handlers',
    'execution-order', 'dynamic-forms', 'validation', 'readiness'],
  detect: detectGreenhouse, enhanceField: enhanceGreenhouseField, sectionFor: greenhouseSection,
  classificationHint: greenhouseClassification,
  matchOptions: matchGreenhouseOptions,
  dependencies: (field) => field.adapter?.control === 'telephone' ? ['PHONE_COUNTRY_CODE'] :
    field.adapter?.control === 'calling-code' ? ['COUNTRY'] : [],
  handlers: [{ id: 'greenhouse-combobox', create: greenhouseCombobox }, { id: 'greenhouse-phone', create: greenhousePhone }],
};
const adapters: readonly ATSAdapter[] = [greenhouse];
export const adapterFor = (id: AdapterId | undefined): ATSAdapter => adapters.find((entry) => entry.id === id) ?? generic;

export function resolveAdapter(context: AdapterContext, preferences: AdapterPreferences = defaultAdapterPreferences) {
  const start = performance.now();
  for (const adapter of adapters) {
    const detection = adapter.detect?.(context);
    if (!detection) continue;
    const enabled = preferences.enabled && (adapter.id !== 'greenhouse' || preferences.greenhouse);
    const active = enabled && detection.layout !== 'unrecognized' ? adapter : generic;
    const warnings = [...detection.warnings];
    if (!enabled) warnings.push('Specialized Greenhouse handling is disabled. The universal scanner is active.');
    if (enabled && detection.layout === 'unrecognized') warnings.push(preferences.fallback ?
      'The universal scanner is active for this layout.' : 'Generic fallback is disabled for this layout.');
    const status: AdapterStatus = { id: active.id, version: active.version, capabilities: active.capabilities,
      layout: detection.layout, evidence: detection.platform.evidence, warnings, durationMs: performance.now() - start };
    const forms = enabled ? detection.forms ?? (preferences.fallback ? undefined : new Set<Element>()) : undefined;
    return { adapter: active, status, platform: detection.platform, forms, mappingScope: detection.mappingScope };
  }
  const platform = detectPlatform(context.document, context.frames.map(({ frame }) => frame));
  const status: AdapterStatus = { id: generic.id, version: generic.version, capabilities: [], layout: 'generic',
    evidence: platform.evidence, warnings: [], durationMs: performance.now() - start };
  return { adapter: generic, status, platform, forms: undefined, mappingScope: undefined };
}
