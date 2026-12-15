// What a PDF font's character codes mean: code → text and width, and back (which characters the file can still draw
// with it: embedded fonts usually hold only the letters the document uses).
import { Encodings } from '@pdf-lib/standard-fonts';
import { decodePDFRawStream, PDFArray, type PDFContext, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, type PDFRef, PDFStream, type PDFFont, StandardFonts } from 'pdf-lib';

export interface Glyph {
  hex: string;
  text: string;
  /** Advance for font size 1. */
  w: number;
  /** A one-byte code 32: word spacing applies to it. */
  space: boolean;
}

export interface FontInfo {
  base: string;
  decode(bytes: Uint8Array): Glyph[];
  /** The glyphs for a text, or null when the font can't draw all of it. */
  encode(text: string): Glyph[] | null;
}

const NAMES = new Map<string, string>();
for (const enc of [Encodings.WinAnsi, Encodings.Symbol])
  for (const cp of enc.supportedCodePoints) {
    const { name } = enc.encodeUnicodeCodePoint(cp);
    if (!NAMES.has(name)) NAMES.set(name, String.fromCodePoint(cp));
  }
for (const [k, v] of Object.entries({ ff: 'ff', fi: 'fi', fl: 'fl', ffi: 'ffi', ffl: 'ffl', f_i: 'fi', f_f: 'ff', f_l: 'fl', nbspace: ' ' })) NAMES.set(k, v);
function nameToText(name: string): string {
  const hit = NAMES.get(name) ?? NAMES.get(name.split('.')[0]);
  if (hit) return hit;
  const u = /^uni([0-9A-F]{4})$/.exec(name) ?? /^u([0-9A-F]{4,6})$/.exec(name);
  return u ? String.fromCodePoint(Number.parseInt(u[1], 16)) : '';
}

export const streamBytes = (s: PDFStream): Uint8Array => (s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : (s as unknown as { getUnencodedContents(): Uint8Array }).getUnencodedContents());

function utf16(hex: string): string {
  let out = '';
  for (let i = 0; i + 3 < hex.length; i += 4) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 4), 16));
  return out;
}

/** A ToUnicode map: character code → text. */
export function parseToUnicode(src: string): Map<number, string> {
  const map = new Map<number, string>();
  const num = (h: string) => Number.parseInt(h, 16);
  for (const m of src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const p of m[1].matchAll(/<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]*)>/g)) map.set(num(p[1].replace(/\s/g, '')), utf16(p[2].replace(/\s/g, '')));
  for (const m of src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const p of m[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const [a, b] = [num(p[1]), Math.min(num(p[2]), num(p[1]) + 65535)];
      if (p[3]) {
        const first = utf16(p[3]);
        const last = first.charCodeAt(first.length - 1);
        for (let c = a; c <= b; c++) map.set(c, first.slice(0, -1) + String.fromCharCode(last + c - a));
      } else [...p[4].matchAll(/<([0-9a-fA-F]+)>/g)].forEach((x, k) => map.set(a + k, utf16(x[1])));
    }
  return map;
}

const STD: [RegExp, StandardFonts][] = [
  [/^(Helvetica|Arial|ArialMT)$/, StandardFonts.Helvetica],
  [/^(Helvetica|Arial)[-,]Bold(MT)?$/, StandardFonts.HelveticaBold],
  [/^(Helvetica|Arial)[-,](Oblique|Italic)(MT)?$/, StandardFonts.HelveticaOblique],
  [/^(Helvetica|Arial)[-,]Bold(Oblique|Italic)(MT)?$/, StandardFonts.HelveticaBoldOblique],
  [/^Times(-Roman|NewRoman)?$/, StandardFonts.TimesRoman],
  [/^Times(NewRoman)?[-,]Bold$/, StandardFonts.TimesRomanBold],
  [/^Times(NewRoman)?[-,]Italic$/, StandardFonts.TimesRomanItalic],
  [/^Times(NewRoman)?[-,]BoldItalic$/, StandardFonts.TimesRomanBoldItalic],
  [/^Courier$/, StandardFonts.Courier],
  [/^Courier-Bold$/, StandardFonts.CourierBold],
  [/^Courier-Oblique$/, StandardFonts.CourierOblique],
  [/^Courier-BoldOblique$/, StandardFonts.CourierBoldOblique],
];

const hexByte = (n: number, len: number) => n.toString(16).padStart(len, '0');

/** Reads a font, or null for kinds whose text can't be told (Type 3, no Unicode map, …): its text is left alone. */
export async function loadFont(dict: PDFDict, ctx: PDFContext, std: (f: StandardFonts) => Promise<PDFFont>): Promise<FontInfo | null> {
  const name = (d: PDFDict, k: string) => {
    const v = d.lookup(PDFName.of(k));
    return v instanceof PDFName ? v.decodeText() : '';
  };
  const subtype = name(dict, 'Subtype');
  const fullName = name(dict, 'BaseFont');
  const subset = /^[A-Z]{6}\+/.test(fullName);
  const base = fullName.replace(/^[A-Z]{6}\+/, '');
  const tu = dict.lookup(PDFName.of('ToUnicode'));
  const toUni = tu instanceof PDFStream ? parseToUnicode(new TextDecoder('latin1').decode(streamBytes(tu))) : null;
  const widths = new Map<number, number>();
  const text = new Map<number, string>();
  let dw = 0;
  let bytes = 1;

  if (subtype === 'Type0') {
    if (name(dict, 'Encoding') !== 'Identity-H' || !toUni?.size) return null;
    bytes = 2;
    const desc = dict.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
    const d = desc.lookup(PDFName.of('DW'));
    dw = d instanceof PDFNumber ? d.asNumber() : 1000;
    const w = desc.lookup(PDFName.of('W'));
    if (w instanceof PDFArray)
      for (let i = 0; i + 1 < w.size(); ) {
        const first = w.lookup(i, PDFNumber).asNumber();
        const next = w.lookup(i + 1);
        if (next instanceof PDFArray) {
          for (let k = 0; k < next.size(); k++) widths.set(first + k, next.lookup(k, PDFNumber).asNumber());
          i += 2;
        } else {
          const width = w.lookup(i + 2, PDFNumber).asNumber();
          for (let c = first; c <= (next as PDFNumber).asNumber(); c++) widths.set(c, width);
          i += 3;
        }
      }
    for (const [c, t] of toUni) text.set(c, t);
  } else if (subtype === 'TrueType' || subtype === 'Type1' || subtype === 'MMType1') {
    const enc = dict.lookup(PDFName.of('Encoding'));
    const baseEnc = enc instanceof PDFName ? enc.decodeText() : enc instanceof PDFDict ? name(enc, 'BaseEncoding') : '';
    const stdFont = STD.find(([re]) => re.test(base))?.[1];
    if (/^(Symbol|ZapfDingbats)/.test(base) && !toUni) return null;
    // Without any encoding an embedded font's codes can mean anything.
    const known = !!baseEnc || enc instanceof PDFDict || !!stdFont;
    if (known) {
      const table = new TextDecoder(baseEnc === 'MacRomanEncoding' ? 'macintosh' : 'windows-1252').decode(Uint8Array.from({ length: 256 }, (_, i) => i));
      for (let c = 32; c < (baseEnc || stdFont ? 256 : 127); c++) if (table.charCodeAt(c) >= 32) text.set(c, table[c] === ' ' ? ' ' : table[c]);
      // Unused codes of this encoding draw a bullet (PDF 32000-1, Annex D).
      if (baseEnc === 'WinAnsiEncoding') for (const c of [127, 129, 141, 143, 144, 157]) text.set(c, '•');
      const diff = enc instanceof PDFDict ? enc.lookup(PDFName.of('Differences')) : undefined;
      if (diff instanceof PDFArray)
        for (let i = 0, c = 0; i < diff.size(); i++) {
          const v = diff.lookup(i);
          if (v instanceof PDFNumber) c = v.asNumber();
          else if (v instanceof PDFName) text.set(c++, nameToText(v.decodeText()));
        }
    }
    if (toUni) {
      if (subset) text.clear(); // only what the file really holds
      for (const [c, t] of toUni) text.set(c, t);
    }
    if (!text.size) return null;
    const w = dict.lookup(PDFName.of('Widths'));
    const fc = dict.lookup(PDFName.of('FirstChar'));
    if (w instanceof PDFArray && fc instanceof PDFNumber) {
      for (let i = 0; i < w.size(); i++) {
        const v = w.lookup(i);
        if (v instanceof PDFNumber) widths.set(fc.asNumber() + i, v.asNumber());
      }
      const mw = dict.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict)?.lookup(PDFName.of('MissingWidth'));
      if (mw instanceof PDFNumber) dw = mw.asNumber();
    } else {
      if (!stdFont) return null;
      const f = await std(stdFont);
      const can = new Set(f.getCharacterSet());
      for (const [c, t] of text) if (t && can.has(t.codePointAt(0)!)) widths.set(c, f.widthOfTextAtSize(t, 1000));
    }
  } else return null;

  // A subset without a Unicode map: only letters seen in use are sure to be there.
  const sure = !subset || !!toUni;
  const back = new Map<string, number>();
  const offer = (c: number, t: string) => {
    if (t && !back.has(t) && ((widths.get(c) ?? 0) > 0 || (bytes === 2 && dw > 0))) back.set(t, c);
  };
  if (sure) for (const [c, t] of text) offer(c, t);
  const glyph = (c: number): Glyph => ({ hex: hexByte(c, bytes * 2), text: text.get(c) ?? '', w: (widths.get(c) ?? dw) / 1000, space: bytes === 1 && c === 32 });
  return {
    base,
    decode(b) {
      const out: Glyph[] = [];
      for (let i = 0; i + bytes <= b.length; i += bytes) {
        const c = bytes === 2 ? b[i] * 256 + b[i + 1] : b[i];
        if (!sure) offer(c, text.get(c) ?? '');
        out.push(glyph(c));
      }
      return out;
    },
    encode(s) {
      const out: Glyph[] = [];
      for (const ch of s) {
        const c = back.get(ch) ?? (ch === ' ' ? back.get(' ') : undefined);
        if (c === undefined) return null;
        out.push(glyph(c));
      }
      return out;
    },
  };
}

/** A standard font as a fallback for letters the document's own font doesn't hold. */
export function standardInfo(f: PDFFont): FontInfo {
  const can = new Set(f.getCharacterSet());
  return {
    base: f.name,
    decode: () => [],
    encode(s) {
      const out: Glyph[] = [];
      for (const ch of s) {
        if (!can.has(ch.codePointAt(0)!)) return null;
        out.push({ hex: (f.encodeText(ch) as PDFHexString).asString(), text: ch, w: f.widthOfTextAtSize(ch, 1), space: ch === ' ' });
      }
      return out;
    },
  };
}

/** Accents that can be drawn over a letter of the document's own font, as Helvetica's outlines (1/1000 of the size, its
 *  glyphs are 333 wide). Dots are given by their corners and drawn round for serif fonts. */
const ACCENTS: Record<string, { regular: number[][]; bold: number[][] }> = {
  '\u0308': { regular: [[40, 604, 142, 706], [191, 604, 293, 706]], bold: [[6, 614, 121, 729], [212, 614, 327, 729]] },
  '\u0301': { regular: [[122, 593, 205, 593, 319, 734, 218, 734]], bold: [[108, 604, 213, 604, 356, 750, 215, 750]] },
  '\u0300': { regular: [[211, 593, 128, 593, 14, 734, 115, 734]], bold: [[225, 604, 120, 604, -23, 750, 118, 750]] },
  '\u0302': { regular: [[21, 593, 98, 593, 166, 680, 235, 593, 312, 593, 214, 734, 119, 734]], bold: [[-10, 604, 98, 604, 167, 680, 236, 604, 343, 604, 237, 750, 97, 750]] },
};
/** How much higher an accent sits on a capital than on a small letter (Helvetica's cap height minus x-height). */
const CAP_RAISE = 195;

/** "ü" → "u" and its accent, when that is all the document's font lacks. Not for i and j (their own dot would stay). */
export function splitAccent(ch: string): { letter: string; mark: string } | null {
  const [letter, mark, more] = ch.normalize('NFD');
  return mark && !more && ACCENTS[mark] && /[A-Za-hk-z]/.test(letter) ? { letter, mark } : null;
}

/** The accent as a filled path for a letter `width` wide (1/1000), origin at the letter's start on the baseline. */
export function accentPath(mark: string, letter: string, width: number, bold: boolean, round: boolean): string {
  const dx = (width - 333) / 2;
  const dy = /[A-Z]/.test(letter) ? CAP_RAISE : 0;
  const n = (v: number) => String(Math.round(v * 10) / 10);
  return `${ACCENTS[mark][bold ? 'bold' : 'regular']
    .map((p) => {
      if (p.length === 4) {
        const [x0, y0, x1, y1] = [p[0] + dx, p[1] + dy, p[2] + dx, p[3] + dy];
        if (!round) return `${n(x0)} ${n(y0)} ${n(x1 - x0)} ${n(y1 - y0)} re`;
        const [cx, cy, r] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2];
        const k = r * 0.5523;
        const c = (...v: number[]) => `${v.map(n).join(' ')} c`;
        return `${n(x0)} ${n(cy)} m ${c(x0, cy + k, cx - k, y1, cx, y1)} ${c(cx + k, y1, x1, cy + k, x1, cy)} ${c(x1, cy - k, cx + k, y0, cx, y0)} ${c(cx - k, y0, x0, cy - k, x0, cy)} h`;
      }
      let out = '';
      for (let i = 0; i < p.length; i += 2) out += `${n(p[i] + dx)} ${n(p[i + 1] + dy)} ${i ? 'l' : 'm'} `;
      return `${out}h`;
    })
    .join(' ')} f`;
}

/** The same font once more, where the letter with code `hex` reads as `ch`: with the accent drawn over it, the word is
 *  still found and copied as it looks. */
export function readingAs(ctx: PDFContext, font: PDFDict, hex: string, ch: string): PDFRef {
  const to = [...ch.normalize('NFC')].map((c) => hexByte(c.charCodeAt(0), 4)).join('');
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <${'0'.repeat(hex.length)}> <${'F'.repeat(hex.length)}> endcodespacerange 1 beginbfchar <${hex}> <${to}> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  const copy = font.clone(ctx);
  copy.set(PDFName.of('ToUnicode'), ctx.register(ctx.flateStream(cmap)));
  return ctx.register(copy);
}
