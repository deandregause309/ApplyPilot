import { fieldTypes } from '../../models/field';
import { maxFields, scanSchemaVersion, type ScanResult } from '../../models/scanner';
import { adapterCapabilities, adapterIds, adapterLayouts, isAdapterPreferences, jobMetadataKeys, jobMetadataSources, jobTextKeys, jobTextLimit, type AdapterPreferences } from '../../models/ats';

export type ScanAction = { action: 'scan' | 'latest' | 'clear' | 'remove-highlight' } |
  { action: 'automatic'; enabled: boolean } |
  { action: 'highlight'; fieldId: string; scanId: string; scroll: boolean };
export type ScanRequest = ScanAction & {
  type: 'applypilot/scanner-request'; requestId: string; tabId: number; windowId: number;
};
export type ScanCommand = ScanAction & { type: 'applypilot/scanner-command'; requestId: string; preferences?: AdapterPreferences };
const issues = ['restricted', 'insecure-page', 'permission', 'tab-changed', 'timeout', 'stale', 'not-visible', 'failed', 'reconnect',
  'invalid-response', 'scan-execution', 'content-unavailable'] as const;
export type ScanIssue = (typeof issues)[number];
export interface ScanConnection {
  injectionAttempted: boolean;
  receiver: 'answered' | 'unavailable' | 'incompatible' | 'unverified';
}
export interface ScanReply {
  type: 'applypilot/scanner-reply';
  requestId: string;
  tabId: number;
  state: ScanState | null;
  issue: ScanIssue | null;
  connection?: ScanConnection;
}
export interface ScanState { pageId: string; auto: boolean; latest: ScanResult | null; pageUrl?: string }
export interface ScanCommandReply extends ScanState {
  type: 'applypilot/scanner-state'; requestId: string; issue: ScanIssue | null; executionProtocol?: number;
}
export interface ScanUpdate { type: 'applypilot/scanner-update'; pageId: string }

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function browserId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function action(value: Record<string, unknown>): boolean {
  switch (value.action) {
    case 'scan': case 'latest': case 'clear': case 'remove-highlight': return true;
    case 'automatic': return typeof value.enabled === 'boolean';
    case 'highlight': return isId(value.fieldId) && isId(value.scanId) && typeof value.scroll === 'boolean';
    default: return false;
  }
}

export function isScanRequest(value: unknown): value is ScanRequest {
  return object(value) && value.type === 'applypilot/scanner-request' && isId(value.requestId) &&
    browserId(value.tabId) && browserId(value.windowId) && action(value);
}
export function isScanCommand(value: unknown): value is ScanCommand {
  return object(value) && value.type === 'applypilot/scanner-command' && isId(value.requestId) && action(value) &&
    (value.preferences === undefined || isAdapterPreferences(value.preferences));
}
export function isScanUpdate(value: unknown): value is ScanUpdate {
  return object(value) && value.type === 'applypilot/scanner-update' && isId(value.pageId);
}
function adapterStatus(value: unknown) {
  const strings = (items: unknown) => Array.isArray(items) && items.length < 20 &&
    items.every((item: unknown) => typeof item === 'string' && item.length <= 240);
  return object(value) && adapterIds.some((id) => id === value.id) &&
    typeof value.version === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value.version) &&
    adapterLayouts.some((layout) => layout === value.layout) && Array.isArray(value.capabilities) &&
    value.capabilities.every((item: unknown) => adapterCapabilities.some((capability) => capability === item)) &&
    strings(value.evidence) && strings(value.warnings) && typeof value.durationMs === 'number' &&
    Number.isFinite(value.durationMs) && value.durationMs >= 0;
}
function jobMetadata(value: unknown, keys: readonly string[]) {
  return object(value) && Object.entries(value).every(([key, item]) =>
    keys.includes(key) && object(item) &&
    typeof item.value === 'string' && item.value.length <= (jobTextKeys.some((textKey) => textKey === key) ? jobTextLimit : 600) &&
    jobMetadataSources.some((source) => source === item.source) &&
    (item.confidence === 'medium' || item.confidence === 'high'));
}
const compatibleJobKeys = [...jobMetadataKeys, ...jobTextKeys];
export function isScanState(value: unknown): value is ScanState {
  if (!object(value) || !isId(value.pageId) || typeof value.auto !== 'boolean' ||
    (value.pageUrl !== undefined && (typeof value.pageUrl !== 'string' || value.pageUrl.length > 2000))) return false;
  const { latest } = value;
  return latest === null || (object(latest) && latest.schemaVersion === scanSchemaVersion && isId(latest.id) &&
    typeof latest.scannedAt === 'string' && typeof latest.durationMs === 'number' &&
    (latest.adapter === undefined || adapterStatus(latest.adapter)) &&
    (latest.job === undefined || jobMetadata(latest.job, compatibleJobKeys)) &&
    (latest.jobContext === undefined || jobMetadata(latest.jobContext, jobTextKeys)) &&
    (latest.mappingScope === undefined || typeof latest.mappingScope === 'string' && latest.mappingScope.length <= 1400) &&
    object(latest.application) && object(latest.platform) && object(latest.counts) &&
    Array.isArray(latest.frames) && Array.isArray(latest.warnings) && Array.isArray(latest.sections) &&
    Array.isArray(latest.fields) && latest.fields.length <= maxFields && latest.fields.every((field: unknown) =>
      object(field) && isId(field.id) && field.scanId === latest.id &&
      typeof field.tagName === 'string' && typeof field.visible === 'boolean' &&
      (field.section === null || typeof field.section === 'string') &&
      (field.confidence === 1 || field.confidence === 0.75 || field.confidence === 0.5) &&
      (field.multiline === undefined || field.multiline === true &&
        (field.type === 'textarea' || field.type === 'editable' || field.type === 'unsupported')) &&
      (field.file === undefined || field.type === 'file' && object(field.file) && typeof field.file.native === 'boolean' &&
        typeof field.file.multiple === 'boolean' && (field.file.maxBytes === undefined ||
          typeof field.file.maxBytes === 'number' && Number.isSafeInteger(field.file.maxBytes) && field.file.maxBytes > 0)) &&
      (field.instructions === undefined || typeof field.instructions === 'string') &&
      (field.invalid === undefined || field.invalid === true) &&
      fieldTypes.some((type) => type === field.type) && Array.isArray(field.locators) &&
      Array.isArray(field.options) && Array.isArray(field.warnings) && object(field.constraints)));
}
function issue(value: unknown) {
  return value === null || issues.some((item) => item === value);
}
export function isScanCommandEnvelope(value: unknown): value is Pick<ScanCommandReply, 'type' | 'requestId' | 'executionProtocol'> {
  return object(value) && value.type === 'applypilot/scanner-state' && isId(value.requestId) &&
    (value.executionProtocol === undefined || typeof value.executionProtocol === 'number' && Number.isSafeInteger(value.executionProtocol));
}
export function isScanCommandReply(value: unknown): value is ScanCommandReply {
  return object(value) && issue(value.issue) && isScanCommandEnvelope(value) && isScanState(value);
}
export function isScanReply(value: unknown): value is ScanReply {
  return object(value) && value.type === 'applypilot/scanner-reply' && isId(value.requestId) &&
    browserId(value.tabId) && issue(value.issue) && (value.state === null || isScanState(value.state)) &&
    (value.connection === undefined || object(value.connection) && typeof value.connection.injectionAttempted === 'boolean' &&
      ['answered', 'unavailable', 'incompatible', 'unverified'].some((state) => object(value.connection) && state === value.connection.receiver));
}
