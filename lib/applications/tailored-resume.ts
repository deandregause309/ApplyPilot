import { prepareDocument } from '../../core/documents/DocumentService';
import type { ApplicationResumeScope, ResumeAssociation } from '../../models/application-resume';
import type { ApplicantDocument } from '../../models/document';
import { documentRepository } from '../storage/documents';
import { updateResumeAssociation } from '../storage/resume-associations';

function association(scope: ApplicationResumeScope, filename: string): ResumeAssociation {
  if (!scope.identity) throw new Error('Scan this application before choosing a resume.');
  return { applicationId: scope.identity.key, canonicalUrl: scope.identity.canonicalUrl, profileId: scope.profileId,
    revision: crypto.randomUUID(), status: 'extracting', uploadedAt: Date.now(), filename };
}

export async function uploadTailoredResume(scope: ApplicationResumeScope, file: File, maxMiB: number, extracting: () => void) {
  const pending = association(scope, file.name);
  await updateResumeAssociation(scope, 'tailored', () => pending);
  let next: ResumeAssociation;
  try {
    const { metadata, binary } = await prepareDocument(file, scope.profileId, 'RESUME', maxMiB, extracting);
    if (metadata.extraction.status !== 'ready' || !metadata.extraction.originalText.trim()) {
      throw new Error(metadata.extraction.warnings[0] ?? 'The resume contains no readable text.');
    }
    const saved = await documentRepository.saveApplicationResume(metadata, binary);
    next = { ...pending, status: 'ready', documentId: saved.id, checksum: saved.checksum };
  } catch (error) {
    next = { ...pending, status: 'failed', message: error instanceof Error ? error.message : 'Resume extraction failed.' };
  }
  const committed = await updateResumeAssociation(scope, 'tailored', (current) => current?.revision === pending.revision ? next : undefined);
  return committed && next.status === 'ready';
}

export function selectApplicationResume(scope: ApplicationResumeScope, slot: 'library' | 'master', document?: ApplicantDocument) {
  return updateResumeAssociation(scope, slot, () => document ? {
    ...association(scope, document.filename), status: 'ready', documentId: document.id, checksum: document.checksum,
  } : null);
}
