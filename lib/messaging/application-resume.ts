import { browser } from 'wxt/browser';
import { documentByteLimit } from '../../models/document';

export const captureResumeType = 'applypilot/capture-resume';
export const parseResumeType = 'applypilot/parse-resume';
export const base64Limit = 4 * Math.ceil(documentByteLimit / 3);
export const resumeCaptureTimeout = 45_000;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type ResumeCapture = { type: typeof captureResumeType; revision: string; pageId: string; applicationId: string; pageUrl: string } & (
  { action: 'observe'; selection: 'file' | 'unavailable' | 'removed'; userSelected: boolean; observedAt: number;
    filename?: string; size?: number; mime?: string } |
  { action: 'transfer'; base64: string } | { action: 'failed' });

export interface ResumeParse {
  type: typeof parseResumeType;
  profileId: string;
  filename: string;
  mime: string;
  size: number;
  maxMiB: number;
  base64: string;
}

export function isResumeCapture(value: unknown): value is ResumeCapture {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<ResumeCapture>;
  if (item.type !== captureResumeType || typeof item.revision !== 'string' || !uuid.test(item.revision) ||
    typeof item.pageId !== 'string' || !uuid.test(item.pageId) || typeof item.applicationId !== 'string' ||
    item.applicationId.length > 6000 || typeof item.pageUrl !== 'string' || item.pageUrl.length > 2000) return false;
  if (item.action === 'failed') return true;
  if (item.action === 'transfer') return typeof item.base64 === 'string' && item.base64.length <= base64Limit;
  return item.action === 'observe' && typeof item.userSelected === 'boolean' && typeof item.observedAt === 'number' &&
    Number.isFinite(item.observedAt) && Math.abs(Date.now() - item.observedAt) < resumeCaptureTimeout &&
    (item.filename === undefined || typeof item.filename === 'string' && item.filename.length <= 255) &&
    (item.selection === 'file' ? typeof item.filename === 'string' && item.filename.length > 0 &&
      typeof item.size === 'number' && Number.isSafeInteger(item.size) && item.size >= 0 &&
      typeof item.mime === 'string' && item.mime.length <= 160 :
      item.selection === 'unavailable' || item.selection === 'removed');
}

export async function resumeBytes(file: File) {
  if (file.size > documentByteLimit) throw new Error('The file exceeds the local processing limit.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 16_384)));
  }
  return btoa(parts.join(''));
}

export const sendResumeCapture = (message: Omit<Extract<ResumeCapture, { action: 'observe' }>, 'type'> |
  Omit<Extract<ResumeCapture, { action: 'transfer' }>, 'type'> | Omit<Extract<ResumeCapture, { action: 'failed' }>, 'type'>) =>
  browser.runtime.sendMessage({ type: captureResumeType, ...message }) as Promise<unknown>;
