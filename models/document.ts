export const documentCategories = ['RESUME', 'COVER_LETTER'] as const;
export type DocumentCategory = (typeof documentCategories)[number];
export const documentMimes = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
} as const;
export type DocumentFormat = keyof typeof documentMimes;
export const MiB = 1024 * 1024;
export const documentByteLimit = 20 * MiB;
export const extractedTextLimit = 200_000;

export interface ApplicantDocument {
  id: string;
  profileId: string;
  category: DocumentCategory;
  name: string;
  filename: string;
  format: DocumentFormat;
  mime: (typeof documentMimes)[DocumentFormat];
  size: number;
  checksum: string;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  extraction: { status: 'ready' | 'unavailable' | 'failed'; originalText: string; correctedText?: string;
    pageCount?: number; warnings: string[] };
}
export interface DocumentSelection { profileId: string; category: DocumentCategory; documentId: string }
export interface DocumentSnapshot { documents: ApplicantDocument[]; selections: DocumentSelection[] }
export interface DocumentPreferences {
  /** Allow the current resume by default. An explicit application selection can carry its own consent. */
  resumeContext: boolean;
  attachedResumeContext: boolean;
  coverLetterContext: boolean;
  attachResume: boolean;
  attachCoverLetter: boolean;
  protectExisting: boolean;
  maxMiB: number;
  contextLimit: number;
}
export const defaultDocumentPreferences: DocumentPreferences = {
  resumeContext: false, attachedResumeContext: false, coverLetterContext: false, attachResume: false, attachCoverLetter: false,
  protectExisting: true, maxMiB: 10, contextLimit: 8000,
};
export function activeDocument(snapshot: DocumentSnapshot, profileId: string, category: DocumentCategory) {
  const id = snapshot.selections.find((entry) => entry.profileId === profileId && entry.category === category)?.documentId;
  return snapshot.documents.find((document) => document.id === id && document.profileId === profileId && document.category === category);
}
export interface AttachmentReference { documentId: string; checksum: string; category: DocumentCategory }
export interface AttachmentPayload { filename: string; mime: ApplicantDocument['mime']; size: number; checksum: string; base64: string }
