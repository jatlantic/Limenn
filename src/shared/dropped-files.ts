// Files from a drop, folders included: a dropped folder contributes its supported files (subfolders too). Files
// dropped directly are all returned, so the caller can say which ones it can't use. Walks at most `maxEntries`
// entries so a huge folder can't stall the page; hidden files and folders are skipped.

/** The parts of the File and Directory Entries API this uses (WebKit's webkitGetAsEntry). */
export interface DropEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  file?(ok: (f: File) => void, fail: (e: unknown) => void): void;
  createReader?(): { readEntries(ok: (e: DropEntry[]) => void, fail: (e: unknown) => void): void };
}

export interface Collected {
  files: File[];
  /** True when the walk stopped at the limit (some files were not looked at). */
  truncated: boolean;
}

export async function collectEntries(roots: DropEntry[], keep: (name: string) => boolean, maxEntries = 500): Promise<Collected> {
  const files: File[] = [];
  let seen = 0;
  const queue = roots.map((e) => ({ e, nested: false }));
  while (queue.length) {
    const { e, nested } = queue.shift()!;
    if (++seen > maxEntries) return { files, truncated: true };
    if (e.name.startsWith('.')) continue;
    if (e.isFile && e.file && (!nested || keep(e.name))) {
      files.push(await new Promise<File>((ok, fail) => e.file!(ok, fail)));
    } else if (e.isDirectory && e.createReader) {
      const reader = e.createReader();
      // readEntries returns one batch per call; an empty batch means the folder is done.
      for (;;) {
        const batch = await new Promise<DropEntry[]>((ok, fail) => reader.readEntries(ok, fail));
        if (!batch.length) break;
        queue.push(...batch.map((c) => ({ e: c, nested: true })));
      }
    }
  }
  return { files, truncated: false };
}

/** Everything a drop carries, folders walked; plain files when the entry API is missing. */
export function droppedFiles(dt: DataTransfer, keep: (name: string) => boolean): Promise<Collected> {
  const entries = [...dt.items]
    .map((i) => (i.kind === 'file' ? (i.webkitGetAsEntry?.() as unknown as DropEntry | null) : null))
    .filter((e): e is DropEntry => !!e);
  if (!entries.length) return Promise.resolve({ files: [...dt.files], truncated: false });
  return collectEntries(entries, keep);
}
