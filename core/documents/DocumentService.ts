import { unzipSync } from 'fflate';
import { documentByteLimit, documentMimes, extractedTextLimit, MiB, type ApplicantDocument, type DocumentCategory,
  type DocumentFormat } from '../../models/document';
import { normalizeDocumentText } from './Text';

const zipMimes = ['application/zip', 'application/x-zip-compressed'];
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const strictWord = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

export async function validateDocument(file: File, maxMiB: number) {
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (!extension || !Object.hasOwn(documentMimes, extension)) throw new Error('Choose a PDF, DOCX, or UTF-8 TXT file.');
  const format = extension as DocumentFormat;
  const mime = documentMimes[format];
  if (!file.size) throw new Error('The file is empty.');
  if (file.size > Math.min(documentByteLimit, maxMiB * MiB)) throw new Error(`The file exceeds the ${maxMiB} MB limit.`);
  if (file.type && file.type !== mime && file.type !== 'application/octet-stream' &&
    !(format === 'docx' && zipMimes.includes(file.type))) throw new Error('The file type does not match its filename extension.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const signature = new TextDecoder().decode(bytes.subarray(0, 8));
  if (format === 'pdf' && !signature.startsWith('%PDF-') || format === 'docx' && !signature.startsWith('PK\u0003\u0004')) {
    throw new Error('The file header does not match its document format.');
  }
  return { bytes, format, mime };
}

function extractDocx(bytes: Uint8Array) {
  try {
    const seen = new Set<string>();
    const entries = unzipSync(bytes, { filter: ({ name, originalSize, size }) => {
      if (name !== 'word/document.xml' && name !== '[Content_Types].xml') return false;
      if (seen.has(name) || originalSize >= 4 * MiB || size > bytes.length) throw new Error('Invalid DOCX package part.');
      seen.add(name);
      return true;
    } });
    const types = entries['[Content_Types].xml'];
    const body = entries['word/document.xml'];
    if (!types || !body || !decode(types).includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')) throw new Error();
    const xml = decode(body);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error();
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const namespace = doc.documentElement.namespaceURI;
    if (doc.documentElement.localName !== 'document' || namespace !== word && namespace !== strictWord ||
      doc.querySelector('parsererror')) throw new Error();
    return Array.from(doc.getElementsByTagNameNS(namespace, 'p'), (paragraph) =>
      Array.from(paragraph.getElementsByTagNameNS(namespace, '*')).map((node) =>
        node.localName === 't' ? node.textContent ?? '' : node.localName === 'tab' ? '\t' :
          node.localName === 'br' ? '\n' : '').join('')).join('\n\n');
  } catch { throw new Error('This DOCX is unreadable or exceeds the extraction limits. Export a new .docx file and retry.'); }
}

export async function extractDocument(bytes: Uint8Array, format: DocumentFormat): Promise<ApplicantDocument['extraction']> {
  if (format === 'pdf') return (await import('./Pdf')).extractPdf(bytes);
  let text: string;
  if (format === 'docx') text = extractDocx(bytes);
  else {
    try {
      text = decode(bytes);
      // Scan code units directly to avoid allocating an array per character in large TXT files.
      for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index);
        if (code < 9 || code > 13 && code < 32) throw new Error();
      }
    } catch { throw new Error('Save the text file as UTF-8 and try again.'); }
  }
  const originalText = normalizeDocumentText(text);
  if (!originalText) throw new Error('The document contains no readable text.');
  return { status: 'ready', originalText: originalText.slice(0, extractedTextLimit),
    warnings: originalText.length > extractedTextLimit ? ['The extracted text reached the local size limit.'] : [] };
}

export async function checksum(bytes: BufferSource) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function prepareDocument(file: File, profileId: string, category: DocumentCategory, maxMiB: number, extracting: () => void) {
  const { bytes, format, mime } = await validateDocument(file, maxMiB);
  const digest = await checksum(bytes);
  extracting();
  const extraction = await extractDocument(bytes, format);
  const now = new Date().toISOString();
  const metadata: ApplicantDocument = { id: crypto.randomUUID(), profileId, category, name: file.name.slice(0, -format.length - 1),
    filename: file.name, format, mime, size: file.size, checksum: digest, createdAt: now, updatedAt: now, extraction };
  return { metadata, binary: file.slice() };
}
