// Minimal ZIP reader for Office/OpenDocument files: reads the central directory once (O(entries)) and inflates only
// the parts that are asked for, with the platform's native inflater (DecompressionStream) instead of JavaScript.
// Falls back to JSZip for ZIP64 archives or where DecompressionStream is missing.
import JSZip from 'jszip';

export interface Archive {
  names: string[];
  has(name: string): boolean;
  /** UTF-8 text of one part, or undefined if the archive has no such part. */
  text(name: string): Promise<string | undefined>;
}

interface Entry {
  method: number;
  size: number;
  offset: number;
}

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;

function centralDirectory(b: Uint8Array): Map<string, Entry> | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22, stop = Math.max(0, b.length - 65557); i >= stop; i--) {
    if (v.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) return null; // ZIP64
  const names = new TextDecoder();
  const out = new Map<string, Entry>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || v.getUint32(p, true) !== CEN) return null;
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const offset = v.getUint32(p + 42, true);
    if (size === 0xffffffff || offset === 0xffffffff || flags & 1) return null; // ZIP64 or encrypted
    out.set(names.decode(b.subarray(p + 46, p + 46 + nameLen)), { method, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const nativeInflate = typeof DecompressionStream !== 'undefined';

function nativeArchive(b: Uint8Array, dir: Map<string, Entry>): Archive {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const raw = (e: Entry) => {
    if (v.getUint32(e.offset, true) !== LOC) throw new Error('Damaged file (ZIP local header).');
    const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
    return b.subarray(start, start + e.size);
  };
  return {
    names: [...dir.keys()],
    has: (name) => dir.has(name),
    async text(name) {
      const e = dir.get(name);
      if (!e) return undefined;
      const data = raw(e);
      if (e.method === 0) return new TextDecoder().decode(data);
      if (e.method !== 8) throw new Error(`Unsupported ZIP compression (method ${e.method}).`);
      // Stream straight into the UTF-8 decoder: no intermediate copy of the inflated bytes.
      const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(stream).text();
    },
  };
}

async function jszipArchive(b: Uint8Array): Promise<Archive> {
  const zip = await JSZip.loadAsync(b);
  const names = Object.keys(zip.files);
  return { names, has: (name) => !!zip.files[name], text: async (name) => zip.file(name)?.async('string') };
}

export async function openZip(bytes: Uint8Array): Promise<Archive> {
  const dir = nativeInflate ? centralDirectory(bytes) : null;
  return dir ? nativeArchive(bytes, dir) : jszipArchive(bytes);
}
