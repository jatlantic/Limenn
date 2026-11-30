// Files the AI made in this chat ("Outputs"): found by their download buttons, fetched through the site's own download,
// and refilled with the real values ("rehydrate") in the engine. Used by the limenn bar and, via the background worker,
// by the workspace (which shows them under the answer they belong to).

export interface OutputFile {
  /** Stable within the page: label plus its occurrence number ("Test letter#0"). */
  key: string;
  label: string;
  /** "PDF", "DOCX" … when the site shows it, else ''. */
  format: string;
  /** When limenn first saw this file (ms), to tell versions with the same name apart. */
  seen: number;
}

/** Formats limenn can fill the real values into. Others (HTML, Markdown, code…) are not listed. */
const REHYDRATABLE = /^(?:PDF|DOCX?|DOCM|DOTX|XLSX?|XLSM|XLTX|PPTX?|PPTM|ODT|ODS|ODP)$/;
const FORMAT_RE = /(?:^|[\s·•|,(])\.?(PDF|DOCX?|DOCM|DOTX|XLSX?|XLSM|XLTX|PPTX?|PPTM|ODT|ODS|ODP|HTML?|MD|MARKDOWN|TXT|CSV|JSON|PNG|JPE?G|SVG|ZIP|PY|JS|TS)\b/i;

const labelOf = (el: Element) => (el.getAttribute('aria-label') ?? el.getAttribute('download') ?? el.textContent ?? '').replace(/^Download\s*/i, '').trim();

/** The format shown on the file's card ("Document · PDF"), or the label's own extension. */
function formatOf(el: Element, label: string): string {
  const ext = label.match(/\.([a-z0-9]{2,5})$/i)?.[1];
  if (ext) return ext.toUpperCase();
  let card: Element | null = el;
  // Walk up to the file's card ("Test letter · Document · DOCX"), but stop before reaching the whole message.
  for (let i = 0; i < 10 && card; i++, card = card.parentElement) {
    const text = (card as HTMLElement).innerText || card.textContent || '';
    if (text.length > 600) break;
    const m = text.replace(label, '').match(FORMAT_RE);
    if (m) return m[1].toUpperCase().replace('JPEG', 'JPG').replace('MARKDOWN', 'MD');
  }
  return '';
}

const SEEN_KEY = 'limenn.outputsSeen';
function seenAt(key: string): number {
  let map: Record<string, number> = {};
  try {
    map = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? '{}');
  } catch {}
  const k = `${location.pathname}|${key}`;
  if (!map[k]) {
    map[k] = Date.now();
    try {
      sessionStorage.setItem(SEEN_KEY, JSON.stringify(map));
    } catch {}
  }
  return map[k];
}

/** Download buttons of rehydratable files, in page order (optionally only inside `scope`, e.g. one answer). */
export function findOutputs(selector: string, scope?: Element | null): (OutputFile & { el: HTMLElement })[] {
  const all = [...document.querySelectorAll<HTMLElement>(selector)].filter((b) => !b.closest('#limenn-bar-host'));
  const count = new Map<string, number>();
  const out: (OutputFile & { el: HTMLElement })[] = [];
  for (const el of all) {
    const label = labelOf(el);
    // "Download all" (every file of the chat as one archive) is not a file of its own.
    if (!label || /^all\b/i.test(label)) continue;
    const n = count.get(label) ?? 0;
    count.set(label, n + 1);
    const format = formatOf(el, label);
    if (format && !REHYDRATABLE.test(format)) continue;
    if (scope && !scope.contains(el)) continue;
    const key = `${label}#${n}`;
    out.push({ key, label, format, seen: seenAt(key), el });
  }
  return out;
}

/** Set while we press the site's download button: its file is caught (not saved as is) and handed to `armed.take`. */
let armed: { take: (name: string, bytes: Uint8Array) => void; fail: (e: Error) => void; until: number; label: string } | null = null;
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  // The site saves a file by clicking a temporary <a download href="blob:…">: while armed, take its bytes instead.
  document.addEventListener(
    'click',
    (e) => {
      if (!armed || Date.now() > armed.until) return;
      const a = (e.target as Element)?.closest?.('a[download]') as HTMLAnchorElement | null;
      if (!a || a.dataset.limenn || !a.href) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const { take, fail, label } = armed;
      armed = null;
      fetch(a.href)
        .then((r) => r.arrayBuffer())
        .then((buf) => take(a.download || label, new Uint8Array(buf)), fail);
    },
    true,
  );
}

/** Get a file the AI made, through the site's own download button. */
export function fetchOutput(selector: string, key: string): Promise<{ name: string; bytes: Uint8Array }> {
  listen();
  const file = findOutputs(selector).find((f) => f.key === key);
  if (!file) return Promise.reject(new Error('This file is not on the page any more.'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (armed?.label === file.label) armed = null;
      reject(new Error('The site did not hand over the file.'));
    }, 20_000);
    armed = {
      label: file.label,
      until: Date.now() + 20_000,
      take: (name, bytes) => {
        clearTimeout(timer);
        resolve({ name, bytes });
      },
      fail: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    };
    file.el.click();
  });
}

export const b64 = (bytes: Uint8Array) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

type Restored = { ok?: boolean; error?: string; name: string; b64: string; restored: number; unknown?: string[] };

/** Why an engine restore gave nothing to save, or null when it did. */
export function restoreProblem(r: Restored | null | undefined): string | null {
  if (!r?.ok) return r?.error ?? 'could not be filled in';
  if (!r.restored) return r.unknown?.length ? 'its placeholders belong to another conversation' : 'no placeholders in it';
  return null;
}

/** Save restored bytes (base64) under `name` from this page. */
export function saveB64(name: string, data: string) {
  const out = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([out as BlobPart]));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.dataset.limenn = '1';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Fill the real values into a file (engine) and save the copy ("… (limenn).pdf") from this page. */
export async function rehydrateBytes(name: string, bytes: Uint8Array): Promise<{ ok: true; name: string; restored: number } | { ok: false; error: string }> {
  const r = await chrome.runtime.sendMessage({ type: 'limenn:restore-file', name, b64: b64(bytes) }).catch((e: Error) => ({ ok: false, error: e.message }));
  const problem = restoreProblem(r);
  if (problem) return { ok: false, error: problem };
  saveB64(r.name, r.b64);
  return { ok: true, name: r.name, restored: r.restored };
}

/** Get a listed file from the site and save its refilled copy. */
export async function rehydrateOutput(selector: string, key: string) {
  try {
    const { name, bytes } = await fetchOutput(selector, key);
    return await rehydrateBytes(name, bytes);
  } catch (e) {
    return { ok: false as const, error: (e as Error).message };
  }
}

/** Download-button selector for a site (adapter's, or a generic one). */
export const outputSelector = (s?: string) => s ?? 'button[aria-label^="Download "], a[download]';
