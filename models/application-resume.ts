import type { ApplicantDocument } from './document';

export interface ApplicationResumeScope {
  tabId: number;
  pageId: string;
  applicationId: string;
  pageUrl: string;
  profileId: string;
  identity?: { key: string; canonicalUrl: string };
}

export interface ResumeAssociation {
  applicationId: string;
  canonicalUrl: string;
  profileId: string;
  revision: string;
  status: 'extracting' | 'ready' | 'failed';
  uploadedAt: number;
  filename: string;
  documentId?: string;
  checksum?: string;
  message?: string;
}

export type ResumeAssociations = Partial<Record<'tailored' | 'library' | 'master', ResumeAssociation>>;

export interface ApplicationResume {
  scope: ApplicationResumeScope;
  source: 'TAILORED' | 'LIBRARY' | 'ATTACHED' | 'SELECTED' | 'MASTER';
  revision: string;
  status: 'detected' | 'extracting' | 'ready' | 'unavailable' | 'failed' | 'removed';
  capturedAt: number;
  filename?: string;
  size?: number;
  mime?: string;
  document?: ApplicantDocument;
  documentId?: string;
  useForAI?: boolean;
  browserDocumentId?: string;
  replaced?: boolean;
  message?: string;
}

export function sameApplicationResumeScope(first: ApplicationResumeScope, second: ApplicationResumeScope) {
  return first.tabId === second.tabId && first.pageId === second.pageId && first.applicationId === second.applicationId &&
    first.pageUrl === second.pageUrl && first.profileId === second.profileId;
}
