// A PDF the AI made only holds placeholders. The real values are written into its own text (src/pdf/replace.ts): the
// placeholders leave the file, the values get the document's font, size and colour, and paragraphs wrap again, so the
// copy reads like a document written with them. Text that can't be changed that way (unusual fonts, text as drawings)
// is painted over instead: a box in that spot's background colour, the line again on top.
// If the original can't be opened for writing (encrypted), fall back to a simple text-only copy.
import { type PDFFont, PDFDocument, type PDFPage, popGraphicsState, pushGraphicsState, rgb, setCharacterSqueeze, StandardFonts } from 'pdf-lib';
import { extractPdfText } from '../pdf/extract';
import { replaceText } from '../pdf/replace';
import { placeholderId, PLACEHOLDER_RE } from '../pii/vault';
import { limennName, type Lookup, type RestoreResult, restoreFileName } from './restore';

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

/** Keep only characters the standard font can draw (WinAnsi: accents, – — • € …); map the rest to close ASCII. */
function fontSafe(font: PDFFont) {
  const ok = new Set(font.getCharacterSet());
  return (s: string) =>
    [...s.replace(/[−‒]/g, '-').replace(/[  ]/g, ' ')]
      .map((c) => (c === '\n' || ok.has(c.codePointAt(0)!) ? c : c === '\t' ? ' ' : c.normalize('NFKD').replace(/[^\x20-\x7e]/g, '') || '?'))
      .join('');
}

type Rgb = [number, number, number];
/** Colours of a rendered page, read at PDF coordinates (origin bottom-left). */
export interface PageSampler {
  /** Background around a box: the most common colour just outside its edges. */
  bg(x0: number, y0: number, x1: number, y1: number): Rgb;
  /** Text colour inside a box: the pixel that differs most from the background. */
  ink(x0: number, y0: number, x1: number, y1: number, bg: Rgb): Rgb;
}

/** Render a page with pdf.js onto a canvas to read its colours (browser only; null where there is no canvas). */
// biome-ignore lint: pdf.js page type
async function canvasSampler(page: any): Promise<PageSampler | null> {
  if (typeof document === 'undefined') return null;
  const scale = 2;
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  // intent 'print': renders without requestAnimationFrame, which never fires in the hidden engine page.
  await page.render({ canvas, canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const at = (x: number, y: number): Rgb => {
    const [cx, cy] = vp.convertToViewportPoint(x, y) as [number, number];
    const px = Math.min(width - 1, Math.max(0, Math.round(cx)));
    const py = Math.min(height - 1, Math.max(0, Math.round(cy)));
    const i = (py * width + px) * 4;
    return [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
  };
  return {
    bg(x0, y0, x1, y1) {
      const counts = new Map<string, { c: Rgb; n: number }>();
      const add = (c: Rgb) => {
        const k = c.map((v) => Math.round(v * 20)).join();
        const e = counts.get(k);
        if (e) e.n++;
        else counts.set(k, { c, n: 1 });
      };
      for (let i = 0; i <= 12; i++) {
        const x = x0 + ((x1 - x0) * i) / 12;
        add(at(x, y0 - 0.8));
        add(at(x, y1 + 0.8));
      }
      for (let i = 0; i <= 4; i++) {
        const y = y0 + ((y1 - y0) * i) / 4;
        add(at(x0 - 0.8, y));
        add(at(x1 + 0.8, y));
      }
      return [...counts.values()].sort((a, b) => b.n - a.n)[0].c;
    },
    ink(x0, y0, x1, y1, bg) {
      let best: Rgb = bg;
      let dist = 0;
      for (let ix = 0; ix <= 40; ix++)
        for (let iy = 1; iy < 6; iy++) {
          const c = at(x0 + ((x1 - x0) * ix) / 40, y0 + ((y1 - y0) * iy) / 6);
          const d = Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]);
          if (d > dist) [best, dist] = [c, d];
        }
      return dist > 0.6 ? best : luminance(bg) < 0.5 ? [1, 1, 1] : [0.1, 0.1, 0.12];
    },
  };
}
const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  size: number;
  fontName: string;
}

const FONT_FOR = { regular: StandardFonts.Helvetica, bold: StandardFonts.HelveticaBold, italic: StandardFonts.HelveticaOblique, monoItalic: StandardFonts.CourierOblique, monoBoldItalic: StandardFonts.CourierBoldOblique, boldItalic: StandardFonts.HelveticaBoldOblique, serif: StandardFonts.TimesRoman, serifBold: StandardFonts.TimesRomanBold, serifItalic: StandardFonts.TimesRomanItalic, serifBoldItalic: StandardFonts.TimesRomanBoldItalic, mono: StandardFonts.Courier, monoBold: StandardFonts.CourierBold } as const;
/** The closest standard font to the original's, from pdf.js's font flags and family ("Arial Bold" → Helvetica-Bold). */
function styleOf(f: { bold?: boolean; black?: boolean; italic?: boolean; name?: string; family?: string }): keyof typeof FONT_FOR {
  const n = `${f.name ?? ''} ${f.family ?? ''}`;
  const bold = !!f.bold || !!f.black || /bold|black|heavy|semibold|demi/i.test(n);
  const italic = !!f.italic || /italic|oblique/i.test(n);
  if (/courier|mono|consol|menlo/i.test(n)) return bold && italic ? 'monoBoldItalic' : bold ? 'monoBold' : italic ? 'monoItalic' : 'mono';
  if (/times|serif(?!.*sans)|georgia|garamond|cambria|minion|palatino|book ?antiqua/i.test(n) && !/sans/i.test(n)) return bold && italic ? 'serifBoldItalic' : bold ? 'serifBold' : italic ? 'serifItalic' : 'serif';
  return bold && italic ? 'boldItalic' : bold ? 'bold' : italic ? 'italic' : 'regular';
}

/** Join pieces of one line when a placeholder was split across them ("[PERSON-" + "7]"). */
function joinSplitPlaceholders(items: Item[]): Item[] {
  const out: Item[] = [];
  for (let i = 0; i < items.length; i++) {
    let cur = items[i];
    const open = (s: string) => (s.match(/\[/g)?.length ?? 0) > (s.match(/\]/g)?.length ?? 0) && /\[[A-Z_-]*\d*[^\]]*$/.test(s);
    let k = i + 1;
    while (open(cur.str) && k < items.length && k - i <= 4 && Math.abs(items[k].y - cur.y) < cur.size * 0.35 && items[k].x >= cur.x) {
      const nx = items[k];
      const gap = nx.x - (cur.x + cur.w);
      cur = { ...cur, str: cur.str + (gap > cur.size * 0.2 ? ' ' : '') + nx.str, w: nx.x + nx.w - cur.x };
      k++;
    }
    out.push(cur);
    i = k - 1;
  }
  return out;
}

/** The same PDF with the real values in its text. Returns null if it can't be opened for writing. */
// biome-ignore lint: pdf.js document type
async function paintPdf(bytes: Uint8Array, lookup: Lookup, pdfjs: any): Promise<{ bytes: Uint8Array; restored: number; unknown: string[] } | null> {
  let out: PDFDocument;
  try {
    out = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    return null; // encrypted or broken: the caller makes a simple copy instead
  }
  const fonts = new Map<string, PDFFont>();
  const fontOf = async (style: keyof typeof FONT_FOR) => {
    let f = fonts.get(style);
    if (!f) fonts.set(style, (f = await out.embedFont(FONT_FOR[style])));
    return f;
  };
  const safe = fontSafe(await fontOf('regular'));
  const unknown = new Set<string>();
  let restored = await replaceText(out, {
    pattern: PLACEHOLDER_RE,
    value: (m) => {
      const t = restoreText(m, lookup);
      return t.restored ? t.text : null;
    },
    fallback: async (base) => ({ font: await fontOf(styleOf({ name: base })), safe }),
    standard: async (f) => fontOf((Object.keys(FONT_FOR) as (keyof typeof FONT_FOR)[]).find((k) => FONT_FOR[k] === f) ?? 'regular'),
  });
  // What is still there: unknown placeholders, and text that could only be painted over.
  const doc = await pdfjs.getDocument({ data: await out.save(), isEvalSupported: false, verbosity: 0 }).promise;
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: Item[] = joinSplitPlaceholders(
        content.items
          // biome-ignore lint: pdf.js text item
          .filter((it: any) => it.str && it.transform && Math.abs(it.transform[1]) < 0.01 && Math.abs(it.transform[2]) < 0.01)
          // biome-ignore lint: pdf.js text item
          .map((it: any) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, size: Math.hypot(it.transform[2], it.transform[3]) || it.height || 10, fontName: it.fontName })),
      );
      const todo = items.filter((it) => new RegExp(PLACEHOLDER_RE.source).test(it.str));
      if (!todo.length) continue;
      const target: PDFPage = out.getPage(p - 1);
      // The text's own right edge on this page (its margin), so a longer line never runs past it.
      const rightEdge = Math.min(target.getWidth() - 24, Math.max(...items.map((o) => o.x + o.w)));
      // Reading the page's colours needs a render; never let it hold up the copy (fallback: white boxes, dark text).
      const sampler = await Promise.race([canvasSampler(page).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
      for (const it of todo) {
        const r = restoreText(it.str, lookup);
        r.unknown.forEach((u) => unknown.add(u));
        if (!r.restored) continue;
        restored += r.restored;
        // Same style as the original text: bold, italic, serif or monospace (its real name is known once rendered).
        // biome-ignore lint: pdf.js FontFaceObject (bold/italic/black/fallbackName getters, filled in by the render above)
        let face: any = null;
        try {
          face = page.commonObjs.has?.(it.fontName) ? page.commonObjs.get(it.fontName) : null;
        } catch {}
        const font = await fontOf(styleOf({ bold: face?.bold, black: face?.black, italic: face?.italic, name: face?.fallbackName, family: content.styles?.[it.fontName]?.fontFamily }));
        const text = safe(r.text);
        // Room to the right: up to the next text on the same line, else the page margin.
        const next = items.filter((o) => o !== it && Math.abs(o.y - it.y) < it.size * 0.35 && o.x > it.x + it.w - 0.5).reduce((m, o) => Math.min(m, o.x), Number.POSITIVE_INFINITY);
        const room = Math.max(it.w, (Number.isFinite(next) ? next - 3 : rightEdge) - it.x);
        const full = font.widthOfTextAtSize(text, it.size);
        // Too long: first narrow the letters (down to 65 %), only then make them smaller, so the line keeps its height.
        const squeeze = full > room ? Math.max(0.65, room / full) : 1;
        const size = full * squeeze > room ? Math.max(4, (it.size * room) / (full * squeeze)) : it.size;
        const width = Math.max(it.w, font.widthOfTextAtSize(text, size) * squeeze);
        const [x0, y0, x1, y1] = [it.x - 0.6, it.y - it.size * 0.26, it.x + width + 0.6, it.y + it.size * 0.92];
        const bg: Rgb = sampler?.bg(x0, y0, x1, y1) ?? [1, 1, 1];
        const ink: Rgb = sampler?.ink(it.x, y0, it.x + it.w, y1, bg) ?? (luminance(bg) < 0.5 ? [1, 1, 1] : [0.1, 0.1, 0.12]);
        target.drawRectangle({ x: x0, y: y0, width: x1 - x0, height: y1 - y0, color: rgb(...bg) });
        if (squeeze < 1) target.pushOperators(pushGraphicsState(), setCharacterSqueeze(squeeze * 100));
        target.drawText(text, { x: it.x, y: it.y + (it.size - size) * 0.3, size, font, color: rgb(...ink) });
        if (squeeze < 1) target.pushOperators(popGraphicsState());
      }
    }
  } finally {
    doc.destroy?.();
  }
  return { bytes: await out.save(), restored, unknown: [...unknown] };
}

/** Write text as a simple A4 PDF (fallback): one paragraph per line, wrapped, page breaks as in the original. */
export async function textToPdf(text: string, title: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const safe = fontSafe(font);
  pdf.setTitle(safe(title));
  pdf.setProducer('limenn');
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
  const pages = safe(text).split(/\n*--- Page \d+ ---\n/).filter((p, i) => i > 0 || p.trim());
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

/** A PDF the AI made → the same PDF with the real values painted in (or a simple text copy if that is impossible). */
// biome-ignore lint: pdf.js has no usable types here
export async function restorePdf(name: string, bytes: Uint8Array, lookup: Lookup, pdfjs: any): Promise<RestoreResult> {
  const outName = limennName(restoreFileName(name, lookup));
  const painted = await paintPdf(bytes, lookup, pdfjs);
  if (painted) return { name: outName, bytes: painted.bytes, restored: painted.restored, unknown: painted.unknown };
  const { text } = await extractPdfText(bytes, pdfjs);
  const r = restoreText(text, lookup);
  return { name: outName, bytes: await textToPdf(r.text, outName), restored: r.restored, unknown: r.unknown, simple: true };
}
