import { activeDocument, type ApplicantDocument, type DocumentPreferences, type DocumentSnapshot } from '../../models/document';
import { documentSections, type DocumentSection } from './Text';
import { normalizeText } from '../classification/TextNormalizer';

export interface ResumeContextSource { documents: ApplicantDocument[]; limit: number; revision: string }
export function documentContextRevision(documents: ApplicantDocument[], limit: number) {
  return documents.length ? JSON.stringify([limit, documents.map(({ id, updatedAt, checksum }) => [id, updatedAt, checksum])]) : undefined;
}

export function resumeContextSource(snapshot: DocumentSnapshot, profileId: string, preferences: DocumentPreferences): ResumeContextSource | undefined {
  const documents = [
    preferences.resumeContext ? activeDocument(snapshot, profileId, 'RESUME') : undefined,
    preferences.coverLetterContext ? activeDocument(snapshot, profileId, 'COVER_LETTER') : undefined,
  ].filter((item): item is ApplicantDocument => Boolean(item));
  const revision = documentContextRevision(documents, preferences.contextLimit);
  return revision ? { documents, limit: preferences.contextLimit, revision } : undefined;
}

export function buildResumeContext(source: ResumeContextSource, knownFacts: readonly string[], safe: (value: string) => string,
  excluded: readonly DocumentSection[]) {
  const seen = new Set(knownFacts.flatMap((value) => value.split(/\n|(?<=[.!?])\s+/)).map(normalizeText).filter(Boolean));
  const sections: { document: 'Resume' | 'Cover letter'; section: DocumentSection; text: string }[] = [];
  let remaining = source.limit;
  let shortened = false;
  for (const item of source.documents) {
    const text = item.extraction.correctedText ?? item.extraction.originalText;
    for (const section of documentSections(text)) {
      if (excluded.includes(section.title)) continue;
      const clean = section.text.split('\n').flatMap((line) => {
        if (/\b(?:date of birth|home address|street address|driver.?s? licen[cs]e|tax(?:payer)? id|marital status|national origin|contact|demographic|passport|ssn|password|api key)\b/i.test(line) ||
          /^\s*\d+\s+.+\b(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|blvd|boulevard|court|ct|way)\b/i.test(line)) return [];
        const redacted = safe(line).trim();
        const key = normalizeText(redacted);
        if (!key || key === 'redacted' || seen.has(key)) return [];
        seen.add(key);
        return [redacted];
      }).join('\n');
      if (!clean) continue;
      if (clean.length > remaining) shortened = true;
      const clipped = clean.slice(0, Math.max(remaining, 0)).trim();
      if (clipped) sections.push({ document: item.category === 'RESUME' ? 'Resume' : 'Cover letter', section: section.title, text: clipped });
      remaining -= clipped.length;
    }
  }
  return { sections, ...(shortened ? { warning: 'Document context was shortened to the configured character limit.' } : {}) };
}
