// Plain text from the document types professionals actually send: PDF (with OCR for scanned pages), Word,
// Excel, PowerPoint, OpenDocument, RTF, HTML, e-mail (.eml), images (OCR) and plain text. Runs in the browser
// engine and in Node (desktop, benchmark); OCR is only available where the caller provides it.
// Office files are read straight from their XML in one linear pass per part (no document model is built), and
// only the parts that hold text are inflated.
import { extractPdfText, type OcrPage } from '../pdf/extract';
import { openZip, type Archive } from './zip';

export interface ExtractDeps {
  pdfjs: any;
  /** OCR for a rendered PDF page (browser engine). */
  ocrPage?: OcrPage;
  /** OCR for an image file (browser engine). */
  ocrImage?: (bytes: Uint8Array, name: string, onProgress?: (frac: number) => void) => Promise<string>;
}

export type ExtractProgress = (frac: number, label: string) => void;

export const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff'];
const ext = (name: string) => name.toLowerCase().replace(/^.*(\.[^.]+)$/, '$1');
const chars = (text: string) => `${(text.length / 1000).toFixed(1)}k chars`;

const ENTITY: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
/** XML entities in one pass; most strings have none and are returned as they are. */
const decodeXml = (s: string) =>
  s.indexOf('&') < 0
    ? s
    : s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|quot|apos|amp));/gi, (m, d, h, n) =>
        d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : (ENTITY[n.toLowerCase()] ?? m),
      );

/** Text runs of an Office/OpenDocument XML part, one paragraph per line. */
function xmlText(xml: string, run: string, para: string): string {
  return xml
    .replace(new RegExp(`</${para}>`, 'g'), '\n')
    .replace(/<a:br\/>|<w:br\/>|<text:line-break\/>|<text:tab\/>|<w:tab\/>/g, (m) => (m.includes('tab') ? '\t' : '\n'))
    .replace(new RegExp(`<${run}(?:\\s[^>]*)?>([^<]*)</${run}>`, 'g'), (_, t) => `\u0000${t}\u0000`)
    .replace(/<[^>]+>/g, '')
    .replace(/\u0000/g, '')
    .split('\n')
    .map((l) => decodeXml(l).trim())
    .filter(Boolean)
    .join('\n');
}

const byNumber = (a: string, b: string) => (+(a.match(/(\d+)\.xml$/)?.[1] ?? 0)) - +(b.match(/(\d+)\.xml$/)?.[1] ?? 0);
const attr = (attrs: string, name: string) => attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1];

/** Relationship id → part path, resolved against the folder of the part that owns the .rels file. */
function relTargets(rels: string | undefined, baseDir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of (rels ?? '').matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attr(m[1], 'Id');
    const target = attr(m[1], 'Target');
    if (!id || !target || attr(m[1], 'TargetMode') === 'External') continue;
    const parts = (target.startsWith('/') ? target.slice(1) : baseDir + target).split('/');
    const path: string[] = [];
    for (const p of parts) p === '..' ? path.pop() : p !== '.' && path.push(p);
    out.set(id, path.join('/'));
  }
  return out;
}

// ---------------------------------------------------------------- Excel

/** Excel's built-in date formats (numFmtId), see ECMA-376 18.8.30. */
const XLSX_DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** For each cell style index (s="…"): does it display a date? Read from xl/styles.xml. */
export function xlsxDateStyles(xml: string): boolean[] {
  const custom = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) custom.set(+m[1], decodeXml(m[2]));
  const isDateCode = (code: string) => /[dmyhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) && !/^(?:General|@|0[.,0#]*%?)$/i.test(code);
  const xfs = xml.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? '';
  return [...xfs.matchAll(/<xf [^>]*?numFmtId="(\d+)"/g)].map((m) => {
    const id = +m[1];
    return XLSX_DATE_FMT_IDS.has(id) || (custom.has(id) && isDateCode(custom.get(id)!));
  });
}

/** Excel date serial (1900 system) → "2026-07-01" (or "2026-07-01 14:30" with a time part). */
export function excelSerialToIso(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400000);
  const iso = new Date(ms).toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
}

/** "C12" → 2 (zero-based column index). */
function colIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + c - 64;
  }
  return n - 1;
}

/** Text of the <t> runs in a string item (<si>/<is>), without phonetic guides (<rPh>). */
function runText(xml: string): string {
  const t = xml.indexOf('<t');
  // Fast path: one plain <t> element (the usual case), read with indexOf instead of a regex.
  if (t >= 0 && xml.indexOf('<t', t + 2) < 0 && !xml.includes('<rPh')) {
    const open = xml.indexOf('>', t);
    const close = xml.indexOf('</t>', open);
    if (open < 0 || xml.charCodeAt(open - 1) === 47 /* <t/> */) return '';
    return close < 0 ? '' : decodeXml(xml.slice(open + 1, close));
  }
  if (xml.includes('<rPh')) xml = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)) out += m[1];
  return decodeXml(out);
}

/** Worksheets in workbook order with their tab names (via the workbook's relationships; sheetN order as fallback). */
async function xlsxSheets(zip: Archive): Promise<{ name: string; path: string }[]> {
  const wb = (await zip.text('xl/workbook.xml')) ?? '';
  const rels = relTargets(await zip.text('xl/_rels/workbook.xml.rels'), 'xl/');
  const listed = [...wb.matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => ({ name: decodeXml(attr(m[1], 'name') ?? ''), rid: attr(m[1], 'r:id') }));
  const viaRels = listed.map((s) => ({ name: s.name, path: (s.rid && rels.get(s.rid)) || '' })).filter((s) => /^xl\/worksheets\/[^/]+\.xml$/.test(s.path) && zip.has(s.path));
  if (viaRels.length) return viaRels;
  const files = zip.names.filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort(byNumber);
  return files.map((path, i) => ({ name: listed[i]?.name || String(i + 1), path }));
}

/** Value of attribute `key` (given as ' t="') in a short attribute string, found with indexOf. */
function cellAttr(attrs: string, key: string): string | undefined {
  const i = attrs.indexOf(key);
  if (i < 0) return undefined;
  const start = i + key.length;
  return attrs.slice(start, attrs.indexOf('"', start));
}

/** One worksheet as tab-separated rows, in a single left-to-right pass over its XML. */
function sheetRows(xml: string, shared: string[], dateStyles: boolean[]): string[] {
  const rows: string[] = [];
  const dates = new Map<number, string>(); // date columns repeat the same few serials
  let cells: string[] = [];
  let filled = false;
  let next = 0;
  const flush = () => {
    if (filled) {
      let end = cells.length;
      while (end > 0 && !cells[end - 1]) end--;
      rows.push(cells.slice(0, end).join('\t'));
    }
    cells = [];
    filled = false;
    next = 0;
  };
  const re = /<row\b[^>]*>|<\/row>|<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  for (let m: RegExpExecArray | null; (m = re.exec(xml)); ) {
    if (m[1] === undefined) {
      // <row …>, </row> or <row …/>: a row boundary.
      flush();
      continue;
    }
    const attrs = ' ' + m[1];
    const body = m[2];
    const ref = cellAttr(attrs, ' r="');
    const col = ref ? colIndex(ref) : next;
    next = col + 1;
    if (!body) continue;
    const type = cellAttr(attrs, ' t="');
    const vs = body.indexOf('<v>');
    const v = vs < 0 ? undefined : body.slice(vs + 3, body.indexOf('</v>', vs));
    let text: string | undefined;
    if (type === 's') text = v != null ? (shared[+v] ?? '') : undefined;
    else if (type === 'inlineStr') text = runText(body);
    else if (type === 'b') text = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : undefined;
    else if (v != null) {
      const style = +(cellAttr(attrs, ' s="') ?? -1);
      const n = type !== 'str' && type !== 'e' && dateStyles[style] ? Number(v) : NaN;
      if (n > 0 && n < 2958466) {
        text = dates.get(n);
        if (text === undefined) dates.set(n, (text = excelSerialToIso(n)));
      } else text = decodeXml(v);
    }
    if (text == null) continue;
    while (cells.length < col) cells.push('');
    cells[col] = text;
    if (!filled && /\S/.test(text)) filled = true;
  }
  flush();
  return rows;
}

/**
 * Sheets as tab-separated rows. Cells keep their column position (empty cells stay as empty fields), so "Debit" and
 * "Credit" amounts stay in their own columns, and date serials are written as dates.
 */
async function xlsxText(zip: Archive): Promise<string> {
  const [ss, styles, sheets] = await Promise.all([zip.text('xl/sharedStrings.xml'), zip.text('xl/styles.xml'), xlsxSheets(zip)]);
  const shared: string[] = [];
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) shared.push(m[1] ? runText(m[1]) : '');
  const dateStyles = xlsxDateStyles(styles ?? '');
  const out: string[] = [];
  for (const s of sheets) {
    const xml = await zip.text(s.path);
    if (xml == null) continue;
    out.push(`--- Sheet ${s.name} ---\n${sheetRows(xml, shared, dateStyles).join('\n')}`);
  }
  return out.join('\n\n');
}

// ---------------------------------------------------------------- Word

const DOCX_TAG = /<(\/?)(w:tab|w:tbl|w:tc|w:tr|w:txbxContent|w:t|w:p|w:br|w:cr|w:noBreakHyphen|mc:Fallback)\b([^>]*?)(\/?)>/g;

/**
 * Text of one WordprocessingML part (body, header, footer, notes, comments) in a single pass over its XML.
 * Paragraphs are separated by a blank line, line breaks stay line breaks, table rows become tab-separated lines,
 * text boxes are read once (their VML fallback copy is skipped).
 */
export function docxPartText(xml: string): string {
  const out: string[] = [];
  const tables: { rows: string[]; cells: string[]; parts: string[] }[] = [];
  const outer: string[] = []; // paragraphs interrupted by a text box inside them
  let para = '';
  let tStart = -1;
  let skip = 0;
  const emit = (text: string) => {
    if (!text) return;
    if (tables.length) tables[tables.length - 1].parts.push(text);
    else out.push(text);
  };
  DOCX_TAG.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = DOCX_TAG.exec(xml)); ) {
    const [, close, tag, attrs, self] = m;
    if (tag === 'mc:Fallback') {
      if (!self) skip += close ? -1 : 1;
      continue;
    }
    if (skip > 0) continue;
    switch (tag) {
      case 'w:t':
        if (close) {
          if (tStart >= 0) para += decodeXml(xml.slice(tStart, m.index));
          tStart = -1;
        } else if (!self) tStart = DOCX_TAG.lastIndex;
        break;
      case 'w:p':
        if (close) {
          emit(para.trim());
          para = '';
        }
        break;
      case 'w:br':
      case 'w:cr':
        if (!close) para += '\n';
        break;
      case 'w:tab':
        // <w:tab w:val=… w:pos=…/> inside <w:tabs> defines a tab stop; only a run's <w:tab/> is a character.
        if (!close && !attrs.includes('w:pos')) para += tables.length ? ' ' : '\t';
        break;
      case 'w:noBreakHyphen':
        para += '-';
        break;
      case 'w:txbxContent':
        if (self) break;
        if (close) para = outer.pop() ?? '';
        else {
          outer.push(para);
          para = '';
        }
        break;
      case 'w:tbl':
        if (self) break;
        if (!close) tables.push({ rows: [], cells: [], parts: [] });
        else {
          const t = tables.pop();
          if (t) emit(t.rows.join('\n'));
        }
        break;
      case 'w:tr':
        if (close && tables.length) {
          const t = tables[tables.length - 1];
          let end = t.cells.length;
          while (end > 0 && !t.cells[end - 1]) end--;
          if (end) t.rows.push(t.cells.slice(0, end).join('\t'));
          t.cells = [];
        }
        break;
      case 'w:tc':
        if (close && tables.length) {
          const t = tables[tables.length - 1];
          t.cells.push(t.parts.join(' ').replace(/\s*[\t\n]\s*/g, ' '));
          t.parts = [];
        }
        break;
    }
  }
  emit(para.trim());
  return out.join('\n\n');
}

/** Word: headers, body, foot-/endnotes, footers and comments. Identical headers/footers (first/even page) once. */
async function docxText(zip: Archive): Promise<string> {
  const rootRels = relTargets(await zip.text('_rels/.rels'), '');
  const main = [...rootRels.values()].find((p) => /^word\/[^/]+\.xml$/.test(p) && zip.has(p)) ?? 'word/document.xml';
  const named = (re: RegExp) => zip.names.filter((n) => re.test(n)).sort(byNumber);
  const read = async (paths: string[]) => {
    const seen = new Set<string>();
    for (const t of await Promise.all(paths.map(async (p) => docxPartText((await zip.text(p)) ?? '')))) if (t) seen.add(t);
    return [...seen].join('\n\n');
  };
  const [headers, body, notes, footers, comments] = await Promise.all([
    read(named(/^word\/header\d*\.xml$/)),
    read([main]),
    read(['word/footnotes.xml', 'word/endnotes.xml'].filter((p) => zip.has(p))),
    read(named(/^word\/footer\d*\.xml$/)),
    read(zip.has('word/comments.xml') ? ['word/comments.xml'] : []),
  ]);
  return [
    headers && `--- Header ---\n${headers}`,
    body,
    notes && `--- Notes ---\n${notes}`,
    footers && `--- Footer ---\n${footers}`,
    comments && `--- Comments ---\n${comments}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// ---------------------------------------------------------------- PowerPoint, OpenDocument

async function pptxText(zip: Archive): Promise<string> {
  const slides = zip.names.filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f)).sort(byNumber);
  const notes = zip.names.filter((f) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(f)).sort(byNumber);
  const texts = await Promise.all(
    slides.map(async (f, i) => {
      let t = xmlText((await zip.text(f)) ?? '', 'a:t', 'a:p');
      const n = notes[i] && xmlText((await zip.text(notes[i])) ?? '', 'a:t', 'a:p');
      if (n) t += `\n[notes] ${n}`;
      return `--- Slide ${i + 1} ---\n${t}`;
    }),
  );
  return texts.join('\n\n');
}

async function odfText(zip: Archive): Promise<string> {
  const xml = (await zip.text('content.xml')) ?? '';
  return xml
    .replace(/<text:(?:p|h)[^>]*\/>/g, '\n')
    .replace(/<\/text:(?:p|h)>|<\/table:table-row>/g, '\n')
    .replace(/<\/table:table-cell>/g, '\t')
    .replace(/<text:tab\/>/g, '\t')
    .replace(/<text:line-break\/>/g, '\n')
    .replace(/<text:s(?: text:c="(\d+)")?\/>/g, (_, n) => ' '.repeat(+(n ?? 1)))
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map((l) => decodeXml(l).replace(/\t+$/, '').trim())
    .filter(Boolean)
    .join('\n');
}

/** RTF → text: drops control words, groups like font tables, and decodes \'hh and \uN escapes. */
export function rtfText(rtf: string): string {
  let out = '';
  let depth = 0;
  const skipAt: number[] = [];
  const skipping = () => skipAt.length > 0 && depth >= skipAt[skipAt.length - 1];
  for (let i = 0; i < rtf.length; i++) {
    const c = rtf[i];
    if (c === '{') {
      depth++;
      const m = rtf.slice(i + 1, i + 30).match(/^\\\*?\\?(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|\*)/);
      if (m && !skipping()) skipAt.push(depth);
      continue;
    }
    if (c === '}') {
      if (skipAt.length && skipAt[skipAt.length - 1] === depth) skipAt.pop();
      depth--;
      continue;
    }
    if (c === '\\') {
      const rest = rtf.slice(i + 1);
      let m: RegExpMatchArray | null;
      if ((m = rest.match(/^'([0-9a-f]{2})/i))) {
        if (!skipping()) out += new TextDecoder('windows-1252').decode(new Uint8Array([parseInt(m[1], 16)]));
        i += 3;
      } else if ((m = rest.match(/^u(-?\d+)\s?\??/))) {
        if (!skipping()) out += String.fromCharCode(+m[1] < 0 ? +m[1] + 65536 : +m[1]);
        i += m[0].length;
      } else if ((m = rest.match(/^([a-z]+)(-?\d+)? ?/i))) {
        if (!skipping() && /^(par|line|row|sect|page)$/.test(m[1])) out += '\n';
        if (!skipping() && /^(tab|cell)$/.test(m[1])) out += '\t';
        i += m[0].length;
      } else {
        if (!skipping() && /[\\{}]/.test(rest[0])) out += rest[0];
        i += 1;
      }
      continue;
    }
    if (!skipping() && c !== '\r' && c !== '\n') out += c;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** HTML → readable text (block elements become line breaks; scripts and styles are dropped). */
export function htmlText(html: string): string {
  return decodeXml(
    html
      .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article|table|blockquote)>/gi, '\n')
      .replace(/<\/t[dh]>/gi, '\t')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' '),
  )
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

const qpDecode = (s: string) => {
  const bytes: number[] = [];
  const src = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '=' && /^[0-9A-F]{2}$/i.test(src.slice(i + 1, i + 3))) {
      bytes.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...new TextEncoder().encode(src[i]));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
};
const b64Decode = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
/** "=?UTF-8?Q?M=C3=BCller?=" header words. */
const decodeWords = (s: string) =>
  s.replace(/=\?[^?]+\?([QB])\?([^?]*)\?=/gi, (_, enc, t) => (enc.toUpperCase() === 'B' ? b64Decode(t) : qpDecode(t.replace(/_/g, ' '))));

/** .eml → the headers people care about plus the readable body (text/plain preferred, else HTML). */
export function emlText(raw: string): string {
  const [head, ...rest] = raw.split(/\r?\n\r?\n/);
  const headers = head.replace(/\r?\n[ \t]+/g, ' ');
  const pick = (h: string) => headers.match(new RegExp(`^${h}:\\s*(.*)$`, 'mi'))?.[1];
  const lines = ['From', 'To', 'Cc', 'Date', 'Subject'].map((h) => (pick(h) ? `${h}: ${decodeWords(pick(h)!)}` : '')).filter(Boolean);
  const body = rest.join('\n\n');
  const decodePart = (h: string, b: string) => {
    const enc = h.match(/content-transfer-encoding:\s*([\w-]+)/i)?.[1]?.toLowerCase();
    const t = enc === 'base64' ? b64Decode(b) : enc === 'quoted-printable' ? qpDecode(b) : b;
    return /content-type:\s*text\/html/i.test(h) ? htmlText(t) : t;
  };
  const boundary = headers.match(/boundary="?([^";\s]+)"?/i)?.[1];
  let text = '';
  if (boundary) {
    const parts = body.split(`--${boundary}`).map((p) => {
      const [h, ...b] = p.replace(/^\r?\n/, '').split(/\r?\n\r?\n/);
      return { h, b: b.join('\n\n') };
    });
    const plain = parts.find((p) => /content-type:\s*text\/plain/i.test(p.h));
    const html = parts.find((p) => /content-type:\s*text\/html/i.test(p.h));
    const nested = parts.find((p) => /content-type:\s*multipart\//i.test(p.h));
    const attachments = parts.map((p) => p.h.match(/filename="?([^";\r\n]+)"?/i)?.[1]).filter(Boolean);
    text = plain ? decodePart(plain.h, plain.b) : html ? decodePart(html.h, html.b) : nested ? emlText(`${nested.h}\n\n${nested.b}`) : '';
    if (attachments.length) text += `\n\n[attachments: ${attachments.join(', ')}]`;
  } else text = decodePart(headers, body);
  return [...lines, '', text.trim()].join('\n');
}

/** pdf.js errors in plain words, so the Vault and the chat say why a PDF can't be read. */
export function pdfProblem(name: string, err: { name?: string; message?: string }): string {
  if (err.name === 'PasswordException' || /password/i.test(err.message ?? '')) return `${name} is password-protected. Save a copy without the password and add that.`;
  if (err.name === 'InvalidPDFException' || /Invalid PDF|Missing PDF|bad XRef/i.test(err.message ?? '')) return `${name} is damaged or not a real PDF. Save it again as PDF and add that.`;
  return `${name} could not be read (${err.message ?? 'unknown error'}).`;
}

/** Plain text of a document. Throws for files that have no readable text. */
export async function extractText(name: string, bytes: Uint8Array, deps: ExtractDeps, onProgress?: ExtractProgress): Promise<{ text: string; meta: string }> {
  const e = ext(name);
  if (e === '.pdf') {
    const { text, pages, empty, ocrPages } = await extractPdfText(bytes, deps.pdfjs, { ocrPage: deps.ocrPage, onProgress }).catch((err: Error) => {
      throw new Error(pdfProblem(name, err));
    });
    if (empty) throw new Error(deps.ocrPage ? `${name}: no readable text found, even with text recognition (OCR).` : `${name} has no text layer (scanned PDF?). OCR is only available in the browser extension.`);
    const meta = `${pages} page${pages > 1 ? 's' : ''}${ocrPages ? ` · ${ocrPages} read by OCR` : ''}`;
    return { text, meta };
  }
  if (IMAGE_EXT.includes(e)) {
    if (!deps.ocrImage) throw new Error(`${name}: images need OCR, which is only available in the browser extension.`);
    onProgress?.(0, 'reading image (OCR)');
    const text = await deps.ocrImage(bytes, name, (f) => onProgress?.(f, 'reading image (OCR)'));
    if (text.replace(/\s/g, '').length < 5) throw new Error(`${name}: no readable text found in the image.`);
    return { text, meta: `image · OCR · ${chars(text)}` };
  }
  if (['.docx', '.xlsx', '.xlsm', '.pptx', '.odt', '.ods', '.odp'].includes(e)) {
    const zip = await openZip(bytes);
    const text = e === '.docx' ? await docxText(zip) : e.startsWith('.xls') ? await xlsxText(zip) : e === '.pptx' ? await pptxText(zip) : await odfText(zip);
    if (!text.trim()) throw new Error(`${name}: no text found.`);
    const unit = e.startsWith('.xls') || e === '.ods' ? 'spreadsheet' : e === '.pptx' || e === '.odp' ? 'slides' : 'document';
    return { text, meta: e === '.docx' ? chars(text) : `${unit} · ${chars(text)}` };
  }
  const raw = new TextDecoder().decode(bytes);
  if (e === '.rtf') {
    const text = rtfText(raw);
    return { text, meta: chars(text) };
  }
  if (e === '.html' || e === '.htm') {
    const text = htmlText(raw);
    return { text, meta: chars(text) };
  }
  if (e === '.eml') {
    const text = emlText(raw);
    return { text, meta: `e-mail · ${chars(text)}` };
  }
  return { text: raw, meta: chars(raw) };
}
