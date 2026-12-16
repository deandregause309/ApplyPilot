import type { ApplicationResume, ResumeAssociation, ResumeAssociations } from '../../models/application-resume';
import { activeDocument, type ApplicantDocument, type DocumentPreferences, type DocumentSnapshot } from '../../models/document';
import type { ApplicantProfile } from '../../models/profile';
import { documentContextRevision, type ResumeContextSource } from './ResumeContext';
import { includesPhrase, normalizeText } from '../classification/TextNormalizer';

function readable(document: ApplicantDocument | undefined): document is ApplicantDocument {
  return Boolean(document && (document.extraction.correctedText ?? document.extraction.originalText).trim());
}

export function resolveApplicationResume(
  { attachment, fallback, associations = {} }: { attachment?: ApplicationResume; fallback?: ApplicationResume; associations?: ResumeAssociations },
  snapshot: DocumentSnapshot, profileId: string, preferences: DocumentPreferences, includeResume = true,
) {
  const owned = (document: ApplicantDocument | undefined) =>
    document?.profileId === profileId && document.category === 'RESUME' && readable(document) ? document : undefined;
  const ready = (record: ApplicationResume | undefined) => record?.scope.profileId === profileId && record.status === 'ready' ?
    owned(record.document) : undefined;
  const selected = fallback?.source === 'SELECTED' && fallback.scope.profileId === profileId ? fallback : undefined;
  const attached = attachment?.scope.profileId === profileId && attachment.status !== 'removed' ? attachment : undefined;
  const active = activeDocument(snapshot, profileId, 'RESUME');
  const linked = (association: ResumeAssociation | undefined) => {
    if (association?.profileId !== profileId || association.status !== 'ready') return;
    const document = owned(snapshot.documents.find(({ id, checksum }) => id === association.documentId && checksum === association.checksum));
    return document && { ...document, filename: association.filename };
  };
  const { tailored: upload, library, master } = associations;
  const candidates = [
    { source: 'TAILORED', document: linked(upload), revision: upload?.revision },
    { source: 'LIBRARY', document: linked(library), revision: library?.revision },
    { source: 'MASTER', document: linked(master), revision: master?.revision },
    { source: 'ATTACHED', document: ready(attached), revision: attached?.revision },
    { source: 'SELECTED', document: ready(selected), revision: selected?.revision },
    { source: 'MASTER', document: fallback?.source === 'MASTER' && fallback.scope.profileId === profileId ?
      owned(snapshot.documents.find(({ id }) => id === fallback.documentId)) : undefined, revision: fallback?.revision },
  ] as const;
  const waitingForAttachment = attached?.status === 'extracting' || attached?.status === 'detected';
  const explicit = candidates.slice(0, 3).find(({ document }) => document);
  const available = upload ? explicit?.source === 'TAILORED' ? explicit : undefined :
    explicit ?? (waitingForAttachment ? undefined : candidates.slice(3).find(({ document }) => document));
  const enabled = Boolean(upload || includeResume && (library || master || available?.source === 'ATTACHED' || waitingForAttachment ||
    (selected?.useForAI ?? Boolean(attached || fallback))));
  const choice = enabled ? available : undefined;
  const resume = choice?.document;
  const tailored = Boolean(resume);
  const blocked = Boolean(upload && !resume || enabled && !resume && (attached || fallback));
  const cover = includeResume && preferences.coverLetterContext && !tailored && !blocked ?
    activeDocument(snapshot, profileId, 'COVER_LETTER') : undefined;
  const documents = [resume, cover].filter((item): item is ApplicantDocument => Boolean(item));
  const limit = preferences.contextLimit;
  const documentRevision = documentContextRevision(documents, limit);
  const revision = choice ? JSON.stringify([choice.source, choice.revision, documentRevision]) : blocked ?
    JSON.stringify([upload?.revision, upload?.status, attachment?.revision, attachment?.status, fallback?.revision, fallback?.status]) : documentRevision;
  const context: ResumeContextSource | undefined = revision || !resume ? { documents, limit, revision, tailored, blocked,
    requiresResume: !resume,
    ...(choice && { resumeSource: choice.source }) } : undefined;
  const savedResume = available?.document ?? (!upload && !library && !master && !attached && !fallback ? owned(active) : undefined);
  return { context, resume, choice, available, active, blocked, savedResume, enabled };
}

export function profileResumeReview(resume: ApplicantDocument | undefined, profile: ApplicantProfile) {
  const text = resume?.extraction.correctedText ?? resume?.extraction.originalText;
  if (!text) return;
  const company = normalizeText(profile.professional.currentCompany);
  if (company.length >= 3 && !includesPhrase(normalizeText(text), company)) {
    return 'The resume does not corroborate the profile’s current employer.';
  }
  for (const work of profile.workExperience) {
    const employer = normalizeText(work.company);
    if (employer.length < 3 || !work.startDate || !work.endDate) continue;
    const matches = text.split('\n').filter((line) => includesPhrase(normalizeText(line), employer))
      .flatMap((line) => [...line.matchAll(/\b((?:19|20)\d{2})\s*(?:[-–—]|to)\s*((?:19|20)\d{2})\b/gi)]);
    if (matches.length === 1 && (matches[0]![1] !== work.startDate.slice(0, 4) || matches[0]![2] !== work.endDate.slice(0, 4))) {
      return 'An employment date range differs between the resume and profile.';
    }
  }
}
