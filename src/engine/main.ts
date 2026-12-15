// Offscreen document: the single place where cleaning runs (BERT model, pdf.js). Everything runs locally.
// Offscreen documents can only use chrome.runtime, so settings + vault come in with each request
// and the updated vault goes back to the background worker, which persists it.
import * as pdfjs from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { customEntities } from '../pii/custom';
import { isSpreadsheet, keepTypesFor, redact } from '../pii/pipeline';
import { residualRisks } from '../pii/guard';
import type { Entity } from '../pii/types';
import { Vault, type VaultData } from '../pii/vault';
import { isPdfFile, restorePdf } from '../office/restore-pdf';
import { restoreOfficeFile } from '../office/restore';
import { cleanOfficeFile, cleanValues, extOf, isSameFormatFile, otherText, SAME_FORMAT_MAX_BYTES } from '../office/clean';
import { applyEvent, emptySteps, splitDocId, type EngineResult, type EngineRun, type ItemView, type JobFile, type JobState } from '../shared/jobs';
import { getClassifier, getGliner } from './model';
import { browserVaultFs, cachedVaultFs, folderAccess, loadFolderHandle } from '../docvault/browser-fs';
import * as browserOcr from '../ocr/browser';
import * as macOcr from '../ocr/mac';
import { macVaultFs } from '../docvault/mac-fs';
import { bytesToB64, macFolder } from '../host/mac';
import { IS_MAC_APP } from '../shared/platform';
import { keepTypes } from '../shared/policy';
import { applyDoc, loadDoc, loadGazetteer, loadIndex, saveDoc, scanVault, writePreparedCopy } from '../docvault/cache';
import { extractText } from '../docvault/extract';
import type { DocReview, IndexEntry, VaultFs } from '../docvault/types';
import type { Settings } from '../pii/types';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

/** Message of anything thrown (workers reject with strings or events, not only Errors). */
const errMsg = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : (e as { message?: string })?.message ?? JSON.stringify(e) ?? String(e));

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

const broadcast = (job: JobState) => chrome.runtime.sendMessage({ type: 'limenn:job', job }).catch(() => {});


async function readFile(f: JobFile, onProgress?: (frac: number, label: string) => void): Promise<{ text: string; meta: string }> {
  return extract(f.name, b64ToBytes(f.data), onProgress);
}

async function run(req: EngineRun): Promise<EngineResult> {
  const t0 = performance.now();
  const job = req.job;
  const vault = new Vault(req.vault);
  const allow = new Set(req.allow);

  // Items first (so the panel can show the full plan immediately)
  const items: ItemView[] = [];
  if (req.input.prompt.trim()) {
    items.push({ id: 'prompt', kind: 'prompt', name: 'Prompt', original: req.input.prompt, clean: '', entities: [], warnings: [], steps: emptySteps() });
    items[0].steps.extract = { status: 'skipped', info: 'plain text' };
  }
  req.input.files.forEach((f, i) =>
    items.push({ id: `file-${i}`, kind: 'file', name: f.name, original: '', clean: '', entities: [], warnings: [], steps: emptySteps() }),
  );
  (req.input.vaultDocs ?? []).forEach((d) =>
    items.push({ id: `vault-${d.id}`, kind: 'file', name: d.name, original: '', clean: '', entities: [], warnings: [], steps: emptySteps() }),
  );
  job.items = items;
  job.context = req.input.context; // already cleaned: goes in front of the cleaned prompt as it is
  broadcast(job);

  // Only load BERT if something actually needs detection (vault docs are already prepared).
  const needsModel = !job.unprotected && items.some((i) => !i.id.startsWith('vault-'));
  const ner = req.settings.enableNer && needsModel
    ? await getClassifier(req.settings.nerModel, modelStatus).catch(() => undefined)
    : undefined;

  // In the workspace a second of extra latency is fine for a prompt, and it catches lowercase names ("i am maria
  // keller"). Documents only get the fast detector: the second one runs on the CPU and took tens of seconds per PDF,
  // while document text is typed properly (capitals), which the fast detector and the rules handle.
  // Prompts (bar and workspace) always get it unless it is switched off: names are often typed half in lowercase
  // ("steve Eismann"), which the fast detector reads only partly.
  const thorough = req.settings.nextGen === 'all' || (req.job.source === 'workspace' && req.settings.nextGen !== 'off');
  const spanNerFor = async (item: { kind: string; original: string }) =>
    needsModel && req.settings.nextGen !== 'off' && (req.settings.nextGen === 'all' || item.kind === 'prompt' || (thorough && item.original.length <= THOROUGH_MAX_CHARS))
      ? await getGliner(modelStatus).catch(() => undefined)
      : undefined;

  // Personal gazetteer from the linked folders (if any): catches known clients in prompts.
  const known = (await Promise.all((await vaultFolders().catch(() => [])).map((f) => loadGazetteer(f.fs).catch(() => [])))).flat();

  for (const item of items) {
    if (item.id.startsWith('vault-')) {
      item.steps.extract = { status: 'running' };
      broadcast(job);
      try {
        const t = performance.now();
        const ref = splitDocId(item.id.slice(6));
        const doc = await loadDoc(await vaultFs(false, ref.project), ref.id);
        if (!doc) throw new Error(`${item.name} is no longer in the vault`);
        if (job.unprotected) {
          Object.assign(item, { original: doc.text, clean: doc.text, meta: doc.meta });
          item.steps = { ...emptySteps(), extract: { status: 'done', info: `vault · ${doc.meta} · sent unchanged` } };
          broadcast(job);
          continue;
        }
        const r = applyDoc(doc, vault, { allow, rules: req.rules, disabledTypes: req.settings.disabledTypes });
        const ms = Math.round(performance.now() - t);
        item.original = doc.text;
        item.meta = doc.meta;
        item.clean = r.clean;
        item.risks = residualRisks(r.clean, vault, req.settings.disabledTypes);
        item.entities = r.entities;
        item.stats = r.stats;
        item.warnings.push(...doc.warnings);
        const count = (s: string) => r.entities.filter((e) => e.source === s).length;
        item.steps = {
          extract: { status: 'done', ms, info: `vault · ${doc.meta}` },
          regex: { status: 'done', count: count('regex'), info: 'prepared' },
          ner: { status: 'done', count: count('ner'), info: 'prepared' },
          jev: { status: 'done', count: count('jev'), candidates: doc.candidates, info: 'prepared' },
        };
      } catch (e) {
        item.steps.extract = { status: 'error', info: (e as Error).message };
        item.warnings.push((e as Error).message);
      }
      broadcast(job);
      continue;
    }
    // Word, Excel and PowerPoint go out as a cleaned copy of the same file (3.1), when the setting is on.
    let sameFormat: { bytes: Uint8Array; ext: string } | null = null;
    if (item.kind === 'file') {
      item.steps.extract = { status: 'running' };
      broadcast(job);
      const t = performance.now();
      try {
        const f = req.input.files[+item.id.split('-')[1]];
        if (req.settings.sameFormat && !job.unprotected && isSameFormatFile(f.name) && (f.data.length * 3) / 4 <= SAME_FORMAT_MAX_BYTES)
          sameFormat = { bytes: b64ToBytes(f.data), ext: extOf(f.name).slice(1) };
        let last = 0;
        const { text, meta } = await readFile(f, (_frac, label) => {
          if (Date.now() - last < 250) return;
          last = Date.now();
          item.steps.extract = { status: 'running', info: label };
          broadcast(job);
        });
        // Text the extractor skips (charts, comments, alt text, links…) is checked too, since the copy keeps it.
        const other = sameFormat ? await otherText(sameFormat.bytes).catch(() => '') : '';
        item.original = other ? `${text}\n\n--- Other text in the file ---\n${other}` : text;
        item.meta = meta;
        item.steps.extract = { status: 'done', ms: Math.round(performance.now() - t), info: meta };
      } catch (e) {
        item.steps.extract = { status: 'error', info: errMsg(e) };
        item.warnings.push(errMsg(e));
        continue;
      }
    }
    if (job.unprotected) {
      // Protection switched off: documents are still read (PDF, OCR …), but nothing is replaced.
      item.clean = item.original;
      for (const k of ['regex', 'ner', 'jev'] as const) item.steps[k] = { status: 'skipped', info: 'protection off' };
      broadcast(job);
      continue;
    }
    const r = await redact(item.original, {
      settings: req.settings,
      vault,
      ner,
      spanNer: await spanNerFor(item),
      allow,
      manual: customEntities(item.original, req.rules ?? []),
      known,
      keepTypes: keepTypes(item.kind === 'file' ? keepTypesFor(item.name, item.original) : undefined, req.settings.disabledTypes),
      tabular: item.kind === 'file' && isSpreadsheet(item.name),
      onEvent: (e) => {
        applyEvent(item.steps, e);
        broadcast(job);
      },
    });
    item.clean = r.clean;
    item.risks = residualRisks(r.clean, vault, req.settings.disabledTypes);
    item.entities = r.entities;
    item.stats = r.stats;
    item.warnings.push(...r.warnings);
    if (sameFormat) {
      try {
        const out = await cleanOfficeFile(sameFormat.bytes, cleanValues(r.entities));
        item.cleanFile = { ext: sameFormat.ext, b64: bytesToB64(out.bytes) };
        item.warnings.push(...out.warnings);
      } catch (e) {
        // Never a half-cleaned file: the cleaned text goes instead, as before.
        item.warnings.push(`Sent as text instead of ${sameFormat.ext.toUpperCase()}: ${errMsg(e)}`);
      }
    }
    broadcast(job);
  }

  job.status = 'cleaned';
  job.totalMs = Math.round(performance.now() - t0);
  return { job, vault: vault.data };
}

// ---------- Document Vault ----------

/**
 * The linked folder. Without folder permission (after a browser restart) the prepared results mirrored in
 * IndexedDB are used, so prepared documents can still be sent; only scanning needs `requireFolder`.
 */
async function vaultFs(requireFolder = false, project?: string): Promise<VaultFs> {
  if (IS_MAC_APP) {
    // The Mac app keeps folder access across restarts (security-scoped bookmark), so there is no cached-only mode.
    const s = await macFolder.status();
    const p = project ? s.projects?.find((x) => x.id === project) : s.projects?.[0];
    if (!p?.folder || !p.access) throw Object.assign(new Error(project && !p ? 'This project was removed.' : 'No project folder linked.'), { code: p ? 'needs-permission' : undefined });
    return macVaultFs(p.access, p.id);
  }
  const h = await loadFolderHandle();
  if (!h) throw new Error('No vault folder linked.');
  const access = await folderAccess(h);
  if (access) return browserVaultFs(h, access);
  if (requireFolder) throw Object.assign(new Error('Limenn needs permission to read the vault folder again.'), { code: 'needs-permission' });
  return cachedVaultFs();
}

/** Every reachable folder: each project in the Mac app, the one linked folder in the extension. */
async function vaultFolders(requireFolder = false): Promise<{ project?: string; name?: string; fs: VaultFs }[]> {
  if (!IS_MAC_APP) return [{ fs: await vaultFs(requireFolder) }];
  const s = await macFolder.status();
  const ok = (s.projects ?? []).filter((p) => p.folder && p.access);
  if (!ok.length) throw Object.assign(new Error('No project folder linked.'), { code: s.projects?.length ? 'needs-permission' : undefined });
  return ok.map((p) => ({ project: p.id, name: p.folder!, fs: macVaultFs(p.access!, p.id) }));
}

/** Texts up to this size (prompts, short notes) also get the slower second detector in the workspace. */
const THOROUGH_MAX_CHARS = 4000;

const ocr = IS_MAC_APP ? macOcr : browserOcr;

const extract = (name: string, bytes: Uint8Array, onProgress?: (frac: number, label: string) => void) =>
  extractText(
    name,
    bytes,
    {
      pdfjs,
      ocrPage: ocr.ocrPdfPage,
      ocrImage: ocr.ocrImageFile,
    },
    onProgress,
  );

let scanning: Promise<object> | null = null;
async function vaultScan(settings: Settings) {
  if (scanning) return scanning;
  scanning = (async () => {
    const folders = await vaultFolders(true);
    const ner = settings.enableNer ? await getClassifier(settings.nerModel, modelStatus).catch(() => undefined) : undefined;
    // Vault documents are prepared ahead of time, so the slower next-generation model costs the user nothing.
    const spanNer = settings.nextGen !== 'off' ? await getGliner(modelStatus).catch(() => undefined) : undefined;
    const docs: IndexEntry[] = [];
    let prepared = 0;
    let removed = 0;
    // One project after the other: the models are shared, and documents are prepared one at a time anyway.
    for (const { project, name, fs } of folders) {
      const res = await scanVault(fs, { settings, ner, spanNer, extract }, (p) =>
        chrome.runtime.sendMessage({ type: 'limenn:vault:progress', progress: name ? { ...p, path: `${name}/${p.path}` } : p }).catch(() => {}),
      );
      // Mirror every prepared result into IndexedDB (readCache does it on read), so sending works without folder access.
      if (!IS_MAC_APP) for (const id of res.unchanged) await fs.readCache(`${id}.json`).catch(() => null);
      docs.push(...Object.values(res.index.docs).map((d) => (project ? { ...d, id: `${project}:${d.id}`, projectName: name } : d)));
      prepared += res.prepared.length;
      removed += res.removed.length;
    }
    return { docs, prepared, removed };
  })().finally(() => (scanning = null));
  return scanning;
}

/** A file the AI made (placeholders only) → a copy with the real values, for the bar and the workspace. */
type RestoreMsg = { target: 'engine'; type: 'restore-file'; name: string; b64: string; vault?: VaultData };

async function restoreFile(msg: RestoreMsg): Promise<object> {
  const bytes = Uint8Array.from(atob(msg.b64), (c) => c.charCodeAt(0));
  const v = new Vault(msg.vault);
  const lookup = (id: string) => v.lookup(id);
  const r = isPdfFile(msg.name) ? await restorePdf(msg.name, bytes, lookup, pdfjs) : await restoreOfficeFile(msg.name, bytes, lookup);
  let bin = '';
  for (let i = 0; i < r.bytes.length; i += 0x8000) bin += String.fromCharCode(...r.bytes.subarray(i, i + 0x8000));
  return { name: r.name, b64: btoa(bin), restored: r.restored, unknown: r.unknown, simple: !!r.simple };
}

type VaultMsg =
  | { target: 'engine'; type: 'vault-scan'; settings: Settings }
  | { target: 'engine'; type: 'vault-doc'; id: string }
  | { target: 'engine'; type: 'vault-review'; id: string; review: DocReview };

async function vaultMessage(msg: VaultMsg): Promise<object> {
  if (msg.type === 'vault-scan') return vaultScan(msg.settings);
  const ref = splitDocId(msg.id);
  const fs = await vaultFs(false, ref.project);
  const doc = await loadDoc(fs, ref.id);
  if (!doc) throw new Error('Document not found');
  // The pages know the document by its project-qualified id.
  if (msg.type === 'vault-doc') return { doc: { ...doc, id: msg.id } };
  doc.review = msg.review;
  await saveDoc(fs, doc, await loadIndex(fs));
  await writePreparedCopy(fs, doc);
  return { doc: { ...doc, id: msg.id } };
}

const modelStatus = (s: unknown) => chrome.runtime.sendMessage({ type: 'limenn:model', status: s }).catch(() => {});

chrome.runtime.onMessage.addListener((msg: EngineRun | VaultMsg | RestoreMsg | { target: 'engine'; type: 'warm'; model: string; span?: boolean } | { target: 'engine'; type: 'ping' }, sender, sendResponse) => {
  // Only the service worker and extension pages drive the engine, never a content script on a web page.
  if (msg?.target !== 'engine' || sender.id !== chrome.runtime.id || sender.tab) return false;
  if (msg.type === 'restore-file') {
    restoreFile(msg).then(
      (r) => sendResponse({ ok: true, ...r }),
      (e: Error) => sendResponse({ ok: false, error: e.message }),
    );
    return true;
  }
  if (msg.type !== 'run' && msg.type !== 'warm' && msg.type !== 'ping') {
    vaultMessage(msg).then(
      (r) => sendResponse({ ok: true, ...(r as object) }),
      (e) => sendResponse({ ok: false, error: e.message, code: e.code }),
    );
    return true;
  }
  if (msg.type === 'ping') {
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'warm') {
    getClassifier(msg.model, modelStatus).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    // The user started writing: load the second detector too, so the first message isn't slower.
    if (msg.span) getGliner(modelStatus).catch(() => {});
    return true;
  }
  run(msg).then(sendResponse, (e: Error) => {
    msg.job.status = 'error';
    msg.job.error = e.message;
    sendResponse({ job: msg.job, vault: msg.vault });
  });
  return true;
});
