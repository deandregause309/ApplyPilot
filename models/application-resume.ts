import type { ApplicantDocument } from './document';

export interface ApplicationResumeScope {
  tabId: number;
  pageId: string;
  applicationId: string;
  pageUrl: string;
  profileId: string;
}

export interface ApplicationResume {
  scope: ApplicationResumeScope;
  source: 'ATTACHED' | 'SELECTED' | 'MASTER';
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
