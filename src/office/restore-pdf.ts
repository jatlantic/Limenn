// A PDF the AI made only holds placeholders, and its text is baked in with subset fonts, so it can't be edited in place.
// Instead: read its text (pdf.js), fill in the real values, and write a simple new PDF (pdf-lib). Text only: layout,
// images and charts are not kept, and the first line of the copy says so.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { extractPdfText } from '../pdf/extract';
import { placeholderId, PLACEHOLDER_RE } from '../pii/vault';
import { type Lookup, type RestoreResult, restoreFileName } from './restore';

export const isPdfFile = (name: string) => /\.pdf$/i.test(name);

/** Fill the real values into plain text; unknown placeholders stay as they are. */
export function restoreText(text: string, lookup: Lookup): { text: string; restored: number; unknown: string[] } {
  let restored = 0;
  const unknown = new Set<string>();
  const out = text.replace(new RegExp(PLACEHOLDER_RE.source, 'g'), (m, id: string) => {
    const v = lookup(placeholderId(id))?.value;
    if (v == null) {
      unknown.add(m);
      return m;
    }
    restored++;
    return v;
  });
  return { text: out, restored, unknown: [...unknown] };
}

/** Standard PDF fonts only cover Latin-1 (WinAnsi): keep accents where possible, replace the rest. */
const winAnsi = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff€]/g, (c) => c.normalize('NFKD').replace(/[^\x20-\x7e]/g, '') || '?');

/** Write text as a simple A4 PDF: one paragraph per line, wrapped, with page breaks where the original had them. */
export async function textToPdf(text: string, title: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(winAnsi(title));
  pdf.setProducer('limenn');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const [W, H, M, SIZE, LEAD] = [595.28, 841.89, 56, 10.5, 14];
  const maxW = W - 2 * M;
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const newPage = () => {
    page = pdf.addPage([W, H]);
    y = H - M;
  };
  const line = (s: string, size = SIZE, color = rgb(0.08, 0.1, 0.2)) => {
    if (y < M) newPage();
    page.drawText(s, { x: M, y, size, font, color });
    y -= size === SIZE ? LEAD : size + 6;
  };
  line('Simple copy made by limenn with your real data filled in: text only, the original layout is not kept.', 8, rgb(0.45, 0.48, 0.6));
  y -= 4;
  const pages = winAnsi(text).split(/\n*--- Page \d+ ---\n/).filter((p, i) => i > 0 || p.trim());
  pages.forEach((body, i) => {
    if (i > 0) newPage();
    for (const para of body.split('\n')) {
      if (!para.trim()) {
        y -= LEAD / 2;
        continue;
      }
      let cur = '';
      for (const word of para.split(/(\s+)/)) {
        const next = cur + word;
        if (cur && font.widthOfTextAtSize(next.trimEnd(), SIZE) > maxW) {
          line(cur.trimEnd());
          cur = word.trimStart();
        } else cur = next;
      }
      if (cur.trim()) line(cur.trimEnd());
    }
  });
  return pdf.save();
}

/** A PDF the AI made → a simple new PDF with the real values. */
// biome-ignore lint: pdf.js has no usable types here
export async function restorePdf(name: string, bytes: Uint8Array, lookup: Lookup, pdfjs: any): Promise<RestoreResult> {
  const { text } = await extractPdfText(bytes, pdfjs);
  const r = restoreText(text, lookup);
  const outName = restoreFileName(name, lookup).replace(/\.pdf$/i, ' (limenn copy).pdf');
  return { name: outName, bytes: await textToPdf(r.text, outName), restored: r.restored, unknown: r.unknown };
}
