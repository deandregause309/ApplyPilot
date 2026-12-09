export const adapterLayouts = ['generic', 'listing', 'job-detail', 'legacy-application', 'modern-application',
  'embedded-application', 'custom-application', 'hosted-application', 'regional-application', 'unrecognized'] as const;
export type AdapterLayout = (typeof adapterLayouts)[number];
export const adapterCapabilities = ['form-discovery', 'field-evidence', 'option-matching',
  'execution-handlers', 'execution-order', 'dynamic-forms', 'validation', 'readiness'] as const;
export type AdapterCapability = (typeof adapterCapabilities)[number];
export const adapterIds = ['generic', 'greenhouse', 'lever'] as const;
export type AdapterId = (typeof adapterIds)[number];
export interface AdapterPreferences {
  enabled: boolean;
  greenhouse: boolean;
  lever: boolean;
  fallback: boolean;
  diagnostics: boolean;
}
export const defaultAdapterPreferences: AdapterPreferences = {
  enabled: true, greenhouse: true, lever: true, fallback: true, diagnostics: false,
};
export function isAdapterPreferences(value: unknown): value is AdapterPreferences {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return Object.keys(defaultAdapterPreferences).every((key) => typeof entry[key] === 'boolean');
}
export const jobMetadataKeys = ['title', 'company', 'postingId', 'board', 'location', 'department', 'team',
  'employmentType', 'workplaceType', 'applicationUrl', 'canonicalUrl'] as const;
export const jobTextKeys = ['description', 'responsibilities', 'requiredQualifications', 'preferredQualifications', 'companyDescription'] as const;
export const jobTextLimit = 12_000;
export const jobMetadataSources = ['url', 'canonical', 'structured-data', 'page-markup'] as const;
type JobMetadataEntry = {
  value: string;
  source: (typeof jobMetadataSources)[number];
  confidence: 'high' | 'medium';
};
export type JobMetadata = Partial<Record<(typeof jobMetadataKeys)[number], JobMetadataEntry>>;
export type JobTextMetadata = Partial<Record<(typeof jobTextKeys)[number], JobMetadataEntry>>;
export interface AdapterStatus {
  id: AdapterId;
  version: string;
  layout: AdapterLayout;
  capabilities: readonly AdapterCapability[];
  warnings: string[];
  evidence: string[];
  durationMs: number;
}
export type AdapterField = (GreenhouseField | LeverField) & {
  document?: { category: 'resume' | 'cover-letter' | 'attachment'; maxBytes?: number; attached: boolean | null };
  invalid?: true;
  manual?: true;
};
interface GreenhouseField {
  id: 'greenhouse';
  hint?: 'first_name' | 'last_name' | 'preferred_name' | 'email' | 'phone' | 'country' | 'location' | 'resume' | 'cover_letter';
  control?: 'associated-combobox' | 'search-location' | 'telephone' | 'calling-code';
  record?: 'education';
}
interface LeverField {
  id: 'lever';
  hint?: never;
  control?: 'search-location';
  record?: never;
  custom?: true;
}
