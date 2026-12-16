import { describe, expect, it } from 'vitest';
import { acceptsDocument, attachmentCategory, attachmentCompatibility } from '../../core/documents/Attachment';
import { extractDocument, validateDocument } from '../../core/documents/DocumentService';
import { buildResumeContext, documentContextRevision, resumeContextSource } from '../../core/documents/ResumeContext';
import { defaultDocumentPreferences, documentMimes, type ApplicantDocument } from '../../models/document';
import type { ScannedField } from '../../models/field';
import { executionProtocolVersion, isExecutionCommand, isExecutionRequest } from '../../lib/messaging/execution';
import { resolveApplicationResume } from '../../core/documents/ApplicationResumeContext';
import { applicationResumeIdentity } from '../../core/documents/ApplicationResumeIdentity';
import { sameApplicationResumeScope, type ApplicationResume, type ResumeAssociation } from '../../models/application-resume';
import type { ScanResult } from '../../models/scanner';
import { isResumeCapture, resumeBytes } from '../../lib/messaging/application-resume';

describe('local documents', () => {
  it('validates file type, signature, size and UTF-8 content', async () => {
    const pdf = new File(['%PDF-1.7\n'], 'résumé.pdf', { type: 'application/pdf' });
    expect(await validateDocument(pdf, 10)).toMatchObject({ format: 'pdf', mime: documentMimes.pdf });
    await expect(validateDocument(new File(['fake'], 'bad.pdf'), 10)).rejects.toThrow('file header');
    await expect(validateDocument(new File(['fake'], 'bad.docx'), 10)).rejects.toThrow('file header');
    await expect(validateDocument(new File([], 'empty.txt'), 10)).rejects.toThrow('empty');
    await expect(validateDocument(new File(['a'], 'legacy.doc'), 10)).rejects.toThrow('DOCX');
    await expect(validateDocument(new File(['a'], 'wrong.txt', { type: 'image/png' }), 10)).rejects.toThrow('does not match');
    await expect(validateDocument(new File([new Uint8Array(1024 * 1024 + 1)], 'large.txt'), 1)).rejects.toThrow('1 MB');
    const extracted = await extractDocument(new TextEncoder().encode('WORK EXPERIENCE\r\n\r\nTests for café features.'), 'txt');
    expect(extracted).toMatchObject({ status: 'ready', originalText: 'WORK EXPERIENCE\n\nTests for café features.' });
    await expect(extractDocument(new Uint8Array([0xff]), 'txt')).rejects.toThrow('UTF-8');
    await expect(extractDocument(new TextEncoder().encode(' \n'), 'txt')).rejects.toThrow('no readable text');
    await expect(extractDocument(new Uint8Array([80, 75, 3, 4]), 'docx')).rejects.toThrow('unreadable');
  });

  it('limits excerpts, excludes contact details and duplicate facts, and scopes documents to the applicant', () => {
    const document: ApplicantDocument = { id: 'file', profileId: 'alice', category: 'RESUME', name: 'Resume', filename: 'resume.txt',
      format: 'txt', mime: 'text/plain', size: 10, checksum: 'checksum', createdAt: 'start', updatedAt: 'revision',
      extraction: { status: 'ready', originalText: 'SUMMARY\nBuilt tests.\nPROJECTS\nOne project.\n123 Main Street\nEDUCATION\nExample College', warnings: [] } };
    const snapshot = { documents: [document], selections: [{ profileId: 'alice', category: 'RESUME' as const, documentId: 'file' }] };
    const preferences = { ...defaultDocumentPreferences, resumeContext: true, contextLimit: 8 };
    expect(resumeContextSource(snapshot, 'bob', preferences)).toBeUndefined();
    expect(resumeContextSource(snapshot, 'alice', defaultDocumentPreferences)).toBeUndefined();
    const source = resumeContextSource(snapshot, 'alice', preferences)!;
    expect(documentContextRevision([{ ...document, extraction: { ...document.extraction, correctedText: 'Corrected content.' } }], 8))
      .not.toBe(source.revision);
    expect(buildResumeContext(source, ['Built tests.'], (value) => value, ['Education'])).toEqual({
      sections: [{ document: 'Resume', section: 'Projects', text: 'One proj' }],
      warning: 'Document context was shortened to the configured character limit.',
    });
  });
});

describe('application resume context', () => {
  const scope = { tabId: 1, pageId: crypto.randomUUID(), applicationId: 'job-a', pageUrl: 'https://example.test/a', profileId: 'alice' };
  const document: ApplicantDocument = { id: 'master', profileId: 'alice', category: 'RESUME', name: 'Master', filename: 'master.txt',
    format: 'txt', mime: 'text/plain', size: 10, checksum: 'master-checksum', createdAt: 'start', updatedAt: 'revision',
    extraction: { status: 'ready', originalText: 'Master work history', warnings: [] } };
  const snapshot = { documents: [document], selections: [{ profileId: 'alice', category: 'RESUME' as const, documentId: document.id }] };
  const attached: ApplicationResume = { scope, source: 'ATTACHED', status: 'ready', revision: 'attachment', capturedAt: 1,
    document: { ...document, id: 'tailored', checksum: 'tailored-checksum' } };
  const fallback: ApplicationResume = { scope, source: 'MASTER', status: 'ready', revision: 'fallback', capturedAt: 1, documentId: document.id };
  const settings = { ...defaultDocumentPreferences, resumeContext: true, attachedResumeContext: true };

  it('prefers the durable upload, then the library choice, then the explicit master', () => {
    const library = { ...document, id: 'library', checksum: 'library-checksum' };
    const tailored = attached.document!;
    const stored = { ...snapshot, documents: [document, library, tailored] };
    const link = (item: ApplicantDocument): ResumeAssociation => ({ applicationId: scope.applicationId, canonicalUrl: scope.pageUrl,
      profileId: scope.profileId, revision: item.id, status: 'ready', uploadedAt: 1, filename: item.filename, documentId: item.id, checksum: item.checksum });
    const associations = { tailored: link(tailored), library: link(library), master: link(document) };
    const resolve = (choices: typeof associations | Partial<typeof associations>) =>
      resolveApplicationResume({ attachment: attached, associations: choices }, stored, 'alice', settings);

    expect(resolve(associations).choice?.source).toBe('TAILORED');
    expect(resolveApplicationResume({ associations }, stored, 'alice', settings, false)).toMatchObject({
      enabled: true, choice: { source: 'TAILORED' }, context: { documents: [{ id: tailored.id }] },
    });
    expect(resolve({ library: associations.library, master: associations.master }).choice?.source).toBe('LIBRARY');
    expect(resolve({ master: associations.master }).choice?.source).toBe('MASTER');
    for (const status of ['extracting', 'failed'] as const) {
      const waiting = resolve({ ...associations, tailored: { ...associations.tailored, status } });
      expect(waiting).toMatchObject({ blocked: true, context: { documents: [] } });
      expect(waiting.context?.revision).not.toBe(resolve(associations).context?.revision);
    }
    expect(resolve({ ...associations, tailored: { ...associations.tailored, checksum: 'wrong' } }).blocked).toBe(true);
    expect(resolveApplicationResume({}, stored, 'alice', settings).context).toMatchObject({ documents: [], requiresResume: true });
  });

  it('uses stable ATS keys across URL variants and distinguishes jobs at the same company', () => {
    const scan = { platform: { id: 'ashby' }, application: { status: 'detected', title: 'Engineer', company: 'Fixture' } } as ScanResult;
    const first = 'https://jobs.ashbyhq.com/fixture/ffffffff-0000-4000-8000-000000000001';
    const second = first.replace(/1$/, '2');
    const identity = applicationResumeIdentity(scan, first + '/application?utm_source=first');
    expect(identity?.canonicalUrl).toBe(first + '/application');
    expect(applicationResumeIdentity(scan, first + '?gh_src=other')).toEqual(identity);
    expect(applicationResumeIdentity(scan, second)?.key).not.toBe(identity?.key);
    expect(applicationResumeIdentity(scan, 'https://fixture.test/apply?id=1')?.key)
      .not.toBe(applicationResumeIdentity(scan, 'https://fixture.test/apply?id=2')?.key);
    expect(applicationResumeIdentity(scan, 'https://jobs.ashbyhq.com/custom-form')?.canonicalUrl).toBe('https://jobs.ashbyhq.com/custom-form');
  });

  it('uses a website attachment first and requires an explicit library fallback', () => {
    const unselected = { ...snapshot, selections: [] };
    expect(resolveApplicationResume({}, snapshot, 'alice', settings).choice).toBeUndefined();
    expect(resolveApplicationResume({ fallback }, unselected, 'alice', settings).choice?.source).toBe('MASTER');
    expect(resolveApplicationResume({ attachment: attached, fallback }, snapshot, 'alice', settings)).toMatchObject({
      resume: { id: 'tailored' }, context: { tailored: true }, blocked: false,
    });
    const selected = { ...attached, source: 'SELECTED' as const, document, useForAI: true };
    expect(resolveApplicationResume({ fallback: selected }, snapshot, 'alice', defaultDocumentPreferences).resume).toBe(document);
    expect(resolveApplicationResume({ fallback: { ...selected, useForAI: false } }, snapshot, 'alice', settings).resume).toBeUndefined();
    expect(resolveApplicationResume({ fallback: selected }, snapshot, 'alice', settings, false).resume).toBeUndefined();
    expect(resolveApplicationResume({ attachment: attached, fallback: selected }, snapshot, 'alice', settings).choice?.source).toBe('ATTACHED');
    expect(resolveApplicationResume({ attachment: attached, fallback: { ...selected, status: 'failed' } }, snapshot, 'alice', settings))
      .toMatchObject({ resume: { id: 'tailored' }, blocked: false });
    expect(resolveApplicationResume({ attachment: { ...attached, status: 'failed' } }, snapshot, 'alice', settings).blocked).toBe(true);
    expect(resolveApplicationResume({ attachment: { ...attached, status: 'failed' } }, unselected, 'alice', settings)).toMatchObject({
      blocked: true, context: { documents: [] },
    });
    expect(resolveApplicationResume({ attachment: attached, fallback }, snapshot, 'alice', defaultDocumentPreferences)).toMatchObject({
      resume: { id: 'tailored' }, available: { source: 'ATTACHED' },
    });
    expect(resolveApplicationResume({ attachment: attached, fallback }, snapshot, 'alice', settings, false).resume).toBeUndefined();
    expect(resolveApplicationResume({ attachment: attached, fallback }, snapshot, 'bob', settings).resume).toBeUndefined();
  });

  it('isolates by tab, document, application, URL, and profile, and changes revision on replacement', () => {
    expect(sameApplicationResumeScope(scope, { ...scope })).toBe(true);
    for (const difference of [{ tabId: 2 }, { pageId: 'new-page' }, { applicationId: 'job-b' }, { pageUrl: 'https://example.test/b' }, { profileId: 'bob' }]) {
      expect(sameApplicationResumeScope(scope, { ...scope, ...difference })).toBe(false);
    }
    const initial = resolveApplicationResume({ attachment: attached }, snapshot, 'alice', settings);
    const pending = resolveApplicationResume({ attachment: { ...attached, revision: 'replacement', status: 'extracting' } }, snapshot, 'alice', settings);
    expect(pending.context?.revision).not.toBe(initial.context?.revision);
    expect(pending.blocked).toBe(true);
    const replacement = { ...document, id: 'new-active' };
    const selection = { documents: [document, replacement], selections: [{ ...snapshot.selections[0]!, documentId: replacement.id }] };
    expect(resolveApplicationResume({}, selection, 'alice', settings).context?.revision).toBeUndefined();
    expect(resolveApplicationResume({ fallback: { ...fallback, documentId: replacement.id } }, selection, 'alice', settings).context?.revision)
      .not.toBe(resolveApplicationResume({ fallback }, snapshot, 'alice', settings).context?.revision);
  });

  it('keeps distinct employment and project paragraphs separate after redacting contact details', () => {
    const originalText = 'WORK EXPERIENCE\n2019–2024: React dashboard\n\nContact: private@example.test\n2025–2026: Go migration';
    const attachment = { ...attached, document: { ...attached.document!, extraction: { status: 'ready' as const, originalText, warnings: [] } } };
    const { context } = resolveApplicationResume({ attachment }, snapshot, 'alice', settings);
    expect(buildResumeContext(context!, [], (value) => value, [], 'Describe your Go experience').sections).toEqual([
      { document: 'Resume', section: 'Work experience', text: 'WORK EXPERIENCE\n2019–2024: React dashboard\n\n2025–2026: Go migration' },
    ]);
  });

  it('bounds file transfer and round-trips the file bytes', async () => {
    const file = new File([new Uint8Array([0, 255, 128, 3])], 'test.txt');
    const base64 = await resumeBytes(file);
    expect(Array.from(atob(base64), (character) => character.charCodeAt(0))).toEqual([0, 255, 128, 3]);
    const base = { type: 'applypilot/capture-resume', pageId: scope.pageId, pageUrl: scope.pageUrl,
      applicationId: scope.applicationId, revision: crypto.randomUUID() };
    expect(isResumeCapture({ ...base, action: 'transfer', base64 })).toBe(true);
    expect(isResumeCapture({ ...base, action: 'transfer', base64: 'a'.repeat(28_000_000) })).toBe(false);
    expect(isResumeCapture({ ...base, action: 'observe', selection: 'file', observedAt: Date.now() - 60_000,
      userSelected: true, filename: file.name, size: file.size, mime: '' })).toBe(false);
  });
});

describe('attachment targeting and transport', () => {
  const field = (label: string, extra: Partial<ScannedField> = {}): ScannedField =>
    ({ type: 'file', label, labelSource: 'explicit-label', constraints: {}, ...extra }) as ScannedField;
  it('distinguishes attachment categories and enforces type and size restrictions', () => {
    expect(attachmentCategory(field('Upload résumé'))).toBe('RESUME');
    expect(attachmentCategory(field('Cover letter attachment'))).toBe('COVER_LETTER');
    expect(attachmentCategory(field('Resume or transcript'))).toBeNull();
    expect(attachmentCategory(field('Resume', { name: 'passport' }))).toBeNull();
    expect(attachmentCategory(field('Resume', { labelSource: 'attribute' }))).toBeNull();
    expect(acceptsDocument('.PDF, application/msword', 'Resume.PDF', 'application/pdf')).toBe(true);
    expect(acceptsDocument('text/*', 'letter.txt', 'text/plain')).toBe(true);
    expect(attachmentCompatibility(field('Resume', { constraints: { accept: '.pdf' }, file: { native: true, multiple: false, maxBytes: 5 } }),
      { filename: 'a.pdf', mime: 'application/pdf', size: 6 })).toMatch(/size limit/);
  });

  it('accepts a reference from a panel and a bounded payload only from the worker', () => {
    const uuid = () => crypto.randomUUID();
    const ref = { documentId: uuid(), checksum: 'a'.repeat(64), category: 'RESUME' };
    const operation = { kind: 'ATTACH_FILE', id: uuid(), fieldId: uuid(), frameId: 'main', reviewed: true, overwrite: false,
      attachment: ref, value: { type: 'document', reference: ref } };
    const base = { action: 'step', scope: { sessionId: uuid(), planId: uuid(), pageId: uuid(), scanId: uuid(), origin: 'https://example.test' },
      requestId: uuid(), expiresAt: Date.now() + 5000, protocol: executionProtocolVersion };
    const panel = { ...base, operation, type: 'applypilot/execution-request', profileId: uuid(), profileUpdatedAt: new Date().toISOString(),
      tabId: 1, windowId: 1, panelId: uuid() };
    const worker = { ...base, owner: uuid(), type: 'applypilot/execution-command' };
    const payload = { filename: 'a.txt', mime: 'text/plain', size: 2, checksum: ref.checksum, base64: 'YWI=' };
    const withBinary = { ...operation, value: { ...operation.value, payload } };
    expect(isExecutionRequest(panel)).toBe(true);
    expect(isExecutionRequest({ ...panel, operation: withBinary })).toBe(false);
    expect(isExecutionCommand({ ...worker, action: 'check-file', operation })).toBe(true);
    expect(isExecutionCommand({ ...worker, operation: withBinary })).toBe(true);
    expect(isExecutionCommand({ ...worker, operation: { ...operation, attachment: { ...ref, documentId: uuid() }, value: withBinary.value } })).toBe(false);
    expect(isExecutionCommand({ ...worker, operation: { ...operation, value: { ...withBinary.value, payload: { ...payload, size: 5 } } } })).toBe(false);
  });
});
