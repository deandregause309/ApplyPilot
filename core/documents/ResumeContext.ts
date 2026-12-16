import { activeDocument, type ApplicantDocument, type DocumentPreferences, type DocumentSnapshot } from '../../models/document';
import type { ApplicationResume } from '../../models/application-resume';
import { documentHeading, documentSections, type DocumentSection } from './Text';
import { normalizeText } from '../classification/TextNormalizer';
import { fingerprint } from '../classification/SavedAnswerContext';

export interface ResumeContextSource { documents: ApplicantDocument[]; limit: number; revision?: string; tailored?: boolean; blocked?: boolean;
  requiresResume?: boolean;
  resumeSource?: ApplicationResume['source'] | 'ACTIVE' }
export type ResumeSection = { document: 'Resume' | 'Cover letter'; section: DocumentSection; text: string };
export const resumeRoleHeading = /^[^\n|•]{2,100}\|[^\n|]{0,85}\b(?:engineer|developer|manager|architect|lead|analyst|consultant|administrator|director|specialist)\b/i;
export const datedRoleHeading = /^[^\n|•.!?]{2,90}\s+(?:at|@)\s+[^\n|•]{2,100}\((?:19|20)\d{2}\s*(?:[-–—]|to)\s*(?:(?:19|20)\d{2}|present|current)\)\s*$/i;

export function employmentPassages(text: string) {
  // Some PDF extracts put each employer under one heading without blank lines.
  const lines = text.split('\n');
  const starts = lines.flatMap((line, index) => index > 0 && (resumeRoleHeading.test(line) || datedRoleHeading.test(line)) ? [index] : []);
  return starts.length ? [0, ...starts].map((start, index) => lines.slice(start, starts[index]).join('\n')) : text.split(/\n\s*\n/);
}

export function documentContextRevision(documents: ApplicantDocument[], limit: number) {
  return documents.length ? JSON.stringify([limit, documents.map(({ id, updatedAt, checksum, extraction }) =>
    [id, updatedAt, checksum, fingerprint(extraction.correctedText ?? extraction.originalText)])]) : undefined;
}

export function resumeContextSource(snapshot: DocumentSnapshot, profileId: string, preferences: DocumentPreferences): ResumeContextSource | undefined {
  const documents = [
    preferences.resumeContext ? activeDocument(snapshot, profileId, 'RESUME') : undefined,
    preferences.coverLetterContext ? activeDocument(snapshot, profileId, 'COVER_LETTER') : undefined,
  ].filter((item): item is ApplicantDocument => Boolean(item));
  const revision = documentContextRevision(documents, preferences.contextLimit);
  return revision ? { documents, limit: preferences.contextLimit, revision } : undefined;
}

export function readableResumeSections(source: ResumeContextSource, knownFacts: readonly string[], safe: (value: string) => string,
  excluded: readonly DocumentSection[], deduplicate = true) {
  const seen = new Set(knownFacts.flatMap((value) => value.split(/\n|(?<=[.!?])\s+/)).map(normalizeText).filter(Boolean));
  const sections: ResumeSection[] = [];
  for (const item of source.documents) {
    let text = (item.extraction.correctedText ?? item.extraction.originalText).trim();
    if (item.category === 'RESUME') {
      const lines = text.split(/\r?\n/);
      const contact = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
      const contactIndex = lines.slice(0, 4).findIndex((line) => contact.test(line));
      const name = lines[0] ?? '';
      if (contactIndex > 0 && !lines.slice(0, contactIndex).some(documentHeading) &&
        /^[\p{Lu}][\p{L}.'’-]+(?:[ \t]+[\p{Lu}][\p{L}.'’-]+){1,3}$/u.test(name)) {
        // Contact rows often include the home city and postal code alongside the email or phone.
        text = lines.filter((_, index) => index !== 0 && index !== contactIndex).join('\n').trimStart();
      }
    }
    for (const section of documentSections(text, source.tailored)) {
      if (excluded.includes(section.title)) continue;
      const cleanLines = (paragraph: string) => paragraph.split('\n').flatMap((line) => {
        if (/^(?:\s*(?:contact|date of birth|home address|street address|driver.?s? licen[cs]e|tax(?:payer)? id|marital status|national origin|demographic|passport|ssn)\b)|\b(?:password|api key)\s*[:=]/i.test(line) ||
          /^\s*\d+\s+.+\b(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|blvd|boulevard|court|ct|way)\b/i.test(line)) return [];
        const redacted = safe(line).trim();
        const key = normalizeText(redacted);
        if (!key || key === 'redacted' || deduplicate && seen.has(key)) return [];
        if (deduplicate) seen.add(key);
        return [redacted];
      }).join('\n');
      const clean = source.tailored ? section.text.split(/\n\s*\n/).map(cleanLines).filter(Boolean).join('\n\n') : cleanLines(section.text);
      if (clean) sections.push({ document: item.category === 'RESUME' ? 'Resume' : 'Cover letter', section: section.title, text: clean });
    }
  }
  return sections;
}

export function buildResumeContext(source: ResumeContextSource, knownFacts: readonly string[], safe: (value: string) => string,
  excluded: readonly DocumentSection[], questions = '', available = readableResumeSections(source, knownFacts, safe, excluded)) {
  const ordered = source.tailored ? available.toSorted((a, b) => resumeRelevance(b.text, questions) - resumeRelevance(a.text, questions)) : available;
  let remaining = source.limit;
  let shortened = false;
  const sections = ordered.flatMap((section) => {
    const { text } = section;
    if (text.length > remaining) shortened = true;
    const clipped = source.tailored ? resumeExcerpt(text, remaining, questions) : text.slice(0, Math.max(remaining, 0)).trim();
    remaining -= clipped.length;
    return clipped ? [{ ...section, text: clipped }] : [];
  });
  return { sections, ...(source.tailored && { tailored: true as const }),
    ...(shortened ? { warning: 'Document context was shortened to the configured character limit.' } : {}) };
}

function resumeTerms(question: string) {
  return new Set(normalizeText(question).split(' ').filter((word) => word.length >= 3 &&
    !/^(?:the|and|with|what|from|into|your|you|tell|please|describe|about|example|have|has|did|does|used|using|work|experience|professional|years|role|how|that|this)$/.test(word)));
}

export function resumeRelevance(text: string, question: string) {
  const terms = resumeTerms(question);
  return [...new Set(normalizeText(text).split(' '))].filter((word) => terms.has(word)).length;
}

export function resumeExcerpt(text: string, limit: number, question: string) {
  if (limit <= 0 || !text) return '';
  if (text.length <= limit) return text;
  // Keep whole neighboring paragraphs with a match so role headings and dates travel with the evidence.
  const paragraphs = text.split(/\n\s*\n/);
  const ranked = paragraphs.map((paragraph, index) => ({ index, score: resumeRelevance(paragraph, question) }))
    .sort((a, b) => b.score - a.score);
  const selected = new Set<number>();
  let remaining = limit;
  for (const { index, score } of ranked) {
    if (score === 0 && selected.size) break;
    const group = [index - 1, index, index + 1].filter((neighbor) => neighbor >= 0 && neighbor < paragraphs.length && !selected.has(neighbor));
    const size = group.reduce((total, neighbor) => total + paragraphs[neighbor]!.length + 2, 0);
    if (size > remaining) continue;
    group.forEach((neighbor) => selected.add(neighbor));
    remaining -= size;
  }
  if (selected.size) return [...selected].toSorted((a, b) => a - b).map((index) => paragraphs[index]).join('\n\n');
  const best = paragraphs[ranked[0]?.index ?? 0] ?? text;
  const clipped = best.slice(0, limit);
  const lastLine = clipped.lastIndexOf('\n');
  return lastLine > clipped.length / 2 ? clipped.slice(0, lastLine).trim() : clipped.trim();
}
