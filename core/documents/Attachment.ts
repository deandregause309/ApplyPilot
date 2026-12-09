import { documentMimes, type ApplicantDocument, type DocumentCategory } from '../../models/document';
import type { ScannedField } from '../../models/field';
import { normalizeText } from '../classification/TextNormalizer';

export function attachmentCategory(field: ScannedField): DocumentCategory | null {
  if (field.type !== 'file' || ['unknown', 'attribute', 'placeholder', 'title'].includes(field.labelSource)) return null;
  if (/\b(?:passport|id document|identity|transcript|certificate|licen[cs]e)\b/.test(normalizeText(field.name))) return null;
  const labels = [field.label, field.question, field.accessibleName].map(normalizeText).filter(Boolean);
  if (labels.some((label) => /\b(?:or|passport|identification|identity|transcript|certificates?|license|licence|references?|portfolio|supporting|additional)\b/.test(label) ||
    /\b(?:resume|cv|curriculum vitae)\b.*\bcover letter\b|\bcover letter\b.*\b(?:resume|cv|curriculum vitae)\b/.test(label))) return null;
  const resume = labels.some((label) => /^(?:(?:please )?(?:upload|attach|choose|select|drop) (?:your |a )?)?(?:resume(?: cv)?|cv(?: resume)?|curriculum vitae)(?: file| attachment)?(?: required| optional)?$/.test(label));
  const letter = labels.some((label) => /^(?:(?:please )?(?:upload|attach|choose|select|drop) (?:your |a )?)?cover letter(?: file| attachment)?(?: required| optional)?$/.test(label));
  return resume === letter ? null : resume ? 'RESUME' : 'COVER_LETTER';
}

export function acceptsDocument(accept: string | undefined, filename: string, mime: string) {
  const tokens = (accept ?? '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
  return !tokens.length || tokens.some((token) => token === mime.toLowerCase() ||
    token.startsWith('.') && filename.toLowerCase().endsWith(token) ||
    token.endsWith('/*') && mime.toLowerCase().startsWith(token.slice(0, -1)));
}

export function attachmentCompatibility(field: ScannedField, document: Pick<ApplicantDocument, 'filename' | 'mime' | 'size'>) {
  if (!acceptsDocument(field.constraints.accept, document.filename, document.mime)) return 'The website does not accept this file format.';
  const limit = field.file?.maxBytes ?? field.adapter?.document?.maxBytes;
  if (limit && document.size > limit) return 'The file exceeds the size limit on this application.';
  return null;
}

export const documentMimeValues = Object.values(documentMimes);
