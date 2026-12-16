import type { Confidence, Locator, ScannedField } from './field';
import type { PlatformDetection } from './platform';
import type { AdapterStatus, JobMetadata, JobTextMetadata } from './ats';

export const maxFields = 400;
export const scanSchemaVersion = 2;

export type ApplicationStatus = 'detected' | 'possible' | 'none' | 'unsupported';

export interface ScanFrame {
  id: string;
  parentId: string | null;
  access: 'accessible' | 'inaccessible';
  locator: Locator | null;
  applicationUrl?: string;
}

export interface ScanSection { id: string; label: string | null; frameId: string }
export interface ApplicationDetection {
  status: ApplicationStatus;
  confidence: Confidence;
  title: string | null;
  company: string | null;
  location?: string | null;
  url: string | null;
}

export interface ScanResult {
  schemaVersion: typeof scanSchemaVersion;
  id: string;
  scannedAt: string;
  durationMs: number;
  application: ApplicationDetection;
  platform: PlatformDetection;
  adapter?: AdapterStatus;
  /** Older Phase 8 content scripts may still send prose inside job during a reload. */
  job?: JobMetadata & JobTextMetadata;
  jobContext?: JobTextMetadata;
  mappingScope?: string;
  frames: ScanFrame[];
  sections: ScanSection[];
  fields: ScannedField[];
  counts: { total: number; required: number; optional: number; files: number; unsupported: number };
  warnings: string[];
}
