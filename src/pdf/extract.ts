/** Reads one PDF page by OCR (rendered page → text). Provided by the browser engine; absent in Node. */
export type OcrPage = (page: any, onProgress?: (frac: number) => void) => Promise<string>;

/** Pages with fewer visible characters than this are treated as scanned and sent to OCR (when available). */
const MIN_PAGE_CHARS = 30;
/**
 * Pages requested ahead of the one being read, so the pdf.js worker parses the next pages while this thread joins
 * text (or waits for OCR). Bounded, so memory stays O(window), not O(pages).
 */
const READ_AHEAD = 4;

/** Form-field values ("Name: Anna Meier") and comments ("Comment (Lea Imhof): …") of one page, skipping values the
 *  page text already shows. */
export function annotationLines(annots: any[], pageText: string): string[] {
  const out: string[] = [];
  for (const a of annots) {
    if (a.subtype === 'Widget') {
      const raw = Array.isArray(a.fieldValue) ? a.fieldValue.join(', ') : a.fieldValue;
      const value = typeof raw === 'string' ? raw.trim() : '';
      // Checkboxes and radio buttons carry "Off"/"Yes"/export names, not text.
      if (!value || a.checkBox || a.radioButton || pageText.includes(value)) continue;
      const label = String(a.alternativeText || a.fieldName || '').trim();
      out.push(label ? `${label}: ${value}` : value);
    } else {
      const text = String(a.contentsObj?.str ?? '').trim();
      if (!text || pageText.includes(text)) continue;
      const who = String(a.titleObj?.str ?? '').trim();
      out.push(`Comment${who ? ` (${who})` : ''}: ${text}`);
    }
  }
  return out;
}

/**
 * Extract plain text from a PDF with pdf.js, one line per text row, pages separated by a marker.
 * Scanned pages (no usable text layer) are read with `ocrPage` when given, so mixed PDFs work too.
 */
export async function extractPdfText(
  data: ArrayBuffer | Uint8Array,
  pdfjs: any,
  opts: { ocrPage?: OcrPage; onProgress?: (frac: number, label: string) => void } = {},
): Promise<{ text: string; pages: number; empty: boolean; ocrPages: number }> {
  const task = pdfjs.getDocument({
    data: data instanceof Uint8Array ? data : new Uint8Array(data),
    isEvalSupported: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const parts: string[] = [];
    let ocrPages = 0;
    const load = (i: number) => {
      const p = doc.getPage(i).then(async (page: any) => ({ page, content: await page.getTextContent() }));
      p.catch(() => {}); // a failure is reported when that page is awaited, not as an unhandled rejection
      return p;
    };
    const ahead = new Map<number, Promise<{ page: any; content: any }>>();
    let requested = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      while (requested < Math.min(doc.numPages, i + READ_AHEAD)) {
        requested++;
        ahead.set(requested, load(requested));
      }
      const { page, content } = await ahead.get(i)!;
      ahead.delete(i);
      let line = '';
      const lines: string[] = [];
      for (const item of content.items as { str: string; hasEOL?: boolean }[]) {
        line += item.str;
        if (item.hasEOL) {
          lines.push(line);
          line = '';
        }
      }
      if (line) lines.push(line);
      let body = lines.join('\n').replace(/[ \t]+\n/g, '\n');
      // Form fields and comments aren't in the page text, so a filled-in form arrived empty and comments were lost.
      // Added after the page as "label: value" lines, so they are cleaned like everything else.
      const extra = annotationLines(await page.getAnnotations({ intent: 'display' }).catch(() => []), body);
      if (extra.length) body += (body ? '\n' : '') + extra.join('\n');
      if (body.replace(/\s/g, '').length < MIN_PAGE_CHARS && opts.ocrPage) {
        opts.onProgress?.((i - 1) / doc.numPages, `reading page ${i}/${doc.numPages} (OCR)`);
        const ocr = await opts.ocrPage(page, (f) => opts.onProgress?.((i - 1 + f) / doc.numPages, `reading page ${i}/${doc.numPages} (OCR)`));
        if (ocr.replace(/\s/g, '').length > body.replace(/\s/g, '').length) {
          body = ocr;
          ocrPages++;
        }
      }
      parts.push(`--- Page ${i} ---\n` + body);
      page.cleanup?.();
      opts.onProgress?.(i / doc.numPages, `reading page ${i}/${doc.numPages}`);
    }
    const text = parts.join('\n\n');
    const empty = text.replace(/--- Page \d+ ---/g, '').trim().length < 20;
    const pages = doc.numPages;
    return { text, pages, empty, ocrPages };
  } finally {
    // Frees the worker's copy of the document, also when a page fails.
    await task.destroy();
  }
}
