// Same-format uploads (requirement 3.1): a Word, Excel or PowerPoint file reaches the AI as a cleaned copy of itself
// instead of a .txt, so theme, masters, styles, tables, charts and images stay as they are. It is the reverse of
// restore.ts: every value detected in the file's text becomes its placeholder, wherever it occurs in the XML.
//
// Safety, in this order:
//  1. otherText(): text the extractor doesn't read (charts, SmartArt, comments, alt text, links, field codes,
//     properties, embedded workbooks) is added to the detection input, so every text in the file is checked.
//  2. Values are replaced in text split over runs, then anywhere else in the XML (attributes, link targets).
//  3. Authors, company and the preview thumbnail are removed.
//  4. verifyClean(): if any detected value is still in any part, the copy is refused and the .txt is sent instead.
import JSZip from 'jszip';
import { excelSerialToIso, xlsxDateStyles } from '../docvault/extract';
import { repairXlsxPart } from './restore';
export { MIME } from './mime';

export const SAME_FORMAT_EXT = ['.docx', '.docm', '.xlsx', '.xlsm', '.pptx', '.pptm'];
export const extOf = (name: string) => name.toLowerCase().replace(/^.*(\.[^.]+)$/, '$1');
export const isSameFormatFile = (name: string) => SAME_FORMAT_EXT.includes(extOf(name));
/** Larger files go as text: the copy travels base64 inside the job, to the chat page. */
export const SAME_FORMAT_MAX_BYTES = 20 * 1024 * 1024;


const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
const encode = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const encodeAttr = (s: string) => encode(s).replace(/"/g, '&quot;');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "8001", "12", "3.5": too likely to be a size or an id inside an attribute. */
const isShortNumber = (v: string) => !/\p{L}|@/u.test(v) && v.replace(/\D/g, '').length < 6;

const isXml = (path: string) => /\.(?:xml|rels)$/i.test(path);
const EMBEDDED_OFFICE = /\/embeddings\/[^/]+\.(?:xlsx|xlsm|docx|docm|pptx|pptm)$/i;
const PICTURE = /\/media\/[^/]+\.(?:png|jpe?g|gif|bmp|tiff?|emf|wmf|svg|heic)$/i;

/** Text containers and their text elements (as in restore.ts), plus chart and cell caches. */
const CONTAINERS: { container: RegExp; text: RegExp }[] = [
  { container: /<w:p[ >][\s\S]*?<\/w:p>/g, text: /(<w:(?:t|instrText|delText)(?:\s[^>]*)?>)([^<]*)(<\/w:(?:t|instrText|delText)>)/g },
  { container: /<a:p[ >][\s\S]*?<\/a:p>/g, text: /(<a:t(?:\s[^>]*)?>)([^<]*)(<\/a:t>)/g },
  { container: /<(?:si|is)>[\s\S]*?<\/(?:si|is)>/g, text: /(<t(?:\s[^>]*)?>)([^<]*)(<\/t>)/g },
  // Chart labels (string caches only: number caches must stay numbers) and formula results stored as text.
  { container: /<c:strCache>[\s\S]*?<\/c:strCache>/g, text: /(<c:v>)([^<]*)(<\/c:v>)/g },
  { container: /<c\b[^>]*\bt="str"[^>]*>[\s\S]*?<\/c>/g, text: /(<v>)([^<]*)(<\/v>)/g },
];

export interface CleanValue {
  value: string;
  placeholder: string;
}

/**
 * Everything to replace: each detected value, and each line of a value that spans lines (an address over two
 * paragraphs is one detection, but two pieces of text in the file). Longest first; nothing shorter than 2 characters.
 */
export function cleanValues(entities: { text: string; placeholder: string }[]): CleanValue[] {
  const map = new Map<string, CleanValue>();
  const add = (value: string, placeholder: string) => {
    const v = value.trim();
    if (v.length >= 2 && !map.has(v.toLowerCase())) map.set(v.toLowerCase(), { value: v, placeholder });
  };
  for (const e of entities) {
    add(e.text, e.placeholder);
    for (const line of e.text.split(/\s*\n\s*/)) if (line.length >= 3) add(line, e.placeholder);
  }
  return [...map.values()].sort((a, b) => b.value.length - a.value.length);
}

const WORD = /[\p{L}\p{N}]+/gu;
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const digitsOnly = (s: string) => s.replace(/\D/g, '');

/**
 * Finds detected values in text in one pass: each value is indexed by its first word, the text is split into words,
 * and only values starting with a word of the text are compared. Linear in the text, whatever the number of values
 * (a regex with thousands of alternatives took over a minute on a large sheet). Matches are case-insensitive, never
 * inside a longer word or number ("Anna" not in "Annabelle"), longest first, without overlaps.
 */
export class ValueIndex {
  private byWord = new Map<string, { lead: number; lower: string; value: CleanValue }[]>();
  private exact = new Map<string, string>();
  private digits = new Map<string, string>();
  readonly size: number;

  constructor(values: CleanValue[], opts: { skipShortNumbers?: boolean } = {}) {
    let n = 0;
    for (const v of values) {
      if (opts.skipShortNumbers && isShortNumber(v.value)) continue;
      const lead = v.value.match(/^[^\p{L}\p{N}]*/u)![0].length;
      const first = v.value.slice(lead).match(/^[\p{L}\p{N}]+/u)?.[0].toLowerCase();
      if (!first) continue;
      const list = this.byWord.get(first) ?? [];
      list.push({ lead, lower: v.value.toLowerCase(), value: v });
      this.byWord.set(first, list);
      this.exact.set(v.value.toLowerCase(), v.placeholder);
      // Numbers stored as numbers in a sheet ("791234567" for "079 123 45 67").
      if (!/\p{L}/u.test(v.value) && digitsOnly(v.value).length >= 5) this.digits.set(digitsOnly(v.value).replace(/^0+/, ''), v.placeholder);
      n++;
    }
    for (const list of this.byWord.values()) list.sort((x, y) => y.lower.length - x.lower.length);
    this.size = n;
  }

  find(text: string): { start: number; end: number; placeholder: string }[] {
    const out: { start: number; end: number; placeholder: string }[] = [];
    if (!this.size) return out;
    let lower: string | null = null;
    let after = 0;
    for (const w of text.matchAll(WORD)) {
      const list = this.byWord.get(w[0].toLowerCase());
      if (!list) continue;
      lower ??= text.toLowerCase();
      for (const c of list) {
        const start = w.index! - c.lead;
        const end = start + c.lower.length;
        if (start < after || start < 0 || isWordChar(text[start - 1]) || isWordChar(text[end])) continue;
        if (lower.length !== text.length ? text.slice(start, end).toLowerCase() !== c.lower : lower.slice(start, end) !== c.lower) continue;
        out.push({ start, end, placeholder: c.value.placeholder });
        after = end;
        break;
      }
    }
    return out;
  }

  replace(text: string): [string, number] {
    const hits = this.find(text);
    if (!hits.length) return [text, 0];
    let out = '';
    let pos = 0;
    for (const h of hits) {
      out += text.slice(pos, h.start) + h.placeholder;
      pos = h.end;
    }
    return [out + text.slice(pos), hits.length];
  }

  test(text: string) {
    return this.find(text).length > 0;
  }

  /** A whole cell value equal to a detected value (as text, or as the same number). */
  cell(value: string): string | undefined {
    return this.exact.get(value.trim().toLowerCase()) ?? (/^\d+(?:\.0+)?$/.test(value.trim()) ? this.digits.get(value.trim().replace(/\.0+$/, '').replace(/^0+/, '')) : undefined);
  }
}

/** Replace values in one container whose text is split over several elements. Returns the new XML and the count. */
function cleanContainer(xml: string, text: RegExp, index: ValueIndex): [string, number] {
  const nodes = [...xml.matchAll(text)].map((x) => ({ index: x.index!, open: x[1], value: decode(x[2]), close: x[3], length: x[0].length }));
  if (!nodes.length) return [xml, 0];
  const starts: number[] = [];
  let pos = 0;
  for (const n of nodes) {
    starts.push(pos);
    pos += n.value.length;
  }
  const hits = index.find(nodes.map((n) => n.value).join(''));
  if (!hits.length) return [xml, 0];
  const nodeAt = (offset: number) => {
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const values = nodes.map((n) => n.value);
  // From the end, so earlier offsets stay valid. The placeholder goes where the value starts; the rest of the value
  // is removed from the following elements, whose formatting is otherwise kept.
  for (const h of hits.reverse()) {
    const a = nodeAt(h.start);
    const b = nodeAt(h.end - 1);
    if (a === b) {
      values[a] = values[a].slice(0, h.start - starts[a]) + h.placeholder + values[a].slice(h.end - starts[a]);
      continue;
    }
    values[a] = values[a].slice(0, h.start - starts[a]) + h.placeholder;
    for (let i = a + 1; i < b; i++) values[i] = '';
    values[b] = values[b].slice(h.end - starts[b]);
  }
  let out = '';
  let last = 0;
  nodes.forEach((n, i) => {
    if (values[i] === n.value) return;
    let open = n.open;
    if (/^<w:t\b/.test(open) && /^\s|\s$/.test(values[i]) && !/xml:space=/.test(open)) open = open.replace(/^<w:t/, '<w:t xml:space="preserve"');
    out += xml.slice(last, n.index) + open + encode(values[i]) + n.close;
    last = n.index + n.length;
  });
  return [out + xml.slice(last), hits.length];
}

/** Indexes for one file: all values for text; without short numbers for attributes (sizes, ids). */
export interface Indexes {
  text: ValueIndex;
  attr: ValueIndex;
  /** URL-encoded forms ("anna%40firm.ch") for link targets. */
  url: { form: string; placeholder: string }[];
  dateStyles?: boolean[];
}

export function indexes(values: CleanValue[]): Indexes {
  return {
    text: new ValueIndex(values),
    attr: new ValueIndex(values, { skipShortNumbers: true }),
    url: values
      .filter((v) => !isShortNumber(v.value) && encodeURIComponent(v.value) !== v.value)
      .map((v) => ({ form: encodeURIComponent(v.value).toLowerCase(), placeholder: encodeURIComponent(v.placeholder) })),
  };
}

const SHEET = /^xl\/worksheets\/[^/]+\.xml$/i;
/** A number as Excel and charts store it ("8001.5", "-1.2E-3"): never rewritten as text. */
const NUMBER = /^\s*-?\d+(?:\.\d+)?(?:E[+-]?\d+)?\s*$/i;
const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

/**
 * Number and date cells equal to a detected value become text cells holding the placeholder (a placeholder can't be
 * a number). Dates are compared as the extractor shows them ("1984-03-12").
 */
function cleanCells(xml: string, ix: Indexes): [string, number] {
  let n = 0;
  const out = xml.replace(CELL, (all, attrs: string, inner?: string) => {
    if (!inner || /\bt="(?!n")/.test(attrs)) return all;
    const v = inner.match(/<v>([^<]*)<\/v>/)?.[1];
    if (v == null) return all;
    const style = +(attrs.match(/\bs="(\d+)"/)?.[1] ?? -1);
    const asDate = ix.dateStyles?.[style] && /^\d+(?:\.\d+)?$/.test(v) ? excelSerialToIso(+v) : undefined;
    const ph = ix.text.cell(v) ?? (asDate ? ix.text.cell(asDate) : undefined);
    if (!ph) return all;
    n++;
    return `<c${attrs.replace(/\s+t="n"/, '')} t="inlineStr"><is><t>${encode(ph)}</t></is></c>`;
  });
  return [out, n];
}

/** Values in one XML part: text containers first, then anything left (attributes, link targets, field codes). */
export function cleanXml(xml: string, values: CleanValue[] | Indexes, path = ''): { xml: string; replaced: number } {
  const ix = Array.isArray(values) ? indexes(values) : values;
  if (!ix.text.size) return { xml, replaced: 0 };
  let replaced = 0;
  let out = xml;
  for (const { container, text } of CONTAINERS) {
    out = out.replace(container, (c) => {
      const [x, n] = cleanContainer(c, text, ix.text);
      replaced += n;
      return x;
    });
  }
  if (SHEET.test(path)) {
    const [x, n] = cleanCells(out, ix);
    out = x;
    replaced += n;
  }
  // Whatever remains: text outside the containers and attribute values (alt text, link targets, sheet names, formula
  // strings), also URL-encoded. Never tag or attribute names; and short numbers never in attributes, where they are
  // usually sizes and ids (a postal code "8001" must not rewrite a table width).
  // Values (<v>, <c:v>) are numbers or were handled above; in formulas only quoted strings are text.
  out = out.replace(/(<[^>]*>)([^<]+)(?=<)/g, (all, tag: string, t: string) => {
    if (/^<(?:v|c:v)>/.test(tag) && NUMBER.test(t)) return all;
    const formula = /^<f\b/.test(tag);
    const text = decode(t);
    let n = 0;
    const next = formula
      ? text.replace(/"((?:[^"]|"")*)"/g, (q, inner: string) => {
          const [r, k] = ix.text.replace(inner);
          n += k;
          return k ? `"${r}"` : q;
        })
      : ((r) => ((n = r[1]), r[0]))(ix.text.replace(text));
    if (!n) return all;
    replaced += n;
    return tag + encode(next);
  });
  out = out.replace(/="([^"]*)"/g, (all, a: string) => {
    let [next, n] = ix.attr.replace(decode(a));
    if (next.includes('%')) {
      for (const u of ix.url) {
        let i = next.toLowerCase().indexOf(u.form);
        while (i >= 0) {
          next = next.slice(0, i) + u.placeholder + next.slice(i + u.form.length);
          n++;
          i = next.toLowerCase().indexOf(u.form, i + u.placeholder.length);
        }
      }
    }
    if (!n) return all;
    replaced += n;
    return `="${encodeAttr(next)}"`;
  });
  return { xml: out, replaced };
}

/** Who wrote and edited the file: replaced by neutral values (the body's names are handled by cleanXml). */
export function stripAuthors(path: string, xml: string): string {
  if (path === 'docProps/core.xml')
    return xml.replace(/(<(dc:creator|cp:lastModifiedBy)(?:\s[^>]*)?>)[^<]*(<\/\2>)/g, '$1$3');
  if (path === 'docProps/app.xml') return xml.replace(/(<(Company|Manager)>)[^<]*(<\/\2>)/g, '$1$3');
  let out = xml
    .replace(/\b(w:author|w15:author|p188:author)="[^"]*"/g, '$1="Author"')
    .replace(/\b(w:initials)="[^"]*"/g, '$1="A"')
    .replace(/\b(w15:userId|userId)="[^"]*"/g, '$1=""')
    .replace(/\b(w15:providerId|providerId)="[^"]*"/g, '$1="None"');
  if (/^xl\/comments\d*\.xml$/.test(path)) out = out.replace(/<author>[^<]*<\/author>/g, '<author>Author</author>');
  if (/^xl\/persons\//.test(path)) out = out.replace(/\bdisplayName="[^"]*"/g, 'displayName="Author"');
  if (/^ppt\/(?:commentAuthors|authors)\.xml$/.test(path)) out = out.replace(/\bname="[^"]*"/g, 'name="Author"').replace(/\binitials="[^"]*"/g, 'initials="A"');
  return out;
}

/** Remove a part and every reference to it (content type override, relationships pointing at it). */
async function removePart(zip: JSZip, path: string) {
  zip.remove(path);
  const ct = zip.file('[Content_Types].xml');
  if (ct) zip.file('[Content_Types].xml', (await ct.async('string')).replace(new RegExp(`<Override[^>]*PartName="/${escapeRe(path)}"[^>]*/>`, 'g'), ''));
  const name = path.split('/').pop()!;
  for (const rels of Object.keys(zip.files).filter((p) => p.endsWith('.rels'))) {
    const xml = await zip.file(rels)!.async('string');
    const next = xml.replace(new RegExp(`<Relationship[^>]*Target="[^"]*${escapeRe(name)}"[^>]*/>`, 'g'), '');
    if (next !== xml) zip.file(rels, next);
  }
}

const textOf = (xml: string, re: RegExp) => [...xml.matchAll(re)].map((m) => decode(m[1])).filter((s) => s.trim());

/**
 * Text in the file that the extractor (docvault/extract.ts) doesn't read. Added to the detection input of a
 * same-format upload, so a name that appears only in a chart, a comment or alt text is found and replaced too.
 */
export async function otherText(bytes: Uint8Array, depth = 0): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const out: string[] = [];
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    if (EMBEDDED_OFFICE.test(path) && depth < 2) {
      const inner = await file.async('uint8array');
      const z = await JSZip.loadAsync(inner).catch(() => null);
      if (z) out.push(await allText(z), await otherText(inner, depth + 1));
      continue;
    }
    if (!isXml(path)) continue;
    const xml = await file.async('string');
    // Charts, SmartArt, PowerPoint and Excel comments.
    if (/\/(?:charts|diagrams)\//.test(path) || /^ppt\/comments\//.test(path) || /^xl\/(?:comments\d*|threadedComments\/)/.test(path))
      out.push(...textOf(xml, /<(?:a:t|c:v|t|p:text|tc:text|text)(?:\s[^>]*)?>([^<]*)</g));
    // Alt text and titles of pictures and shapes; field codes; document properties.
    out.push(...textOf(xml, /\b(?:descr|title)="([^"]+)"/g));
    out.push(...textOf(xml, /<w:instrText(?:\s[^>]*)?>([^<]*)</g));
    if (path === 'docProps/core.xml') out.push(...textOf(xml, /<(?:dc:title|dc:subject|dc:description|cp:keywords|cp:category)>([^<]*)</g));
    // Links to outside the file ("https://linkedin.com/in/anna-meier", "mailto:…").
    if (path.endsWith('.rels')) out.push(...textOf(xml, /Target="([^"]+)"[^>]*TargetMode="External"/g).map((t) => decodeURIComponent(t.replace(/%(?![0-9a-f]{2})/gi, '%25'))));
    // Sheet and defined names.
    if (path === 'xl/workbook.xml') out.push(...textOf(xml, /<sheet\b[^>]*\bname="([^"]*)"/g), ...textOf(xml, /<definedName\b[^>]*>([^<]*)</g));
  }
  return [...new Set(out)].join('\n');
}

/** All text elements of a file (used for embedded workbooks, which the extractor never sees). */
async function allText(zip: JSZip): Promise<string> {
  const out: string[] = [];
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir || !isXml(path)) continue;
    out.push(...textOf(await file.async('string'), /<(?:w:t|a:t|t|c:v|v)(?:\s[^>]*)?>([^<]*)</g));
  }
  return [...new Set(out)].join('\n');
}

export interface CleanResult {
  bytes: Uint8Array;
  replaced: number;
  /** For the user: what was kept as it is (pictures can show personal data). */
  warnings: string[];
}

export class StillContainsData extends Error {}

/** The cleaned copy of an Office file. Throws StillContainsData when a value could not be removed everywhere. */
export async function cleanOfficeFile(bytes: Uint8Array, values: CleanValue[], depth = 0): Promise<CleanResult> {
  const zip = await JSZip.loadAsync(bytes);
  const ix = indexes(values);
  const styles = zip.file('xl/styles.xml');
  if (styles) ix.dateStyles = xlsxDateStyles(await styles.async('string'));
  let replaced = 0;
  const warnings: string[] = [];
  let pictures = 0;
  let objects = 0;
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    if (EMBEDDED_OFFICE.test(path)) {
      if (depth >= 2) throw new StillContainsData('a file embedded too deeply');
      const r = await cleanOfficeFile(await file.async('uint8array'), values, depth + 1);
      zip.file(path, r.bytes);
      replaced += r.replaced;
      continue;
    }
    if (PICTURE.test(path)) pictures++;
    else if (/\/embeddings\//.test(path)) objects++;
    if (!isXml(path)) continue;
    const xml = await file.async('string');
    const r = cleanXml(stripAuthors(path, xml), ix, path);
    const next = repairXlsxPart(path, r.xml);
    if (next !== xml) zip.file(path, next);
    replaced += r.replaced;
  }
  // The preview picture shows the first page as it was; custom properties can hold labels and names.
  for (const p of ['docProps/thumbnail.jpeg', 'docProps/thumbnail.png', 'docProps/thumbnail.emf', 'docProps/thumbnail.wmf', 'docProps/custom.xml']) if (zip.file(p)) await removePart(zip, p);
  await verifyClean(zip, ix);
  if (pictures) warnings.push(`${pictures} picture${pictures === 1 ? ' is' : 's are'} sent as ${pictures === 1 ? 'it is' : 'they are'}: check that ${pictures === 1 ? 'it shows' : 'they show'} no personal data.`);
  if (objects) warnings.push(`${objects} embedded object${objects === 1 ? '' : 's'} sent as ${objects === 1 ? 'it is' : 'they are'}.`);
  return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), replaced, warnings };
}

/**
 * Last check: no detected value may be left in any part, as text (also split over elements: tags removed) or in an
 * attribute. Checked with and without separators between elements, so neither "An|na" nor "Anna|Meier" slips by.
 */
export async function verifyClean(zip: JSZip, values: CleanValue[] | Indexes) {
  const ix = Array.isArray(values) ? indexes(values) : values;
  if (!ix.text.size) return;
  const leak = (path: string) => {
    throw new StillContainsData(`personal data is still in ${path}`);
  };
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir || !isXml(path)) continue;
    const xml = await file.async('string');
    // Inside one paragraph or cell, elements are joined without a separator ("An" | "na"); across them, with one.
    for (const { container, text } of CONTAINERS)
      for (const c of xml.matchAll(container)) if (ix.text.test([...c[0].matchAll(text)].map((x) => decode(x[2])).join(''))) leak(path);
    // Text between elements (numbers in <v> are checked as whole cells below).
    const text = xml.replace(/<(v|c:v)>([^<]*)<\/\1>/g, (all, _t, v: string) => (NUMBER.test(v) ? ' ' : all)).replace(/<[^>]+>/g, ' ');
    if (ix.text.test(decode(text))) leak(path);
    for (const a of xml.matchAll(/="([^"]*)"/g)) if (ix.attr.test(decode(a[1]))) leak(path);
    if (SHEET.test(path) && cleanCells(xml, ix)[1]) leak(path);
  }
}
