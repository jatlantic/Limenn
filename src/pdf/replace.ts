// Replaces words inside a PDF's own text, so the result reads like a document that was written that way: the old word
// is taken out of the page (not covered), the new one is set in the document's font, size and colour, and the lines of
// its paragraph are wrapped again. Where a page is built in a way this can't follow (text as Type 3 glyphs, rotated
// text, unknown encodings), it changes nothing there; the caller checks what is left.
import { PDFArray, PDFDict, type PDFDocument, PDFHexString, PDFName, PDFNumber, type PDFObject, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFFont, type StandardFonts } from 'pdf-lib';
import { type Op, parseContent, type Tok } from './content';
import { accentPath, type FontInfo, type Glyph, loadFont, readingAs, splitAccent, standardInfo, streamBytes } from './fonts';

export interface Replacer {
  /** Finds what to replace; each match is one unbroken word. Must be global. */
  pattern: RegExp;
  /** The new text, or null to leave the match. */
  value(match: string): string | null;
  /** The closest standard font for letters the document's font doesn't hold, and a text it can draw. */
  fallback(base: string): Promise<{ font: PDFFont; safe: (s: string) => string }>;
  standard(f: StandardFonts): Promise<PDFFont>;
}

type M = [number, number, number, number, number, number];
const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
function inv(m: M): M {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}

/** How a piece of text is drawn. */
interface Style {
  ctm: M;
  /** Page units per text unit, across and up. */
  sx: number;
  sy: number;
  size: number;
  tc: number;
  tz: number;
  tr: number;
  fill: string | null;
  stroke: string | null;
  fontKey: string;
  font: FontInfo;
  /** Index of the ET that ends this text: rewritten text goes right after it. */
  et: number;
}

interface Cell {
  text: string;
  hex: string;
  /** Advance on the page, with letter spacing. */
  w: number;
  x: number;
  y: number;
  st: Style;
  /** Where it came from (operator, glyph number in it); new text has none. */
  op: number;
  g: number;
  /** Width correction for a fallback font. */
  fit: number;
  /** An accent drawn over the letter (a path in 1/1000 of the size). */
  accent?: string;
}

interface Word {
  cells: Cell[];
  w: number;
  /** The space character drawn after it, if the original had one (keeps copying and searching right). */
  space: Cell | null;
}

interface Seg {
  y: number;
  x0: number;
  x1: number;
  size: number;
  words: Word[];
  gaps: number[];
  line: number;
}

interface Edge {
  at: number;
  from: number;
  to: number;
}

const em = (st: Style) => st.size * st.sy;
const fmt = (n: number) => (Math.abs(n) < 1e-5 ? '0' : String(Number(n.toFixed(4))));
const latin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const nums = (op: Op) => op.args.map((a) => (a.t === 'num' ? a.v : 0));

/** Reads the text of one stream: every glyph with its place and style, and the straight lines that bound columns. */
function scan(src: Uint8Array, ops: Op[], fonts: Map<string, FontInfo | null>) {
  const cells: Cell[] = [];
  const advances = new Map<number, { items: (number | Glyph)[]; size: number; tz: number; tc: number; tw: number }>();
  const v: Edge[] = [];
  const h: Edge[] = [];
  const raw = (op: Op) => {
    let s = '';
    for (let i = op.start; i < op.end; i++) s += String.fromCharCode(src[i]);
    return s;
  };
  let g = { ctm: ID, font: '', size: 0, tc: 0, tw: 0, tz: 1, tl: 0, ts: 0, tr: 0, fill: null as string | null, stroke: null as string | null, cs: '', CS: '' };
  const stack: (typeof g)[] = [];
  let tm = ID;
  let tlm = ID;
  let open: Style[] = [];
  let pen: [number, number] = [0, 0];
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    if (v.length + h.length > 8000) return;
    const [a, b, c, d, e, f] = g.ctm;
    const [X0, Y0, X1, Y1] = [a * x0 + c * y0 + e, b * x0 + d * y0 + f, a * x1 + c * y1 + e, b * x1 + d * y1 + f];
    if (Math.abs(X0 - X1) < 0.5 && Math.abs(Y0 - Y1) > 4) v.push({ at: X0, from: Math.min(Y0, Y1), to: Math.max(Y0, Y1) });
    else if (Math.abs(Y0 - Y1) < 0.5 && Math.abs(X0 - X1) > 4) h.push({ at: Y0, from: Math.min(X0, X1), to: Math.max(X0, X1) });
  };
  const move = (x: number, y: number) => {
    tlm = mul([1, 0, 0, 1, x, y], tlm);
    tm = tlm;
  };
  const show = (i: number, items: Tok[]) => {
    const font = fonts.get(g.font) ?? null;
    if (!font) {
      // Unknown widths: where the rest of this line stands can't be told, so it is left alone too.
      tm = [Number.NaN, 0, 0, 1, 0, 0];
      return;
    }
    const st: Style = { ctm: g.ctm, sx: 0, sy: 0, size: g.size, tc: g.tc, tz: g.tz, tr: g.tr, fill: g.fill, stroke: g.stroke, fontKey: g.font, font, et: -1 };
    const full = mul(tm, g.ctm);
    st.sx = full[0];
    st.sy = full[3];
    const upright = full[0] * g.size > 0 && full[3] * g.size > 0 && Math.abs(full[1]) < 1e-3 * Math.abs(full[0]) && Math.abs(full[2]) < 0.4 * Math.abs(full[3]);
    open.push(st);
    const list: (number | Glyph)[] = [];
    for (const it of items) {
      if (it.t === 'num') {
        list.push(it.v);
        tm = mul([1, 0, 0, 1, (-it.v / 1000) * g.size * g.tz, 0], tm);
      } else if (it.t === 'str')
        for (const gl of font.decode(it.v)) {
          const adv = (gl.w * g.size + g.tc + (gl.space ? g.tw : 0)) * g.tz;
          if (upright) {
            const p = mul([1, 0, 0, 1, 0, g.ts], mul(tm, g.ctm));
            cells.push({ text: gl.text, hex: gl.hex, w: adv * full[0], x: p[4], y: p[5], st, op: i, g: list.length, fit: 1 });
          }
          list.push(gl);
          tm = mul([1, 0, 0, 1, adv, 0], tm);
        }
    }
    advances.set(i, { items: list, size: g.size, tz: g.tz, tc: g.tc, tw: g.tw });
  };

  ops.forEach((op, i) => {
    const n = op.name;
    const a = nums(op);
    if (n === 'q') stack.push({ ...g });
    else if (n === 'Q') g = stack.pop() ?? g;
    else if (n === 'cm') g.ctm = mul(a as M, g.ctm);
    else if (n === 'BT') tm = tlm = ID;
    else if (n === 'ET') {
      for (const s of open) s.et = i;
      open = [];
    } else if (n === 'Tf') {
      g.font = op.args[0]?.t === 'name' ? op.args[0].v : '';
      g.size = a[1];
    } else if (n === 'Tc') g.tc = a[0];
    else if (n === 'Tw') g.tw = a[0];
    else if (n === 'Tz') g.tz = a[0] / 100;
    else if (n === 'TL') g.tl = a[0];
    else if (n === 'Ts') g.ts = a[0];
    else if (n === 'Tr') g.tr = a[0];
    else if (n === 'Td') move(a[0], a[1]);
    else if (n === 'TD') {
      g.tl = -a[1];
      move(a[0], a[1]);
    } else if (n === 'Tm') tm = tlm = a as M;
    else if (n === 'T*') move(0, -g.tl);
    else if (n === 'Tj') show(i, op.args);
    else if (n === 'TJ') show(i, op.args[0]?.t === 'arr' ? op.args[0].v : []);
    else if (n === "'" || n === '"') {
      if (n === '"') [g.tw, g.tc] = a;
      move(0, -g.tl);
      show(i, op.args.slice(-1));
    } else if (n === 'cs') g.cs = `${raw(op)} `;
    else if (n === 'CS') g.CS = `${raw(op)} `;
    else if (n === 'g' || n === 'rg' || n === 'k') g.fill = raw(op);
    else if (n === 'sc' || n === 'scn') g.fill = g.cs + raw(op);
    else if (n === 'G' || n === 'RG' || n === 'K') g.stroke = raw(op);
    else if (n === 'SC' || n === 'SCN') g.stroke = g.CS + raw(op);
    else if (n === 'm') pen = [a[0], a[1]];
    else if (n === 'l') {
      line(pen[0], pen[1], a[0], a[1]);
      pen = [a[0], a[1]];
    } else if (n === 're') {
      const [x, y, w, t] = a;
      line(x, y, x, y + t);
      line(x + w, y, x + w, y + t);
      line(x, y, x + w, y);
      line(x, y + t, x + w, y + t);
    }
  });
  return { cells: cells.filter((c) => Number.isFinite(c.x) && Number.isFinite(c.y) && c.st.et >= 0), advances, v, h };
}

const sumW = (cells: Cell[]) => cells.reduce((s, c) => s + c.w, 0);

/** Glyphs → lines → pieces of a line that belong together (a table cell, a paragraph's line) → words. */
function segments(cells: Cell[], v: Edge[]): Seg[] {
  const sorted = [...cells].sort((a, b) => b.y - a.y);
  const out: Seg[] = [];
  let lineNo = 0;
  for (let i = 0; i < sorted.length; ) {
    const tol = Math.max(0.3, 0.12 * em(sorted[i].st));
    let k = i + 1;
    while (k < sorted.length && sorted[k - 1].y - sorted[k].y <= tol && sorted[i].y - sorted[k].y <= 3 * tol) k++;
    // Same place, same order as drawn (zero-width marks stay behind their letter).
    const row = sorted.slice(i, k).sort((a, b) => a.x - b.x || a.op - b.op || a.g - b.g);
    i = k;
    lineNo++;
    let seg: Seg | null = null;
    let word: Word | null = null;
    let end = 0;
    for (const c of row) {
      const size = em(c.st);
      const blank = !c.text.trim() && c.text !== '';
      const gap: number = seg ? c.x - end : 0;
      // A list's bullet or number keeps its distance to the text: the text is a piece of its own.
      if (seg && !blank && gap > 0.45 * size && seg.words.length === 1 && MARKER.test(textOf(seg.words[0]))) seg = word = null;
      if (seg && (gap > 1.2 * size || gap < -0.6 * size || (gap > 0.5 * size && v.some((e) => e.at > end - 0.5 && e.at < c.x + 0.5 && e.from <= c.y && e.to >= c.y)))) seg = word = null;
      if (blank) {
        // A space ends the word; its width becomes part of the gap.
        const last: Word | undefined = seg?.words.at(-1);
        if (last && !last.space) last.space = c;
        word = null;
        continue;
      }
      if (!seg) {
        seg = { y: c.y, x0: c.x, x1: c.x, size, words: [], gaps: [], line: lineNo };
        out.push(seg);
        word = null;
      }
      if (word && c.x - end > 0.18 * size) word = null;
      if (!word) {
        if (seg.words.length) seg.gaps.push(c.x - end);
        word = { cells: [], w: 0, space: null };
        seg.words.push(word);
      }
      word.cells.push(c);
      seg.size = Math.max(seg.size, size);
      end = c.x + c.w;
      seg.x1 = end;
    }
  }
  for (const s of out) for (const w of s.words) w.w = w.cells.at(-1)!.x + w.cells.at(-1)!.w - w.cells[0].x;
  return out;
}

/** A list's bullet or number. */
const MARKER = /^([•◦▪‣·*–-]|\d{1,3}[.)]|[a-z]\))$/;
const textOf = (w: Word) => w.cells.map((c) => c.text).join('');
const near = (a: number, b: number, d = 0.7) => Math.abs(a - b) <= d;

/** The lines that form a paragraph with `s`: same left edge, size and spacing, each broken only because it was full. */
function paragraph(s: Seg, byLeft: Map<number, Seg[]>, alone: (s: Seg) => boolean, starts: (s: Seg) => boolean, pageRight: number, h: Edge[]): Seg[] {
  const key = Math.round(s.x0);
  const col = [key - 1, key, key + 1].flatMap((k) => byLeft.get(k) ?? []).filter((o) => near(o.x0, s.x0) && near(o.size, s.size, 0.3)).sort((a, b) => b.y - a.y);
  const at = col.indexOf(s);
  let [a, b] = [at, at];
  // The line spacing is the smaller distance to a neighbour; the larger one is the space between paragraphs.
  const spacing = [col[at - 1]?.y - s.y, s.y - col[at + 1]?.y].filter((d) => d >= 0.8 * s.size);
  const lead = Math.min(...spacing);
  const joins = (up: Seg, down: Seg) => {
    const d = up.y - down.y;
    if (starts(down)) return false; // a list entry of its own
    // A table's rows are no paragraph: a line drawn between them, or short entries next to others.
    if (h.some((e) => e.at < up.y && e.at > down.y && e.from < s.x0 + 1 && e.to > s.x0 + 1)) return false;
    if (!alone(up) && !alone(down) && Math.max(up.words.length, down.words.length) < 4) return false;
    if (d < 0.8 * s.size || d > 2 * s.size || !near(d, lead, 0.6)) return false;
    return true;
  };
  while (a > 0 && joins(col[a - 1], col[a])) a--;
  while (b < col.length - 1 && joins(col[b], col[b + 1])) b++;
  const chain = col.slice(a, b + 1);
  const right = Math.max(...col.map((o) => o.x1), chain.every(alone) ? pageRight : 0);
  // A line that had room for the next line's first word ended on purpose: the paragraph stops there.
  const full = (o: Seg, next: Seg) => o.x1 + 0.2 * o.size + next.words[0].w > right - 0.5 || /\[[A-Z_-]*-$/.test(textOf(o.words.at(-1)!));
  let [from, to] = [at - a, at - a];
  while (from > 0 && full(chain[from - 1], chain[from])) from--;
  while (to < chain.length - 1 && full(chain[to], chain[to + 1])) to++;
  return chain.slice(from, to + 1);
}

interface Placed {
  word: Word;
  x: number;
  y: number;
  k: number;
  s: number;
}

/** Rewrites one stream's text. Returns the new bytes, or null when nothing in it matched. */
async function rewriteStream(src: Uint8Array, fonts: Map<string, FontInfo | null>, box: [number, number], r: Replacer, addFont: (f: PDFFont) => string, addReading: (key: string, hex: string, ch: string) => string): Promise<{ bytes: Uint8Array; count: number } | null> {
  const ops = parseContent(src);
  const { cells, advances, v, h } = scan(src, ops, fonts);
  const segs = segments(cells, v);
  const byLeft = new Map<number, Seg[]>();
  for (const s of segs) {
    const k = Math.round(s.x0);
    const l = byLeft.get(k);
    if (l) l.push(s);
    else byLeft.set(k, [s]);
  }
  const hit = (t: string) => [...t.matchAll(new RegExp(r.pattern.source, 'g'))].some((m) => r.value(m[0]) != null);
  const pageRight = Math.max(0, ...segs.map((s) => s.x1));
  const pageLeft = Math.min(box[1], ...segs.map((s) => s.x0));
  const erased = new Map<number, Set<number>>();
  const added = new Map<number, string[]>();
  const done = new Set<Seg>();
  const perLine = new Map<number, number>();
  const marked = new Set<number>();
  for (const s of segs) {
    if (s.words.length === 1 && MARKER.test(textOf(s.words[0]))) marked.add(s.line);
    else perLine.set(s.line, (perLine.get(s.line) ?? 0) + 1);
  }
  const alone = (s: Seg) => perLine.get(s.line) === 1;
  let count = 0;

  const newCells = async (text: string, from: Cell): Promise<Cell[]> => {
    let { st } = from;
    let fit = 1;
    let glyphs = st.font.encode(text);
    if (!glyphs) {
      // Another copy of the same font on this page may hold the missing letters.
      for (const [key, f] of fonts) {
        if (glyphs || !f || f.base !== st.font.base) continue;
        glyphs = f.encode(text);
        if (glyphs) st = { ...st, fontKey: key, font: f };
      }
    }
    if (!glyphs) {
      const { font, safe } = await r.fallback(st.font.base);
      const info = standardInfo(font);
      const letters = [...text.normalize('NFC')].map((ch) => {
        const g = st.font.encode(ch);
        if (g) return { g: g[0], ch, a: null };
        const a = splitAccent(ch);
        const letter = a && st.font.encode(a.letter);
        return letter ? { g: letter[0], ch, a } : null;
      });
      if (letters.every((o) => o)) {
        const [bold, serif] = [/bold/i.test(font.name), /times/i.test(font.name)];
        return letters.map((o) => {
          const { g, ch, a } = o!;
          const w = (g.w * st.size + st.tc) * st.tz * st.sx;
          const cell = { text: ch, hex: g.hex, w, x: 0, y: from.y, st, op: -1, g: -1, fit: 1 };
          return a ? { ...cell, st: { ...st, fontKey: addReading(st.fontKey, g.hex, ch) }, accent: accentPath(a.mark, a.letter, g.w * 1000, bold, serif) } : cell;
        });
      }
      glyphs = info.encode(safe(text)) ?? [];
      // As wide as the document's own letters, so the word doesn't stand out.
      let [own, other] = [0, 0];
      for (const ch of 'etaonrisldhcumENRSTIA0123') {
        const g = st.font.encode(ch);
        if (g) [own, other] = [own + g[0].w, other + info.encode(ch)![0].w];
      }
      fit = other ? Math.min(1.25, Math.max(0.85, own / other)) : 1;
      st = { ...st, fontKey: addFont(font), font: info };
    }
    return glyphs.map((g) => ({ text: g.text, hex: g.hex, w: (g.w * st.size * fit + st.tc) * st.tz * st.sx, x: 0, y: from.y, st, op: -1, g: -1, fit }));
  };

  for (const seg of segs) {
    if (done.has(seg)) continue;
    const tail = /\[[A-Z_-]*-$/.test(textOf(seg.words.at(-1)!));
    if (!tail && !seg.words.some((w) => hit(textOf(w)))) continue;
    const para = paragraph(seg, byLeft, alone, (s) => marked.has(s.line), pageRight, h).filter((s) => !done.has(s));
    if (!para.includes(seg)) continue;

    // One list of words; a placeholder broken at its hyphen over two lines is one word again.
    const words: Word[] = [];
    for (const s of para)
      for (const [i, w] of s.words.entries()) {
        const prev = words.at(-1);
        if (i === 0 && prev && /\[[A-Z_-]*-$/.test(textOf(prev)) && hit(textOf(prev) + textOf(w))) words[words.length - 1] = { cells: [...prev.cells, ...w.cells], w: prev.w + w.w, space: w.space };
        else words.push(w);
      }
    if (!words.some((w) => hit(textOf(w)))) continue;

    const next: Word[] = [];
    for (const w of words) {
      const t = textOf(w);
      if (!hit(t)) {
        next.push(w);
        continue;
      }
      const at: number[] = []; // character → cell
      w.cells.forEach((c, i) => {
        for (let k = 0; k < c.text.length; k++) at.push(i);
      });
      let cur: Cell[] = [];
      let pos = 0;
      const flush = (space: Cell | null) => {
        if (cur.length) next.push({ cells: cur, w: sumW(cur), space });
        cur = [];
      };
      for (const m of t.matchAll(new RegExp(r.pattern.source, 'g'))) {
        const value = r.value(m[0]);
        if (value == null) continue;
        count++;
        const first = at[m.index];
        cur.push(...w.cells.slice(pos, first));
        // Set as one piece, so the whole value has one font; its spaces then end its words.
        for (const c of await newCells(value.replace(/\s+/g, ' ').trim(), w.cells[first])) {
          if (c.text === ' ') flush(c);
          else cur.push(c);
        }
        pos = at[m.index + m[0].length - 1] + 1;
      }
      cur.push(...w.cells.slice(pos));
      flush(w.space);
    }

    // The space there is: up to the next text or line on the right, else the page's own margin.
    const { size, x0 } = seg;
    const first = para[0];
    const last = para.at(-1)!;
    const multi = para.length > 1;
    const ys = para.map((p) => p.y);
    const sameLine = segs.filter((o) => para.some((p) => p.line === o.line && p !== o));
    const rightEdge = v.filter((e) => e.at > Math.max(...para.map((p) => p.x1)) - 1 && ys.some((y) => e.from <= y + 1 && e.to >= y - 1)).reduce((m, e) => Math.min(m, e.at), Number.POSITIVE_INFINITY);
    const leftEdge = v.filter((e) => e.at < x0 + 1 && ys.some((y) => e.from <= y + 1 && e.to >= y - 1)).reduce((m, e) => Math.max(m, e.at), Number.NEGATIVE_INFINITY);
    const nextX = sameLine.filter((o) => o.x0 > x0).reduce((m, o) => Math.min(m, o.x0), Number.POSITIVE_INFINITY);
    const prevX = sameLine.filter((o) => o.x1 <= x0 + 1).reduce((m, o) => Math.max(m, o.x1), Number.NEGATIVE_INFINITY);
    const pad = Number.isFinite(leftEdge) ? Math.min(6, Math.max(1.5, x0 - leftEdge)) : 2;
    const margin = Math.max(pageRight, Math.min(box[1] - 18, box[0] + box[1] - pageLeft));
    const limitR = Math.min(nextX - 0.4 * size, rightEdge - pad, margin);
    const limitL = Math.max(prevX + 0.4 * size, leftEdge + pad, Math.min(pageLeft, x0));

    // Right-aligned or centred single lines keep their edge or centre.
    const others = segs.filter((o) => o !== seg && o.line !== seg.line);
    const sharesLeft = others.some((o) => near(o.x0, x0, 0.4));
    const mid = (seg.x0 + seg.x1) / 2;
    const cellMid = Number.isFinite(leftEdge) && Number.isFinite(rightEdge) ? (leftEdge + rightEdge) / 2 : (box[0] + box[1]) / 2;
    const align = multi || sharesLeft ? 'left' : others.some((o) => near(o.x1, seg.x1, 0.4)) ? 'right' : near(mid, cellMid, 1) || others.some((o) => near((o.x0 + o.x1) / 2, mid, 0.4)) ? 'center' : 'left';

    const colRight = multi ? Math.max(...para.map((p) => p.x1)) : limitR;
    const justified = para.length > 2 && para.slice(0, -1).every((p) => near(p.x1, colRight, 1));
    const spaceGlyph = words[0].cells[0].st.font.encode(' ');
    const st0 = words[0].cells[0].st;
    const gaps = para.flatMap((p) => p.gaps).sort((a, b) => a - b);
    const gap = spaceGlyph ? (spaceGlyph[0].w * st0.size + st0.tc) * st0.tz * st0.sx : (gaps[gaps.length >> 1] ?? 0.27 * size);
    const lead = multi ? (first.y - last.y) / (para.length - 1) : 1.3 * size;

    // Text under the paragraph and lines across it say whether one more line fits.
    const below = Math.max(
      ...segs.filter((o) => o.y < last.y - 1 && o.x1 > x0 && o.x0 < limitR).map((o) => o.y + 0.8 * o.size),
      ...h.filter((e) => e.at < last.y - 1 && e.to > x0 && e.from < limitR).map((e) => e.at + 2),
      box[0],
    );
    const spare = align === 'left' && !Number.isFinite(nextX) && !Number.isFinite(prevX) && !Number.isFinite(rightEdge - leftEdge) && last.y - lead - 0.25 * size > below ? 1 : 0;

    const wrap = (k: number, right: number): Word[][] => {
      const lines: Word[][] = [[]];
      let x = 0;
      for (const w of next) {
        const l = lines.at(-1)!;
        if (l.length && x + gap * k + w.w * k > right - x0 + 0.05) {
          lines.push([w]);
          x = w.w * k;
        } else {
          x += (l.length ? gap * k : 0) + w.w * k;
          l.push(w);
        }
      }
      return lines;
    };
    const natural = (l: Word[]) => l.reduce((s, w) => s + w.w, 0) + gap * (l.length - 1);

    let k = 1;
    let lines: Word[][];
    if (align === 'left') {
      const fits = (max: number, min: number) => {
        for (k = 1; k >= min; k -= 0.01) {
          lines = wrap(k, colRight);
          if (lines.length <= max && lines.every((l) => natural(l) * k <= Math.max(colRight, limitR) - x0 + 0.1)) return true;
        }
        return false;
      };
      lines = [next];
      // A little narrower is invisible; after that one more line, if there is room; only then clearly narrower.
      if (!fits(para.length, 0.96) && !(spare && fits(para.length + 1, 0.96)) && !fits(para.length + spare, 0.5)) lines = [next];
    } else {
      lines = [next];
      const room = align === 'right' ? seg.x1 - limitL : 2 * Math.min(mid - limitL, limitR - mid);
      k = Math.max(0.5, Math.min(1, room / natural(next)));
    }
    // Narrow the letters down to 85 %, then make them smaller.
    const s = k < 0.85 ? k / 0.85 : 1;

    const placed: Placed[] = [];
    lines.forEach((l, i) => {
      const width = natural(l) * k;
      const y = i < para.length ? para[i].y : last.y - lead * (i - para.length + 1);
      let x = align === 'right' ? seg.x1 - width : align === 'center' ? mid - width / 2 : x0;
      let g = gap * k;
      if (justified && i < lines.length - 1 && l.length > 1) g = Math.min(2.6 * g, Math.max(g * 0.9, g + (colRight - x0 - width) / (l.length - 1)));
      for (const w of l) {
        placed.push({ word: w, x, y, k, s });
        x += w.w * k + g;
      }
    });

    for (const p of para) done.add(p);
    const baseline = new Map<Cell, number>();
    for (const p of para)
      for (const w of p.words)
        for (const c of w.space ? [...w.cells, w.space] : w.cells) {
          baseline.set(c, p.y);
          const e = erased.get(c.op);
          if (e) e.add(c.g);
          else erased.set(c.op, new Set([c.g]));
        }

    for (const p of placed) {
      let { x } = p;
      const list = p.word.space ? [...p.word.cells, p.word.space] : p.word.cells;
      for (let i = 0; i < list.length; ) {
        const c = list[i];
        const { st } = c;
        // Letters of one style go out together, with the original's kerning between them.
        let body = '';
        let w = 0;
        let j = i;
        for (; j < list.length && list[j].st === st && list[j].fit === c.fit && list[j].y === c.y; j++) {
          const here = list[j];
          const after = list[j + 1];
          body += here.hex;
          w += here.w;
          if (after && here.op >= 0 && after.op >= 0 && after.st === st && after !== p.word.space) {
            const kern = after.x - here.x - here.w;
            if (Math.abs(kern) > 0.001 && Math.abs(kern) < size) {
              body += `> ${fmt((-kern / (st.size * st.tz * st.sx)) * 1000)} <`;
              w += kern;
            }
          }
        }
        const hScale = st.tz * c.fit * (p.k / p.s);
        const dy = c.op >= 0 ? c.y - (baseline.get(c) ?? c.y) : 0;
        const m = mul([st.sx * p.s, 0, 0, st.sy * p.s, x, p.y + dy], inv(st.ctm));
        const u = st.size / 1000;
        const accent = c.accent ? ` ${mul([u * hScale, 0, 0, u, 0, 0], m).map((n) => n.toFixed(6)).join(' ')} cm ${c.accent}` : '';
        const out = `q BT ${st.fill ?? ''} ${st.stroke ?? ''} /${st.fontKey.replace(/[^A-Za-z0-9+._-]/g, (ch) => `#${ch.charCodeAt(0).toString(16).padStart(2, '0')}`)} ${fmt(st.size)} Tf ${fmt(hScale * 100)} Tz ${fmt(st.tc / c.fit)} Tc 0 Tw 0 Ts ${st.tr} Tr ${m.map(fmt).join(' ')} Tm [<${body}>] TJ ET${accent} Q`;
        const l = added.get(st.et);
        if (l) l.push(out);
        else added.set(st.et, [out]);
        x += w * p.k;
        i = j;
      }
    }
  }

  // Hidden text for screen readers and copying (ActualText) can hold the same words.
  const strings: { start: number; end: number; hex: string }[] = [];
  const walk = (t: Tok): void => {
    if (t.t === 'dict' || t.t === 'arr') t.v.forEach(walk);
    else if (t.t === 'str') {
      const s = PDFHexString.of([...t.v].map((b) => b.toString(16).padStart(2, '0')).join('')).decodeText();
      const n = replaceIn(s, r);
      if (n !== s) strings.push({ start: t.start, end: t.end, hex: PDFHexString.fromText(n).toString() });
    }
  };
  for (const op of ops) if (op.name === 'BDC' || op.name === 'DP') op.args.forEach(walk);
  if (!count && !strings.length) return null;

  const parts: Uint8Array[] = [];
  let at = 0;
  const put = (start: number, end: number, s: string) => {
    parts.push(src.subarray(at, start), latin(s));
    at = end;
  };
  let si = 0;
  ops.forEach((op, i) => {
    for (; si < strings.length && strings[si].end <= op.end; si++) put(strings[si].start, strings[si].end, strings[si].hex);
    const gone = erased.get(i);
    const a = advances.get(i);
    if (gone && a) {
      // The same operator without the letters taken out; numbers keep everything after them in its place.
      let body = '';
      let skip = 0;
      const num = () => {
        if (skip) body += ` ${fmt(skip)} `;
        skip = 0;
      };
      a.items.forEach((it, k) => {
        if (typeof it === 'number') skip += it;
        else if (gone.has(k)) skip -= (it.w + (a.tc + (it.space ? a.tw : 0)) / a.size) * 1000;
        else {
          num();
          body += `<${it.hex}>`;
        }
      });
      num();
      const pre = op.name === "'" ? 'T* ' : op.name === '"' ? `${nums(op)[0]} Tw ${nums(op)[1]} Tc T* ` : '';
      put(op.start, op.end, `${pre}[${body}] TJ`);
    }
    const extra = added.get(i);
    if (extra) put(op.end, op.end, `\n${extra.join('\n')}\n`);
  });
  parts.push(src.subarray(at));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return { bytes: out, count };
}

const replaceIn = (s: string, r: Replacer) => s.replace(new RegExp(r.pattern.source, 'g'), (m) => r.value(m) ?? m);

/** Everything outside the page text: title, author, bookmarks, links, form values, comments, alternative texts, XMP. */
function replaceStrings(pdf: PDFDocument, r: Replacer) {
  const fix = (o: PDFObject | undefined, key = ''): PDFObject | null => {
    if (!(o instanceof PDFString || o instanceof PDFHexString)) return null;
    if (key === 'URI') {
      const s = o.asString();
      const plain = s.replace(/%5B/gi, '[').replace(/%5D/gi, ']');
      const n = plain.replace(new RegExp(r.pattern.source, 'g'), (m) => (r.value(m) == null ? m : encodeURI(r.value(m)!)));
      return o instanceof PDFString && n !== plain ? PDFString.of(n.replace(/[()\\]/g, '\\$&')) : null;
    }
    let s: string;
    try {
      s = o.decodeText();
    } catch {
      return null;
    }
    const n = replaceIn(s, r);
    return n === s ? null : PDFHexString.fromText(n);
  };
  const visit = (o: PDFObject) => {
    if (o instanceof PDFDict)
      for (const [k, v] of o.entries()) {
        const n = fix(v, k.decodeText());
        if (n) o.set(k, n);
        else if (!(v instanceof PDFRef)) visit(v);
      }
    else if (o instanceof PDFArray)
      for (let i = 0; i < o.size(); i++) {
        const n = fix(o.get(i));
        if (n) o.set(i, n);
        else if (!(o.get(i) instanceof PDFRef)) visit(o.get(i));
      }
    else if (o instanceof PDFStream) visit(o.dict);
  };
  for (const [ref, o] of pdf.context.enumerateIndirectObjects()) {
    const whole = fix(o);
    if (whole) pdf.context.assign(ref, whole);
    else visit(o);
    if (o instanceof PDFRawStream && o.dict.get(PDFName.of('Type')) === PDFName.of('Metadata')) {
      const xml = new TextDecoder().decode(streamBytes(o));
      const n = xml.replace(new RegExp(r.pattern.source, 'g'), (m) => r.value(m)?.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`) ?? m);
      if (n !== xml) {
        const s = pdf.context.stream(new TextEncoder().encode(n), { Type: 'Metadata', Subtype: 'XML' });
        pdf.context.assign(ref, s);
      }
    }
  }
}

/** Replaces the words in the whole document (changed in place). Returns how many it replaced in the pages' text. */
export async function replaceText(pdf: PDFDocument, r: Replacer): Promise<number> {
  const { context } = pdf;
  const loaded = new Map<PDFObject, Promise<FontInfo | null>>();
  const forms = new Set<PDFObject>();
  const readings = new Map<PDFDict, Map<string, PDFRef>>();
  let total = 0;

  const process = async (res: PDFDict | undefined, read: () => Uint8Array, write: (b: Uint8Array) => void, box: [number, number]): Promise<void> => {
    const fontDict = res?.lookupMaybe(PDFName.of('Font'), PDFDict);
    const fonts = new Map<string, FontInfo | null>();
    for (const [k] of fontDict?.entries() ?? []) {
      const d = fontDict!.lookup(k);
      if (!(d instanceof PDFDict)) continue;
      if (!loaded.has(d)) loaded.set(d, loadFont(d, context, r.standard).catch(() => null));
      fonts.set(k.decodeText(), await loaded.get(d)!);
    }
    if (fontDict) {
      const add = (ref: PDFRef) => {
        const key = `F${ref.objectNumber}x`;
        fontDict.set(PDFName.of(key), ref);
        return key;
      };
      const addFont = (f: PDFFont) => add(f.ref);
      const addReading = (key: string, hex: string, ch: string) => {
        const font = fontDict.lookup(PDFName.of(key), PDFDict);
        const known = readings.get(font) ?? new Map<string, PDFRef>();
        readings.set(font, known);
        const ref = known.get(ch) ?? readingAs(context, font, hex, ch);
        known.set(ch, ref);
        return add(ref);
      };
      try {
        const done = await rewriteStream(read(), fonts, box, r, addFont, addReading);
        if (done) {
          write(done.bytes);
          total += done.count;
        }
      } catch {
        // Broken or unusual content: this stream stays as it is.
      }
    }
    const xo = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    for (const [k, v] of xo?.entries() ?? []) {
      const f = xo!.lookup(k);
      if (!(f instanceof PDFStream) || forms.has(f) || f.dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Form')) continue;
      forms.add(f);
      const bb = f.dict.lookupMaybe(PDFName.of('BBox'), PDFArray);
      const n = (i: number) => bb?.lookup(i, PDFNumber).asNumber() ?? 0;
      await process(
        f.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? res,
        () => streamBytes(f),
        (b) => {
          const s = context.flateStream(b);
          for (const [key, val] of f.dict.entries()) if (!['Filter', 'DecodeParms', 'Length'].includes(key.decodeText())) s.dict.set(key, val);
          if (v instanceof PDFRef) context.assign(v, s);
          else xo!.set(k, s);
          forms.add(s);
        },
        [n(0), n(2) || 1e6],
      );
    }
  };

  const retired: PDFRef[] = [];
  for (const page of pdf.getPages()) {
    const c = page.node.Contents();
    if (!c) continue;
    const entry = page.node.get(PDFName.of('Contents'));
    const list = c instanceof PDFArray ? c.asArray() : [entry!];
    const { x, width } = page.getCropBox();
    await process(
      page.node.Resources(),
      () => {
        const parts = list.map((o) => streamBytes(context.lookup(o) as PDFStream));
        const all = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
        let o = 0;
        for (const p of parts) {
          all.set(p, o);
          o += p.length;
          all[o++] = 10;
        }
        return all;
      },
      (b) => {
        page.node.set(PDFName.of('Contents'), context.register(context.flateStream(b)));
        for (const o of list) if (o instanceof PDFRef) retired.push(o);
      },
      [x, x + width],
    );
  }
  // The old page text would otherwise stay in the file, unused but readable. Pages can share a stream: keep those.
  const used = new Set<PDFObject>();
  for (const page of pdf.getPages()) {
    const e = page.node.get(PDFName.of('Contents'));
    if (e) used.add(e);
    const c = page.node.Contents();
    if (c instanceof PDFArray) for (const o of c.asArray()) used.add(o);
  }
  for (const ref of retired) if (!used.has(ref)) context.delete(ref);
  replaceStrings(pdf, r);
  return total;
}
