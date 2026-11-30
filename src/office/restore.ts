// Puts the real values back into Office files the AI created (Word, Excel, PowerPoint, OpenDocument): the documents
// come back with placeholders like [PERSON-1] inside, because the AI only ever saw those. Only text is changed;
// layout, styles, tables, formulas and images stay exactly as the AI made them. Runs on this device.
import JSZip from 'jszip';
import { PLACEHOLDER_RE, placeholderId, type VaultEntry } from '../pii/vault';

export const OFFICE_EXT = ['.docx', '.docm', '.dotx', '.xlsx', '.xlsm', '.xltx', '.pptx', '.pptm', '.odt', '.ods', '.odp'];
export const isOfficeFile = (name: string) => OFFICE_EXT.includes(name.toLowerCase().replace(/^.*(\.[^.]+)$/, '$1'));

export type Lookup = (id: string) => VaultEntry | undefined;

export interface RestoreResult {
  name: string;
  bytes: Uint8Array;
  /** Placeholders replaced by their real value. */
  restored: number;
  /** Placeholders found that this conversation's mapping does not know (left as they are). */
  unknown: string[];
  /** PDF only: a text-only copy, because the original could not be painted over. */
  simple?: boolean;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
const encode = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/**
 * Text containers and the text elements inside them, per format. A placeholder can be split over several text
 * elements of one container (Word splits runs on formatting or spell-check marks: "[PERSON-" | "1]").
 */
const CONTAINERS: { container: RegExp; text: RegExp }[] = [
  // Word paragraphs with <w:t> runs (also in headers, footers, footnotes, comments, text boxes)
  { container: /<w:p[ >][\s\S]*?<\/w:p>/g, text: /(<w:t(?:\s[^>]*)?>)([^<]*)(<\/w:t>)/g },
  // DrawingML paragraphs (PowerPoint, charts, shapes) with <a:t>
  { container: /<a:p[ >][\s\S]*?<\/a:p>/g, text: /(<a:t(?:\s[^>]*)?>)([^<]*)(<\/a:t>)/g },
  // Excel shared strings / inline strings (rich text runs <r><t>)
  { container: /<(?:si|is)>[\s\S]*?<\/(?:si|is)>/g, text: /(<t(?:\s[^>]*)?>)([^<]*)(<\/t>)/g },
];

function counter(lookup: Lookup) {
  const state = { restored: 0, unknown: new Set<string>() };
  const replace = (s: string, escape: (v: string) => string) =>
    s.replace(PLACEHOLDER_RE, (m, raw: string) => {
      const entry = lookup(placeholderId(raw));
      if (!entry) {
        state.unknown.add(`[${placeholderId(raw)}]`);
        return m;
      }
      state.restored++;
      return escape(entry.value);
    });
  return { state, replace };
}

/** Rejoin placeholders split over several text elements of one container, then restore them. */
function restoreContainer(xml: string, text: RegExp, replace: (s: string, esc: (v: string) => string) => string): string {
  const nodes = [...xml.matchAll(text)].map((m) => ({ index: m.index!, open: m[1], value: decode(m[2]), close: m[3], length: m[0].length }));
  if (!nodes.length) return xml;
  const full = nodes.map((n) => n.value).join('');
  if (!new RegExp(PLACEHOLDER_RE.source).test(full)) return xml;
  // Move every placeholder that crosses node borders into the node where it starts.
  const starts: number[] = [];
  let pos = 0;
  for (const n of nodes) {
    starts.push(pos);
    pos += n.value.length;
  }
  const nodeAt = (offset: number) => {
    let i = 0;
    while (i + 1 < nodes.length && starts[i + 1] <= offset) i++;
    return i;
  };
  const values = nodes.map((n) => n.value);
  for (const m of [...full.matchAll(new RegExp(PLACEHOLDER_RE.source, 'g'))].reverse()) {
    const a = nodeAt(m.index!);
    const b = nodeAt(m.index! + m[0].length - 1);
    if (a === b) continue;
    const head = values[a].slice(0, m.index! - starts[a]);
    const tailOffset = m.index! + m[0].length - starts[b];
    values[a] = head + m[0];
    for (let i = a + 1; i < b; i++) values[i] = '';
    values[b] = values[b].slice(tailOffset);
  }
  let out = '';
  let last = 0;
  nodes.forEach((n, i) => {
    const restored = replace(values[i], (v) => v);
    if (restored === n.value) return;
    // Leading/trailing spaces in a Word run are dropped unless the run says to preserve them.
    let open = n.open;
    if (/^<w:t\b/.test(open) && /^\s|\s$/.test(restored) && !/xml:space=/.test(open)) open = open.replace(/^<w:t/, '<w:t xml:space="preserve"');
    out += xml.slice(last, n.index) + open + encode(restored).replace(/&apos;/g, "'").replace(/&quot;/g, '"') + n.close;
    last = n.index + n.length;
  });
  return out + xml.slice(last);
}

/** Restore one XML part: text split over runs first, then whatever is left (attributes such as sheet names, titles). */
export function restoreXml(xml: string, lookup: Lookup): { xml: string; restored: number; unknown: string[] } {
  const { state, replace } = counter(lookup);
  let out = xml;
  for (const { container, text } of CONTAINERS) out = out.replace(container, (c) => restoreContainer(c, text, replace));
  out = replace(out, encode);
  return { xml: out, restored: state.restored, unknown: [...state.unknown] };
}

/** "report.docx" → "report (limenn).docx": the refilled copy never has the same name as the AI's original. */
export const limennName = (name: string) => (/ \(limenn\)(\.[^.]+)?$/.test(name) ? name : name.replace(/(\.[^.]+)?$/, (ext) => ` (limenn)${ext}`));

/** File name with placeholders restored; characters a file name can't contain are replaced. */
export function restoreFileName(name: string, lookup: Lookup): string {
  return name.replace(PLACEHOLDER_RE, (m, raw: string) => lookup(placeholderId(raw))?.value.replace(/[\\/:*?"<>|]/g, '-') ?? m);
}

/** Every XML part of an Office/OpenDocument file gets its placeholders replaced by the real values. */
export async function restoreOfficeFile(name: string, bytes: Uint8Array, lookup: Lookup): Promise<RestoreResult> {
  if (!isOfficeFile(name)) throw new Error(`${name}: only Word, Excel, PowerPoint and OpenDocument files can be restored.`);
  const zip = await JSZip.loadAsync(bytes);
  let restored = 0;
  const unknown = new Set<string>();
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir || !/\.(?:xml|rels)$/i.test(path)) continue;
    const xml = await file.async('string');
    const fixed = repairXlsxPart(path, xml);
    if (!fixed.includes('[')) {
      if (fixed !== xml) zip.file(path, fixed);
      continue;
    }
    const r = restoreXml(fixed, lookup);
    if (r.restored || fixed !== xml) zip.file(path, repairXlsxPart(path, r.xml));
    restored += r.restored;
    r.unknown.forEach((u) => unknown.add(u));
  }
  // OpenDocument needs its "mimetype" entry first and uncompressed; JSZip keeps the entry order.
  const mimetype = zip.file('mimetype');
  if (mimetype) zip.file('mimetype', await mimetype.async('string'), { compression: 'STORE' });
  const out = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return { name: limennName(restoreFileName(name, lookup)), bytes: out, restored, unknown: [...unknown] };
}

/**
 * Small Excel fixes so the copy opens without a "We found a problem with some content" prompt:
 *  - a sheet view whose <selection> names a pane that the view does not have (seen in AI-made workbooks);
 *  - sheet names longer than Excel's 31 characters or with characters it forbids, after real values were filled in.
 */
export function repairXlsxPart(path: string, xml: string): string {
  if (/^xl\/worksheets\/[^/]+\.xml$/i.test(path))
    return xml.replace(/<sheetView\b[^>]*?(?:\/>|>[\s\S]*?<\/sheetView>)/g, (view) => (/<pane\b/.test(view) ? view : view.replace(/(<selection\b[^>]*?)\s+pane="[^"]*"/g, '$1')));
  if (/^xl\/workbook\.xml$/i.test(path))
    return xml.replace(/(<sheet\b[^>]*?\sname=")([^"]*)(")/g, (_, a, name: string, b) => a + name.replace(/[\\/?*:[\]]/g, '-').slice(0, 31) + b);
  return xml;
}

/** Does an Office file contain placeholders this conversation knows? (Decides "restore" vs "attach" on drop.) */
export async function hasKnownPlaceholders(name: string, bytes: Uint8Array, lookup: Lookup): Promise<boolean> {
  if (!isOfficeFile(name)) return false;
  const known = (s: string) => [...s.matchAll(PLACEHOLDER_RE)].some((m) => lookup(placeholderId(m[1])));
  if (known(name)) return true;
  const zip = await JSZip.loadAsync(bytes).catch(() => null);
  if (!zip) return false;
  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir || !/\.xml$/i.test(path)) continue;
    // Split runs hide some placeholders from this quick check; one intact placeholder is enough.
    if (known(await file.async('string'))) return true;
  }
  return false;
}
