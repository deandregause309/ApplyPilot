import { fieldTypes } from '../../models/field';
import { maxFields, scanSchemaVersion, type ScanResult } from '../../models/scanner';

export type ScanAction = { action: 'scan' | 'latest' | 'clear' | 'remove-highlight' } |
  { action: 'automatic'; enabled: boolean } |
  { action: 'highlight'; fieldId: string; scanId: string; scroll: boolean };
export type ScanRequest = ScanAction & {
  type: 'applypilot/scanner-request'; requestId: string; tabId: number; windowId: number;
};
export type ScanCommand = ScanAction & { type: 'applypilot/scanner-command'; requestId: string };
export type ScanIssue = 'restricted' | 'permission' | 'tab-changed' | 'timeout' | 'stale' | 'not-visible' | 'failed';
export interface ScanReply {
  type: 'applypilot/scanner-reply';
  requestId: string;
  tabId: number;
  state: ScanState | null;
  issue: ScanIssue | null;
}
export interface ScanState { pageId: string; auto: boolean; latest: ScanResult | null }
export interface ScanCommandReply extends ScanState { type: 'applypilot/scanner-state'; requestId: string; issue: ScanIssue | null }
export interface ScanUpdate { type: 'applypilot/scanner-update'; pageId: string }

const issues = ['restricted', 'permission', 'tab-changed', 'timeout', 'stale', 'not-visible', 'failed'];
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
  return object(value) && value.type === 'applypilot/scanner-command' && isId(value.requestId) && action(value);
}
export function isScanUpdate(value: unknown): value is ScanUpdate {
  return object(value) && value.type === 'applypilot/scanner-update' && isId(value.pageId);
}
function scanState(value: unknown): value is ScanState {
  if (!object(value) || !isId(value.pageId) || typeof value.auto !== 'boolean') return false;
  const { latest } = value;
  return latest === null || (object(latest) && latest.schemaVersion === scanSchemaVersion && isId(latest.id) &&
    typeof latest.scannedAt === 'string' && typeof latest.durationMs === 'number' &&
    object(latest.application) && object(latest.platform) && object(latest.counts) &&
    Array.isArray(latest.frames) && Array.isArray(latest.warnings) && Array.isArray(latest.sections) &&
    Array.isArray(latest.fields) && latest.fields.length <= maxFields && latest.fields.every((field: unknown) =>
      object(field) && isId(field.id) && field.scanId === latest.id &&
      typeof field.tagName === 'string' && typeof field.visible === 'boolean' &&
      (field.section === null || typeof field.section === 'string') &&
      (field.confidence === 1 || field.confidence === 0.75 || field.confidence === 0.5) &&
      fieldTypes.some((type) => type === field.type) && Array.isArray(field.locators) &&
      Array.isArray(field.options) && Array.isArray(field.warnings) && object(field.constraints)));
}
function issue(value: unknown) {
  return value === null || issues.some((item) => item === value);
}
export function isScanCommandReply(value: unknown): value is ScanCommandReply {
  return object(value) && value.type === 'applypilot/scanner-state' && isId(value.requestId) &&
    issue(value.issue) && scanState(value);
}
export function isScanReply(value: unknown): value is ScanReply {
  return object(value) && value.type === 'applypilot/scanner-reply' && isId(value.requestId) &&
    browserId(value.tabId) && issue(value.issue) && (value.state === null || scanState(value.state));
}
