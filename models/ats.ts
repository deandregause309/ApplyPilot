export const adapterLayouts = ['generic', 'listing', 'job-detail', 'legacy-application', 'modern-application',
  'embedded-application', 'custom-application', 'unrecognized'] as const;
export type AdapterLayout = (typeof adapterLayouts)[number];
export const adapterCapabilities = ['form-discovery', 'field-evidence', 'option-matching',
  'execution-handlers', 'execution-order', 'dynamic-forms', 'validation', 'readiness'] as const;
export type AdapterCapability = (typeof adapterCapabilities)[number];
export type AdapterId = 'generic' | 'greenhouse';
export interface AdapterPreferences {
  enabled: boolean;
  greenhouse: boolean;
  fallback: boolean;
  diagnostics: boolean;
}
export const defaultAdapterPreferences: AdapterPreferences = {
  enabled: true, greenhouse: true, fallback: true, diagnostics: false,
};
export function isAdapterPreferences(value: unknown): value is AdapterPreferences {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return ['enabled', 'greenhouse', 'fallback', 'diagnostics'].every((key) => typeof entry[key] === 'boolean');
}
export interface AdapterStatus {
  id: AdapterId;
  version: string;
  layout: AdapterLayout;
  capabilities: readonly AdapterCapability[];
  warnings: string[];
  evidence: string[];
  durationMs: number;
}
export interface AdapterField {
  id: 'greenhouse';
  hint?: 'first_name' | 'last_name' | 'preferred_name' | 'email' | 'phone' | 'country' | 'location' | 'resume' | 'cover_letter';
  control?: 'associated-combobox' | 'search-location' | 'telephone' | 'calling-code';
  document?: { category: 'resume' | 'cover-letter' | 'attachment'; maxBytes?: number; attached: boolean | null };
  record?: 'education';
  invalid?: true;
  manual?: true;
}
