import { describe, expect, it } from 'vitest';
import { acceptsDocument, attachmentCategory, attachmentCompatibility } from '../../core/documents/Attachment';
import { extractDocument, validateDocument } from '../../core/documents/DocumentService';
import { buildResumeContext, resumeContextSource } from '../../core/documents/ResumeContext';
import { defaultDocumentPreferences, documentMimes, type ApplicantDocument } from '../../models/document';
import type { ScannedField } from '../../models/field';
import { executionProtocolVersion, isExecutionCommand, isExecutionRequest } from '../../lib/messaging/execution';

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
    expect(buildResumeContext(source, ['Built tests.'], (value) => value, ['Education'])).toEqual({
      sections: [{ document: 'Resume', section: 'Projects', text: 'One proj' }],
      warning: 'Document context was shortened to the configured character limit.',
    });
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
