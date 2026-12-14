import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { browser } from 'wxt/browser';
import { extractedTextLimit, type ApplicantDocument } from '../../models/document';
import { normalizeDocumentText } from './Text';

export async function extractPdf(bytes: Uint8Array): Promise<ApplicantDocument['extraction']> {
  const assets = new URL('pdf/', browser.runtime.getURL('/sidepanel.html'));
  GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', assets).href;
  const task = getDocument({ data: bytes, useWasm: false, disableFontFace: true, useSystemFonts: false,
    cMapUrl: new URL('cmaps/', assets).href, cMapPacked: true, standardFontDataUrl: new URL('standard_fonts/', assets).href });
  const timeout = setTimeout(() => { void task.destroy().catch(() => {}); }, 20_000);
  try {
    const pdf = await task.promise;
    const warnings: string[] = [];
    const pages: string[] = [];
    let length = 0;
    for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, 100); pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const reader = page.streamTextContent().getReader();
      let pageText = '';
      let ended = false;
      let baseline: number | undefined;
      let lineSpacing: number | undefined;
      try {
        while (length + pageText.length <= extractedTextLimit) {
          const chunk = await reader.read();
          if (chunk.done) { ended = true; break; }
          for (const item of chunk.value.items) {
            if (!('str' in item)) continue;
            if (item.str.trim() && item.transform[1] === 0 && item.transform[2] === 0) {
              const y = item.transform[5] as number;
              const step = baseline === undefined ? 0 : baseline - y;
              if (step > 0.5 && item.height > 0) {
                const paragraph = step > (lineSpacing ?? item.height * 1.45) * 1.55;
                if (paragraph) pageText = pageText.trimEnd() + '\n\n';
                else lineSpacing = step;
              }
              baseline = y;
            }
            const remaining = extractedTextLimit + 1 - length - pageText.length;
            pageText += (item.str.slice(0, remaining) + (item.hasEOL ? '\n' : ' ')).slice(0, remaining);
            if (length + pageText.length > extractedTextLimit) break;
          }
        }
      } finally {
        if (!ended) await reader.cancel().catch(() => {});
        reader.releaseLock();
        page.cleanup();
      }
      if (pageText.trim()) pages.push(pageText);
      length += pageText.length;
      if (length > extractedTextLimit) { warnings.push('The extracted text reached the local size limit.'); break; }
    }
    if (pdf.numPages > 100) warnings.push('Only the first 100 pages were inspected.');
    const originalText = normalizeDocumentText(pages.join('\n\n')).slice(0, extractedTextLimit);
    if (!originalText) warnings.push('No readable text layer was found. Image-based PDFs require OCR.');
    return { originalText, status: originalText ? 'ready' : 'unavailable', warnings, pageCount: pdf.numPages };
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    return { originalText: '', status: 'failed', warnings: [name === 'PasswordException' ?
      'This PDF is password protected. Use an unlocked copy to extract text.' :
      'The PDF could not be read within the local parsing limits. Try an exported copy.'] };
  } finally {
    clearTimeout(timeout);
    await task.destroy().catch(() => {});
  }
}
