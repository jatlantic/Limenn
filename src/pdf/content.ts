// Reads a PDF page's drawing instructions (a content stream) far enough to find and change its text: operators with
// their operands and where they stand in the bytes. Everything that isn't changed is later copied byte for byte.

export type Tok =
  | { t: 'num'; v: number }
  | { t: 'name'; v: string }
  | { t: 'str'; v: Uint8Array; start: number; end: number }
  | { t: 'arr'; v: Tok[] }
  | { t: 'dict'; v: Tok[] }
  | { t: 'word'; v: string };

export interface Op {
  name: string;
  args: Tok[];
  start: number;
  end: number;
}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));
const hexVal = (c: number) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);
const ESC: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 };

/** One pass over the bytes. Throws on broken input; the caller then leaves the page alone. */
export function parseContent(b: Uint8Array): Op[] {
  let i = 0;
  const n = b.length;
  const ops: Op[] = [];

  const skip = () => {
    while (i < n) {
      if (WS.has(b[i])) i++;
      else if (b[i] === 37) while (i < n && b[i] !== 10 && b[i] !== 13) i++;
      else break;
    }
  };
  const regular = () => {
    const s = i;
    while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
    let out = '';
    for (let k = s; k < i; k++) out += String.fromCharCode(b[k]);
    return out;
  };
  const literal = (): Tok => {
    const start = i++;
    const out: number[] = [];
    for (let depth = 1; ; i++) {
      if (i >= n) throw new Error('open string');
      let c = b[i];
      if (c === 92) {
        c = b[++i];
        if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let k = 0; k < 2 && b[i + 1] >= 48 && b[i + 1] <= 55; k++) v = v * 8 + b[++i] - 48;
          out.push(v & 255);
        } else if (c === 13) {
          if (b[i + 1] === 10) i++;
        } else if (c !== 10) out.push(ESC[c] ?? c);
        continue;
      }
      if (c === 40) depth++;
      else if (c === 41 && --depth === 0) break;
      out.push(c);
    }
    return { t: 'str', v: Uint8Array.from(out), start, end: ++i };
  };
  const hex = (): Tok => {
    const start = i++;
    const d: number[] = [];
    for (; b[i] !== 62; i++) {
      if (i >= n) throw new Error('open hex string');
      const v = hexVal(b[i]);
      if (v >= 0) d.push(v);
    }
    if (d.length % 2) d.push(0);
    const out = new Uint8Array(d.length / 2);
    for (let k = 0; k < out.length; k++) out[k] = d[2 * k] * 16 + d[2 * k + 1];
    return { t: 'str', v: out, start, end: ++i };
  };
  const many = (end: () => boolean): Tok[] => {
    const out: Tok[] = [];
    for (;;) {
      skip();
      if (i >= n) throw new Error('open array');
      if (end()) return out;
      out.push(token());
    }
  };
  const token = (): Tok => {
    const c = b[i];
    if (c === 40) return literal();
    if (c === 60 && b[i + 1] === 60) {
      i += 2;
      return { t: 'dict', v: many(() => b[i] === 62 && b[i + 1] === 62 && ((i += 2), true)) };
    }
    if (c === 60) return hex();
    if (c === 91) {
      i++;
      return { t: 'arr', v: many(() => b[i] === 93 && (i++, true)) };
    }
    if (c === 47) {
      i++;
      return { t: 'name', v: regular().replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16))) };
    }
    const w = regular();
    if (!w) throw new Error(`unexpected byte ${c}`);
    return /^[-+.\d]/.test(w) ? { t: 'num', v: Number.parseFloat(w) || 0 } : { t: 'word', v: w };
  };

  let args: Tok[] = [];
  let start = 0;
  for (;;) {
    skip();
    if (i >= n) break;
    if (!args.length) start = i;
    const t = token();
    if (t.t !== 'word' || t.v === 'true' || t.v === 'false' || t.v === 'null') {
      args.push(t);
      continue;
    }
    if (t.v === 'ID') {
      // An inline image: its raw bytes end at "EI" standing alone.
      i++;
      while (i < n && !(b[i] === 69 && b[i + 1] === 73 && WS.has(b[i - 1]) && (i + 2 >= n || WS.has(b[i + 2])))) i++;
      i += 2;
    }
    ops.push({ name: t.v, args, start, end: i });
    args = [];
  }
  return ops;
}
