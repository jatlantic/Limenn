// Limenn workspace: a tab of its own where the user writes and reads. Each message is cleaned on this device,
// sent through the user's ChatGPT, Claude or Grok account in a background tab (content script delivers it), and
// the answer comes back here with the real values filled in. Switching assistants carries the conversation
// so far along, as cleaned text only.
import { IS_MAC_APP } from '../shared/platform';
import { macUi } from '../host/mac';
import { NEW_CHAT_URL, type SiteAdapter } from '../content/adapters';
import { seal, unseal, unsealRemove } from '../shared/sealed';
import { DOCVAULT_KEY, type DocVaultState, emptyDocVault, HISTORY_KEY, type HistoryEntry, type JobFile, type JobState, JOBS_KEY, WS_TABS_KEY } from '../shared/jobs';
import { logoSvg } from '../shared/logo';
import { SETTINGS_KEY } from '../shared/messages';
import { addProtected, loadSettings, loadVault } from '../shared/storage';
import type { Settings } from '../pii/types';
import { PLACEHOLDER_RE, placeholderId } from '../pii/vault';
import { isSupported, SUPPORTED_EXT } from '../docvault/types';
import { droppedFiles } from '../shared/dropped-files';
import { hasKnownPlaceholders, isOfficeFile, restoreOfficeFile } from '../office/restore';
import { customEntities, guessType, makeRule } from '../pii/custom';
import { RISK_LABEL, riskContext } from '../pii/guard';
import { attachProtect } from '../shared/protect-popover';
import { openSettingsAt } from '../shared/contact';
import { ICON } from '../shared/icons';
import { type ANode, renderTree, splitMath, textHtml, treeHtml } from '../shared/answer-format';
import { drawMath, mathToHtml, mathToMathml, restoreTex } from '../shared/math';
import { bindModeSwitch, type Mode, modeSwitchHtml, sendLabel } from '../shared/mode';
import { restoreProblem, saveB64 } from '../content/outputs';
import { nameNeighbours } from '../pii/filters';

type Site = SiteAdapter['id'];
interface Turn {
  id: string;
  site: Site;
  prompt: string;
  files: string[];
  /** The cleaned prompt that went out (placeholders only). */
  clean?: string;
  status: 'running' | 'sent' | 'cleaned' | 'error';
  step?: string;
  protectedCount?: number;
  /** Asked in the limenn bar on the chat site this workspace drives (same conversation). */
  viaBar?: boolean;
  /** Sent with protection switched off. */
  unprotected?: boolean;
  /** Words right next to a protected name that were not protected ("steve" in "steve [PERSON-1]"): one click adds them. */
  suggest?: { text: string; protected?: boolean }[];
  /** The message went out with earlier turns as context in front of it (so the shown text starts after '---'). */
  hadContext?: boolean;
  /** Held back by the leak guard: what still looks personal, per document, for the user to decide on. */
  review?: ReviewItem[];
  answer?: string;
  raw?: string;
  /** Files the AI attached to this answer (PDF, Word…), and the copies with real values saved so far. */
  outputs?: { key: string; label: string; format: string; seen: number }[];
  saved?: Record<string, string>;
  /** The answer's structure as the site rendered it (lists, headings, tables), text with placeholders. */
  blocks?: ANode[];
  /** The chat site's own error shown while waiting for the answer ("You've reached your limit…"). */
  siteError?: string;
  /** Attached files that could not be read, with the reason ("… is password-protected. …"). */
  fileErrors?: string[];
  done?: boolean;
  error?: string;
}
interface ReviewItem {
  name: string;
  clean: string;
  risks: { text: string; label: string; before: string; after: string; protected?: boolean }[];
}
interface Thread {
  id: string;
  startedAt: number;
  site: Site;
  turns: Turn[];
  /** Turn ids each assistant's chat has already seen; the rest is sent along as context. */
  seenBy: Partial<Record<Site, string[]>>;
  newChat: Partial<Record<Site, boolean>>;
  /** Each assistant's own conversation for this chat (its address), so reopening the chat continues there instead of
   *  starting a new one that needs the whole conversation again. */
  siteUrl?: Partial<Record<Site, string>>;
  /** The chat's title on the site ("Water recovery analysis"), so both can be found under the same name. */
  title?: string;
  /** The chat project it is filed under, if any. */
  project?: string;
}
/** A chat project: a named group of chats in the sidebar. */
interface ChatProject {
  id: string;
  name: string;
}
/** This session's projects (chrome.storage.session); kept with the chats when "Keep chats" is on. */
const CHAT_PROJECTS_KEY = 'limenn.wsProjects';
let chatProjects: ChatProject[] = [];
const projectName = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, 60) : '');

const THREAD_KEY = 'limenn.wsThread';
/** Earlier conversations of this session (chrome.storage.session: gone when the browser closes). */
const ARCHIVE_KEY = 'limenn.wsArchive';
const LABEL: Record<Site, string> = { chatgpt: 'ChatGPT', claude: 'Claude', grok: 'Grok' };
const ALL_SITES = Object.keys(LABEL) as Site[];
const freshThread = (site: Site, newChat = false): Thread => ({
  id: crypto.randomUUID(),
  startedAt: Date.now(),
  site,
  turns: [],
  seenBy: {},
  newChat: newChat ? Object.fromEntries(ALL_SITES.map((s) => [s, true])) : {},
});
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

$('logo').innerHTML = logoSvg(14, 'ws-logo');
// Same icons as the limenn bar (src/shared/icons.ts).
$('attach').innerHTML = ICON.clip;
$('vault').innerHTML = ICON.vault;
if (IS_MAC_APP) $('vault').title = 'Prepared documents from your projects';
$('send').insertAdjacentHTML('beforeend', ICON.send);
$<HTMLInputElement>('files').accept = `${SUPPORTED_EXT.join(',')},application/pdf,text/*,image/*`;

let thread: Thread = freshThread('chatgpt');
let archive: Thread[] = [];
let files: File[] = [];
let picked: { id: string; name: string }[] = [];
let docVault: DocVaultState = emptyDocVault();
let busy = false;

const save = () => {
  if (!$('history').hidden || IS_MAC_APP) renderHistory();
  keepSoon();
  return chrome.storage.session.set({ [THREAD_KEY]: thread, [ARCHIVE_KEY]: archive, [CHAT_PROJECTS_KEY]: chatProjects }).catch(() => {});
};

// ---------- kept chats (Settings: "Keep chats in this browser") ----------
// Stored encrypted (src/shared/sealed.ts) and rewritten whole, so writes are batched: at most one per second, and
// right away when the page goes to the background.
const KEPT_CHATS_KEY = 'limenn.keptChats';
// Off until the kept chats are loaded, so an early save cannot overwrite them.
let keepChats = false;
let keepTimer: number | undefined;
function keepNow() {
  clearTimeout(keepTimer);
  keepTimer = undefined;
  if (keepChats) void seal(KEPT_CHATS_KEY, { thread, archive, projects: chatProjects }).catch(() => {});
}
function keepSoon() {
  if (keepChats && keepTimer === undefined) keepTimer = window.setTimeout(keepNow, 1000);
}
document.addEventListener('visibilitychange', () => document.hidden && keepTimer !== undefined && keepNow());
function setKeepChats(on: boolean) {
  if (on === keepChats) return;
  keepChats = on;
  historyNote();
  if (on) keepNow();
  else void unsealRemove(KEPT_CHATS_KEY, true); // off: nothing of the chats stays on disk
}
function historyNote() {
  if (IS_MAC_APP) return;
  $('history-note').textContent = keepChats
    ? 'Chats are kept, encrypted, in this browser (Settings: Keep chats in this browser).'
    : "Chats live only in this browser's memory and are deleted when the browser closes.";
}

function toast(msg: string, error = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = `toast${error ? ' error' : ''}`;
  t.hidden = false;
  clearTimeout((toast as unknown as { h?: number }).h);
  (toast as unknown as { h?: number }).h = window.setTimeout(() => (t.hidden = true), 4500);
}

// ---------- rendering ----------

/** The answer with real values put back, each restored value highlighted. */
async function answerHtml(turn: Turn): Promise<string> {
  if (!turn.raw) return esc(turn.answer ?? '');
  const vault = await loadVault();
  let html = '';
  // Formulas written as text ($$…$$, \[…\], \(…\)) are drawn; the rest is text with restored values marked.
  for (const piece of splitMath(turn.raw)) {
    if (typeof piece !== 'string') {
      html += mathToHtml(piece.tex, piece.display, vault);
      continue;
    }
    let pos = 0;
    for (const m of piece.matchAll(new RegExp(PLACEHOLDER_RE.source, 'g'))) {
      const real = vault.lookup(placeholderId(m[1]))?.value;
      html += esc(piece.slice(pos, m.index));
      html += real ? `<mark title="${esc(m[0])}">${esc(real)}</mark>` : esc(m[0]);
      pos = m.index! + m[0].length;
    }
    html += esc(piece.slice(pos));
  }
  return html;
}

const hhmm = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const rehydrating = new Set<string>();
/** Files the AI attached to an answer, each with Rehydrate; a saved copy shows as "↳ name (limenn)" under it. */
function filesHtml(t: Turn): string {
  if (!t.outputs?.length) return '';
  return `<div class="ai-files">${t.outputs
    .map((f) => {
      const id = `${t.id}|${f.key}`;
      const done = t.saved?.[f.key];
      return `<div class="ai-file"><span class="when" title="When it appeared">${hhmm(f.seen)}</span>${f.format ? `<span class="fmt">${esc(f.format)}</span>` : ''}<span class="nm" title="${esc(f.label)}">${esc(f.label)}</span><button class="send sm" data-rehydrate="${esc(id)}" ${rehydrating.has(id) ? 'disabled' : ''} title="Save a copy of this file with your real data filled in (on this computer)">${rehydrating.has(id) ? '…' : 'Rehydrate'}</button></div>${done ? `<div class="ai-file-done" title="Saved to your downloads">↳ ${esc(done)}</div>` : ''}`;
    })
    .join('')}</div>`;
}

const reviewCount = (t: Turn) => (t.review ?? []).reduce((a, i) => a + i.risks.length, 0);

/** What the leak guard held back: each flagged spot in context, the cleaned text to click words in, and the choices. */
function reviewHtml(t: Turn): string {
  const items = (t.review ?? [])
    .map(
      (it, n) => `<div class="review-item"><div class="review-name">${esc(it.name || 'message')}</div>
        <ul>${it.risks.map((r, k) => `<li class="${r.protected ? 'done' : ''}"><span class="risk-label">${esc(r.label)}</span> <span class="ctx">${esc(r.before)}<mark>${esc(r.text)}</mark>${esc(r.after)}</span> ${r.protected ? '<span class="ok">will be replaced</span>' : `<button class="link" data-protect-risk="${t.id}:${n}:${k}" title="Replace this with a placeholder from now on">protect</button>`}</li>`).join('')}</ul>
        <details><summary>show the cleaned text · click a word in it to protect it</summary><pre class="clean" data-clean="${t.id}-${n}">${esc(it.clean)}</pre></details></div>`,
    )
    .join('');
  return `<div class="review">${items}<div class="review-actions"><button class="btn sm primary" data-review="resend" data-turn="${t.id}" title="Clean again with your new choices and send if nothing is flagged any more">clean again &amp; send</button><button class="btn sm" data-review="force" data-turn="${t.id}" title="Send the cleaned text as it is">send anyway</button><button class="btn ghost sm" data-review="dismiss" data-turn="${t.id}" title="Do not send this">don't send</button></div></div>`;
}

let renderGen = 0;
async function render() {
  const gen = ++renderGen;
  document.querySelectorAll<HTMLButtonElement>('.sites button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.site === thread.site)));
  $<HTMLTextAreaElement>('prompt').placeholder = `Ask ${LABEL[thread.site]} privately…`;
  // In the Mac app the button shows the site's page in the app (to sign in or look at the conversation).
  $('open-site').textContent = IS_MAC_APP ? `show ${LABEL[thread.site]} page` : `open ${LABEL[thread.site]} with limenn ↗`;
  $<HTMLTextAreaElement>('prompt').placeholder = document.body.classList.contains('off') ? `Protection is off: this goes to ${LABEL[thread.site]} unchanged` : `Ask ${LABEL[thread.site]} privately…`;
  $('empty').hidden = thread.turns.length > 0;
  const html = await Promise.all(
    thread.turns.map(async (t) => {
      const status =
        t.status === 'error'
          ? `<div class="status error"><span class="dot"></span>${esc(t.error ?? 'Something went wrong')}</div>`
          : t.status === 'running'
            ? `<div class="status"><span class="dot"></span>${esc(t.step ?? 'cleaning on this device…')}</div>`
            : t.status === 'cleaned' && !reviewCount(t)
              ? `<div class="status review-ready"><span class="dot"></span>Review: this is what ${LABEL[t.site]} will see. Nothing is sent yet. Click a word to protect it.</div><pre class="clean" data-clean="${t.id}">${esc(t.clean ?? '')}</pre><div class="review-actions"><button class="send" data-review="force" data-turn="${t.id}" title="Send this cleaned text to ${LABEL[t.site]}">Send safely ${ICON.send}</button><button class="btn ghost sm" data-review="dismiss" data-turn="${t.id}" title="Do not send this">don't send</button></div>`
            : t.status === 'cleaned'
              ? `<div class="status error"><span class="dot"></span>held back: ${reviewCount(t)} thing${reviewCount(t) === 1 ? '' : 's'} in the cleaned text still look${reviewCount(t) === 1 ? 's' : ''} personal. Nothing was sent.</div>${reviewHtml(t)}`
              : t.unprotected
                ? `<div class="status unprotected"><span class="dot"></span>protection off · sent to ${LABEL[t.site]} unchanged</div>`
                : `<div class="status done"><span class="dot"></span>Limenn is done. Local cleanup complete. ${t.protectedCount ?? 0} value${t.protectedCount === 1 ? '' : 's'} protected. <button data-show-clean="${t.id}" title="Show exactly what was sent, with placeholders">what ${LABEL[t.site]} saw</button></div>${suggestHtml(t)}`;
      const ai =
        t.answer || t.raw
          ? `<div class="msg ai"><div class="who"><b>${LABEL[t.site]}</b>${t.done ? '' : `<span class="ai-busy" title="${LABEL[t.site]} is still writing"><i></i><i></i><i></i></span> writing`}</div><div class="text${t.blocks?.length ? ' md' : ''}" data-answer="${t.id}">${t.blocks?.length ? '' : await answerHtml(t)}</div>${t.done ? `<div class="ai-actions"><button class="btn sm primary" data-copy="${t.id}" title="Copy the answer with your real data filled in">copy with your real data</button><button class="btn sm ghost" data-copy-raw="${t.id}" title="Copy the answer as the AI wrote it, with placeholders">copy as ${LABEL[t.site]} wrote it</button></div>` : ''}${filesHtml(t)}</div>`
          : t.status === 'sent'
            ? `<div class="msg ai waiting"><div class="who"><span class="ai-busy" title="Limenn is done; the wait is on ${LABEL[t.site]}'s side"><i></i><i></i><i></i></span> ${LABEL[t.site]} is working on it</div>${t.siteError ? `<div class="status error"><span class="dot"></span>${LABEL[t.site]} says: “${esc(t.siteError)}”</div>` : ''}</div>`
            : '';
      return `<article class="turn" data-id="${t.id}">
        <div class="msg you"><div class="who">you${t.viaBar ? ` · in the limenn bar on ${LABEL[t.site]}` : ''}</div><div class="text" title="Click a word to protect it from now on">${t.prompt ? esc(t.prompt) : '<span class="muted">(no message, document only)</span>'}</div>${t.files.length ? `<div class="files">${t.files.map((f) => `<span>${esc(f)}</span>`).join('')}</div>` : ''}</div>
        ${status}
        ${(t.fileErrors ?? []).map((m) => `<div class="status error"><span class="dot"></span>${esc(m)}</div>`).join('')}
        <pre class="clean" data-clean="${t.id}" title="Click a word that should not have been sent to protect it from now on" hidden>${esc(t.clean ?? '')}</pre>
        ${ai}
      </article>`;
    }),
  );
  if (gen !== renderGen) return;
  $('thread').querySelectorAll('.turn').forEach((n) => n.remove());
  $('thread').insertAdjacentHTML('beforeend', html.join(''));
  // Structured answers: rebuilt from text leaves only, with each placeholder's real value highlighted.
  const structured = thread.turns.filter((t) => t.blocks?.length);
  if (structured.length) {
    const vault = await loadVault();
    if (gen !== renderGen) return; // a newer render has replaced the thread meanwhile
    const leaf = (s: string, into: Node) => {
      let pos = 0;
      for (const m of s.matchAll(new RegExp(PLACEHOLDER_RE.source, 'g'))) {
        if (m.index! > pos) into.appendChild(document.createTextNode(s.slice(pos, m.index)));
        const real = vault.lookup(placeholderId(m[1]))?.value;
        if (real) {
          const mark = document.createElement('mark');
          mark.title = m[0];
          mark.textContent = real;
          into.appendChild(mark);
        } else into.appendChild(document.createTextNode(m[0]));
        pos = m.index! + m[0].length;
      }
      if (pos < s.length) into.appendChild(document.createTextNode(s.slice(pos)));
    };
    // Formulas: captured ones are math nodes; ones the site left as text are found in the leaves (not in code).
    const leafMath = (s: string, into: Node) => {
      if (into.nodeName === 'PRE' || into.nodeName === 'CODE') return leaf(s, into);
      for (const p of splitMath(s)) typeof p === 'string' ? leaf(p, into) : drawMath(p.tex, p.display, into, vault);
    };
    for (const t of structured) {
      const box = document.querySelector(`[data-answer="${t.id}"]`);
      if (box) renderTree(t.blocks!, box, leafMath, (tex, display, into) => drawMath(tex, display, into, vault));
    }
  }
}

function renderChips() {
  $('chips').hidden = !files.length && !picked.length;
  $('chips').innerHTML =
    picked.map((d) => `<span class="chip">${IS_MAC_APP ? 'project' : 'vault'} · ${esc(d.name)}<button data-unpick="${esc(d.id)}" aria-label="Remove" title="Remove this document from the message">×</button></span>`).join('') +
    files.map((f, i) => `<span class="chip">${esc(f.name)}<button data-file="${i}" aria-label="Remove" title="Remove this file">×</button></span>`).join('');
}

function renderVaultPick() {
  const ready = docVault.docs.filter((d) => d.status === 'ready');
  $('vault-pick').innerHTML = ready.length
    ? ready.map((d) => `<button data-pick="${esc(d.id)}" title="Attach this prepared document (cleaned instantly)" class="${picked.some((p) => p.id === d.id) ? 'on' : ''}"><span>${esc(d.name)}</span><small>${d.projectName ? `${esc(d.projectName)} · ` : ''}${d.entityCount} protected</small></button>`).join('')
    : `<div class="empty">${docVault.folder ? 'No prepared documents yet. Progress is shown in the side panel.' : IS_MAC_APP ? 'No project yet. Add one under Projects in the side panel.' : 'No vault folder linked. Link one in the side panel.'}</div>`;
}

// ---------- sending ----------

const readB64 = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] ?? '');
    r.onerror = () => rej(r.error);
    r.readAsDataURL(f);
  });

/** Earlier turns this assistant's chat hasn't seen (asked elsewhere, or before a reopened conversation), cleaned text only. */
function contextFor(site: Site): string {
  const seen = new Set(thread.seenBy[site] ?? []);
  const missed = thread.turns.slice(0, -1).filter((t) => !seen.has(t.id) && t.clean && t.status === 'sent' && !t.unprotected);
  if (!missed.length) return '';
  const lines = missed.map((t) => `User: ${t.clean}\n${LABEL[t.site]}: ${t.raw ?? '(no answer)'}`);
  return `Earlier in this conversation (with another assistant):\n\n${lines.join('\n\n')}\n\n---\n\n`;
}

async function send() {
  const ta = $<HTMLTextAreaElement>('prompt');
  const prompt = ta.value.trim();
  if (busy || (!prompt && !files.length && !picked.length)) return;
  const unprotected = mode === 'off';
  const reviewFirst = mode === 'review';
  busy = true;
  $<HTMLButtonElement>('send').disabled = true;
  const site = thread.site;
  const turn: Turn = { id: crypto.randomUUID(), site, prompt, files: [...picked.map((p) => p.name), ...files.map((f) => f.name)], status: 'running', unprotected };
  thread.turns.push(turn);
  const context = contextFor(site);
  const newChat = !!thread.newChat[site];
  const sending = { files: [...files], picked: [...picked] };
  ta.value = '';
  files = [];
  picked = [];
  renderChips();
  $('vault-pick').hidden = true;
  await render();
  scrollDown();
  try {
    const jf: JobFile[] = await Promise.all(sending.files.map(async (f) => ({ name: f.name, mime: f.type || 'application/octet-stream', data: await readB64(f) })));
    const res = await chrome.runtime.sendMessage({
      type: 'limenn:workspace:send',
      jobId: turn.id,
      site,
      newChat,
      chatUrl: newChat ? undefined : thread.siteUrl?.[site],
      displayPrompt: prompt,
      unprotected,
      review: reviewFirst,
      // The context is already cleaned (earlier cleaned messages and answers with placeholders): it goes along as it
      // is, only the new message is cleaned.
      input: { prompt, context: context || undefined, files: jf, vaultDocs: sending.picked },
    });
    if (!res?.ok) throw new Error(res?.error ?? 'Could not send');
    applyResult(turn, res.job, !!context);
  } catch (e) {
    turn.status = 'error';
    turn.error = (e as Error).message;
  } finally {
    busy = false;
    $<HTMLButtonElement>('send').disabled = false;
    save();
    await render();
    scrollDown();
  }
}

/** "Next to a name, not protected: steve +": words that are probably part of a name, added to the protected list in one click. */
const suggestHtml = (t: Turn) =>
  t.suggest?.length
    ? `<div class="status suggest">next to a name, not protected:${t.suggest.map((w, k) => (w.protected ? `<span class="ok" title="Replaced with a placeholder in your next messages">${esc(w.text)} ✓</span>` : `<button class="chip-add" data-suggest="${t.id}:${k}" title="Protect “${esc(w.text)}” from now on, in every message and file" aria-label="Protect ${esc(w.text)} from now on">${esc(w.text)} +</button>`)).join('')}</div>`
    : '';

/** Take over what the background reports about a message: cleaned text, whether it went out, or what held it back. */
function applyResult(turn: Turn, job: JobState, hadContext: boolean) {
  const p = job.items.find((i) => i.kind === 'prompt');
  turn.hadContext = hadContext;
  // The context goes along separately (JobInput.context), so the cleaned prompt is the new message only.
  turn.clean = p?.clean ?? '';
  turn.protectedCount = job.items.reduce((a, i) => a + i.entities.length, 0);
  if (p && !job.unprotected) {
    turn.suggest = nameNeighbours(p.original, p.entities, 3).map((text) => ({ text }));
  }
  turn.status = job.status === 'sent' ? 'sent' : job.status === 'error' ? 'error' : 'cleaned';
  turn.error = job.error;
  turn.fileErrors = job.items.flatMap((i) => (i.kind === 'file' && i.steps.extract?.status === 'error' ? [i.steps.extract.info ?? `${i.name} could not be read.`] : []));
  turn.review = undefined;
  if (turn.status === 'cleaned') {
    turn.review = job.items
      .filter((i) => i.risks?.some((r) => r.severity === 'high'))
      .map((i) => ({
        name: i.kind === 'prompt' ? '' : i.name,
        clean: i.clean,
        risks: i.risks!.filter((r) => r.severity === 'high').map((r) => ({ text: r.text, label: RISK_LABEL[r.reason], ...(({ before, after }) => ({ before, after }))(riskContext(i.clean, r)) })),
      }));
  }
  if (turn.status === 'sent') {
    // This chat has now seen everything so far (the earlier turns went along as context).
    thread.seenBy[turn.site] = thread.turns.map((t) => t.id);
    thread.newChat[turn.site] = false;
  }
}

/** Held-back message: clean it again with the user's new protected words, or send the cleaned text as it is. */
async function resend(turn: Turn, force: boolean) {
  if (busy) return;
  busy = true;
  $<HTMLButtonElement>('send').disabled = true;
  turn.status = 'running';
  turn.step = force ? 'sending…' : 'cleaning on this device…';
  turn.error = undefined;
  await render();
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'limenn:workspace:send',
      jobId: turn.id,
      site: turn.site,
      newChat: !!thread.newChat[turn.site],
      displayPrompt: turn.prompt,
      unprotected: turn.unprotected,
      reuseInput: true,
      skipGuard: force,
    });
    if (!res?.ok) throw new Error(res?.error ?? 'Could not send');
    applyResult(turn, res.job, !!turn.hadContext);
  } catch (e) {
    turn.status = 'error';
    turn.error = (e as Error).message;
  } finally {
    busy = false;
    $<HTMLButtonElement>('send').disabled = false;
    save();
    await render();
    scrollDown();
  }
}

const scrollDown = () => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });

// ---------- live updates from the engine and the chat tab ----------

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === 'limenn:chat-title' && sender.tab?.id != null) {
    // The chat tab this workspace drives was named by the site: use the same name here.
    chrome.storage.session.get(WS_TABS_KEY).then((r) => {
      const tabs = (r[WS_TABS_KEY] ?? {}) as Record<string, number>;
      if (tabs[thread.site] !== sender.tab!.id || !thread.turns.length || thread.title === msg.title) return;
      thread.title = msg.title;
      save();
    });
    return false;
  }
  const turn = thread.turns.find((t) => t.id === (msg.job?.id ?? msg.jobId));
  if (!turn) return false;
  // The answer comes from this chat's conversation on the site: remember its address to continue there later.
  if (msg.type === 'limenn:answer') {
    const url = conversationUrl(turn.site, sender.tab?.url);
    if (url && thread.siteUrl?.[turn.site] !== url) {
      thread.siteUrl = { ...thread.siteUrl, [turn.site]: url };
      save();
    }
  }
  if (msg.type === 'limenn:job' && turn.status === 'running') {
    const items = (msg.job as JobState).items;
    const running = items.flatMap((i) => Object.entries(i.steps).filter(([, s]) => s.status === 'running').map(([k, s]) => `${i.name.toLowerCase()} · ${s.info ?? k}`));
    turn.step = running[0] ? `cleaning on this device: ${running[0]}` : 'cleaning on this device…';
    render();
  }
  if (msg.type === 'limenn:ws-step' && turn.status === 'running') {
    turn.step = msg.step;
    render();
    return false;
  }
  // Delivery failed, then the user sent the cleaned message by hand in the chat tab: it went out after all.
  if ((msg.type === 'limenn:status' && msg.status === 'sent') || (msg.type === 'limenn:answer' && turn.status === 'error')) {
    if (turn.status === 'error') {
      turn.status = 'sent';
      turn.error = undefined;
      thread.seenBy[turn.site] = thread.turns.map((t) => t.id);
      save();
    }
    if (msg.type === 'limenn:status') {
      render();
      return false;
    }
  }
  if (msg.type === 'limenn:answer-outputs') {
    turn.outputs = msg.files;
    save();
    render();
    return false;
  }
  if (msg.type === 'limenn:answer-status') {
    if (!turn.answer && (msg.siteError ?? undefined) !== turn.siteError) {
      turn.siteError = msg.siteError ?? undefined;
      render();
    }
    return false;
  }
  if (msg.type === 'limenn:answer') {
    turn.answer = msg.text;
    turn.raw = msg.raw;
    if (msg.blocks) turn.blocks = msg.blocks;
    turn.done = msg.done;
    if (msg.done) save();
    render().then(() => msg.done && scrollDown());
  }
  return false;
});

// ---------- controls ----------

document.querySelectorAll<HTMLButtonElement>('.sites button').forEach((b) =>
  b.addEventListener('click', () => {
    thread.site = b.dataset.site as Site;
    save();
    render();
    $('prompt').focus();
  }),
);
function newChat(project?: string) {
  archiveCurrent();
  thread = freshThread(thread.site, true);
  if (project && chatProjects.some((p) => p.id === project)) thread.project = project;
  save();
  render();
  $('prompt').focus();
}
$('new-chat').addEventListener('click', () => newChat());
// Protection mode (off · review · protect): the same setting as the Limenn bar and the side panel.
let mode: Mode = 'protect';
$('mode-slot').outerHTML = modeSwitchHtml();
bindModeSwitch(document.querySelector<HTMLElement>('.box .mode')!, (m) => {
  mode = m;
  document.body.classList.toggle('off', m === 'off');
  $('send-label').textContent = sendLabel(m);
  render();
});
$('open-site').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'limenn:workspace:open-site', site: thread.site }));

// ---------- history (this browser session only) ----------

function archiveCurrent() {
  if (!thread.turns.length && !thread.project) return;
  archive = [...archive.filter((t) => t.id !== thread.id), thread].slice(-50);
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** This session's chats, the open one first, then the others newest first. An empty chat filed in a project stays. */
function chatItems() {
  return [thread, ...archive.slice().reverse()]
    .filter((t, i) => i === 0 || t.turns.length || t.project)
    .map((t) => {
      const first = t.turns[0];
      const title = t.title || (first ? first.prompt || first.files.join(', ') || '(document only)' : 'New chat');
      const meta = first ? `${LABEL[first.site]} · ${time(t.startedAt)} · ${t.turns.length} message${t.turns.length === 1 ? '' : 's'}` : 'not started yet';
      return { t, title, meta };
    });
}

/** Mac app: the chats are listed in the app's own sidebar. Sent only when the list changed. */
let sentChats = '';
function publishChats() {
  const list = chatItems().map(({ t, title, meta }) => ({ id: t.id, title: title.slice(0, 200), meta, current: t.id === thread.id, started: t.turns.length > 0 }));
  const json = JSON.stringify(list);
  if (json === sentChats) return;
  sentChats = json;
  macUi.chats(list).catch(() => (sentChats = ''));
}

/** Left sidebar, like ChatGPT: New chat on top, then this session's chats (newest first). */
function renderHistory() {
  if (IS_MAC_APP) return publishChats();
  const items = chatItems();
  const row = ({ t, title, meta }: ReturnType<typeof chatItems>[number]) => {
    const pick = t.turns.length
      ? `<input type="checkbox" data-select="${t.id}" aria-label="Select this chat" title="Select to delete"${selected.has(t.id) ? ' checked' : ''} />`
      : '';
    return `<li class="chat" draggable="true" data-chat="${t.id}">${pick}<button data-thread="${t.id}" class="${t.id === thread.id ? 'current' : ''}" title="${t.id === thread.id ? 'This chat' : 'Open this chat'} · drag it onto a project to file it"><span class="q">${esc(title)}</span><span class="meta">${esc(meta)}</span></button></li>`;
  };
  const known = new Set(chatProjects.map((p) => p.id));
  const loose = items.filter((i) => !i.t.project || !known.has(i.t.project));
  const naming = projectNaming ? `<li class="proj-new"><input id="proj-name" maxlength="60" placeholder="Project name, then Enter" aria-label="Name of the new project" /></li>` : '';
  $('history-list').innerHTML =
    naming +
    chatProjects
      .map((p) => {
        const chats = items.filter((i) => i.t.project === p.id);
        return `<li class="proj" data-drop="${p.id}"><div class="proj-head"><span class="proj-name" data-rename="${p.id}" title="Double-click to rename">${esc(p.name)}</span><span class="meta">${chats.length}</span><button class="proj-btn" data-proj-new="${p.id}" title="New chat in this project" aria-label="New chat in ${esc(p.name)}">+</button><button class="proj-btn" data-proj-del="${p.id}" title="Delete this project (its chats stay)" aria-label="Delete project ${esc(p.name)}">×</button></div><ol class="proj-chats">${chats.map(row).join('')}</ol></li>`;
      })
      .join('') +
    (chatProjects.length ? `<li class="proj loose" data-drop=""><div class="proj-head"><span class="mono">chats</span></div><ol class="proj-chats">${loose.map(row).join('')}</ol></li>` : loose.map(row).join(''));
  if (projectNaming) {
    const input = $<HTMLInputElement>('proj-name');
    input.focus();
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void newProject(projectName(input.value));
      else if (e.key === 'Escape') (projectNaming = false), renderHistory();
    });
    input.addEventListener('blur', () => projectNaming && ((projectNaming = false), renderHistory()));
  }
  updateClear();
}

/** Chats ticked in the sidebar; the footer button deletes these, or every chat when none is ticked. */
const selected = new Set<string>();
function updateClear() {
  for (const id of selected) if (id !== thread.id && !archive.some((t) => t.id === id)) selected.delete(id);
  const n = selected.size;
  $('history-clear').textContent = n ? `delete ${n} selected` : 'clear all chats';
  $('history-clear').title = n ? 'Delete the ticked chats now' : 'Delete all chats of this session now';
}

const WIDE = matchMedia('(min-width: 900px)');
function setHistoryOpen(open: boolean, remember = true) {
  $('history').hidden = !open;
  // Wide windows: the sidebar pushes the page aside instead of covering it.
  document.body.classList.toggle('history-open', open);
  $('history-btn').setAttribute('aria-expanded', String(open));
  if (remember && WIDE.matches) localStorage.setItem('limenn.ws.sidebar', open ? '1' : '0');
  if (open) renderHistory();
}
$('history-btn').innerHTML = ICON.sidebar;
// The sidebar starts below the header, whatever height the header has.
new ResizeObserver(() => document.body.style.setProperty('--ws-top-h', `${document.querySelector('.ws-top')!.getBoundingClientRect().height}px`)).observe(document.querySelector('.ws-top')!);
$('new-chat').insertAdjacentHTML('afterbegin', ICON.plus);
setHistoryOpen(!IS_MAC_APP && WIDE.matches && localStorage.getItem('limenn.ws.sidebar') !== '0', false);
$('history-btn').addEventListener('click', () => setHistoryOpen($('history').hidden === true));
// The window got narrow (e.g. the details panel opened beside it): the sidebar would cover the chat, so close it;
// wide again: back to how the user left it.
WIDE.addEventListener('change', () => setHistoryOpen(!IS_MAC_APP && WIDE.matches && localStorage.getItem('limenn.ws.sidebar') !== '0', false));
$('prompt').addEventListener('focus', () => chrome.runtime.sendMessage({ type: 'limenn:warm', span: true }).catch(() => {}), { once: true });
if (IS_MAC_APP) {
  $('empty-intro').textContent =
    'Write here instead of in ChatGPT, Claude or Grok. Limenn removes names, numbers and other personal data on this Mac, sends the clean request through your own account inside the app, and shows the answer here with your real data filled back in.';
  for (const b of document.querySelectorAll<HTMLElement>('.sites [data-site]')) b.title = `Needs you to be signed in to ${b.firstChild?.textContent} in the list on the left`;
}
if (IS_MAC_APP) $('history-note').textContent = 'Chats live only in the app\'s memory and are deleted when limenn quits.';
document.addEventListener('keydown', (e) => e.key === 'Escape' && !WIDE.matches && setHistoryOpen(false));
$('history-list').addEventListener('change', (e) => {
  const box = (e.target as HTMLElement).closest<HTMLInputElement>('input[data-select]');
  if (!box) return;
  if (box.checked) selected.add(box.dataset.select!);
  else selected.delete(box.dataset.select!);
  updateClear();
});
$('history-list').addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('input[data-select]')) return;
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-thread]')?.dataset.thread;
  if (id) openChat(id);
});
/** A chat reopened (from the list, or after a restart): assistants with a remembered conversation continue it, with
 *  what they have seen; the others start fresh and get the conversation so far as cleaned context. */
function reopened(t: Thread): Thread {
  const has = (s: Site) => !!t.siteUrl?.[s];
  return {
    ...t,
    seenBy: Object.fromEntries(ALL_SITES.filter(has).map((s) => [s, t.seenBy?.[s] ?? []])),
    newChat: Object.fromEntries(ALL_SITES.map((s) => [s, !has(s)])),
  };
}

/** A conversation's own address on the site (https, not the site's start page). */
function conversationUrl(site: Site, url: string | undefined): string | undefined {
  if (!url || url === NEW_CHAT_URL[site]) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.pathname.length > 1 ? url : undefined;
  } catch {
    return undefined;
  }
}

function openChat(id: string) {
  const found = archive.find((t) => t.id === id);
  if (!found || id === thread.id) return;
  archiveCurrent();
  thread = reopened(found);
  archive = archive.filter((t) => t.id !== found.id);
  save();
  render().then(scrollDown);
  if (!WIDE.matches && !IS_MAC_APP) setHistoryOpen(false);
}
$('history-clear').addEventListener('click', () => deleteChats(selected.size ? [...selected] : null));

// ---------- chat projects ----------

let projectNaming = false;
$('new-project').addEventListener('click', () => {
  projectNaming = true;
  renderHistory();
});
/** Every chat, open or archived, that `f` changes; then saved and shown. */
function eachChat(f: (t: Thread) => void) {
  f(thread);
  archive.forEach(f);
  save();
  renderHistory();
}
function moveChat(id: string, project?: string) {
  const to = project && chatProjects.some((p) => p.id === project) ? project : undefined;
  eachChat((t) => {
    if (t.id === id) t.project = to;
  });
}
async function newProject(name: string) {
  projectNaming = false;
  if (!name) return renderHistory();
  if (chatProjects.length >= 50) return toast('At most 50 projects.', true);
  chatProjects = [...chatProjects, { id: crypto.randomUUID(), name }];
  save();
}
function renameProject(id: string, name: string) {
  if (name) chatProjects = chatProjects.map((p) => (p.id === id ? { ...p, name } : p));
  save();
}
/** The project goes; its chats stay, outside any project. */
function deleteProject(id: string) {
  chatProjects = chatProjects.filter((p) => p.id !== id);
  eachChat((t) => {
    if (t.project === id) t.project = undefined;
  });
}
$('history-list').addEventListener('click', (e) => {
  const el = e.target as HTMLElement;
  const add = el.closest<HTMLElement>('[data-proj-new]')?.dataset.projNew;
  const del = el.closest<HTMLElement>('[data-proj-del]')?.dataset.projDel;
  if (add) newChat(add);
  else if (del) deleteProject(del);
});
$('history-list').addEventListener('dblclick', (e) => {
  const span = (e.target as HTMLElement).closest<HTMLElement>('[data-rename]');
  if (!span) return;
  const id = span.dataset.rename!;
  const input = Object.assign(document.createElement('input'), { value: span.textContent ?? '', maxLength: 60, className: 'proj-rename' });
  input.setAttribute('aria-label', 'Project name');
  span.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (keep: boolean) => {
    if (done) return;
    done = true;
    if (keep) renameProject(id, projectName(input.value));
    else renderHistory();
  };
  input.addEventListener('keydown', (k) => (k.key === 'Enter' ? finish(true) : k.key === 'Escape' && finish(false)));
  input.addEventListener('blur', () => finish(true));
});
// Drag a chat onto a project (or onto "chats" to take it out of one).
const CHAT_DRAG = 'application/x-limenn-chat';
$('history-list').addEventListener('dragstart', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-chat]')?.dataset.chat;
  if (!id || !e.dataTransfer) return;
  e.dataTransfer.setData(CHAT_DRAG, id);
  e.dataTransfer.effectAllowed = 'move';
});
const dropTarget = (e: DragEvent) => (e.dataTransfer?.types.includes(CHAT_DRAG) ? (e.target as HTMLElement).closest<HTMLElement>('[data-drop]') : null);
$('history-list').addEventListener('dragover', (e) => {
  const t = dropTarget(e);
  document.querySelectorAll('.history-list .drop-on').forEach((n) => n !== t && n.classList.remove('drop-on'));
  if (!t) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = 'move';
  t.classList.add('drop-on');
});
$('history-list').addEventListener('dragleave', (e) => {
  if (!(e.relatedTarget instanceof Node) || !$('history-list').contains(e.relatedTarget)) document.querySelectorAll('.history-list .drop-on').forEach((n) => n.classList.remove('drop-on'));
});
$('history-list').addEventListener('drop', (e) => {
  const t = dropTarget(e);
  if (!t) return;
  // Handled here: not a file drop for the message box.
  e.preventDefault();
  e.stopPropagation();
  moveChat(e.dataTransfer!.getData(CHAT_DRAG), t.dataset.drop || undefined);
});
/** Deletes these chats, or every chat of the session (null). */
async function deleteChats(ids: string[] | null) {
  const n = ids?.length ?? 0;
  if (ids) {
    const gone = new Set(ids);
    archive = archive.filter((t) => !gone.has(t.id));
    if (gone.has(thread.id)) thread = freshThread(thread.site, true);
  } else {
    await chrome.storage.session.remove([HISTORY_KEY, ARCHIVE_KEY]);
    archive = [];
    thread = freshThread(thread.site, true); // the open chat is one of "all chats" too
  }
  selected.clear();
  await save();
  renderHistory();
  render();
  toast(n ? `${n} chat${n === 1 ? '' : 's'} deleted.` : 'All chats of this session deleted.');
}
// Mac app: the sidebar is the app's own; it asks for a chat, a new one, or a deletion.
if (IS_MAC_APP) {
  document.body.classList.add('mac-app');
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'limenn:chats:open' && typeof msg.id === 'string') openChat(msg.id);
    else if (msg?.type === 'limenn:chats:new') newChat();
    else if (msg?.type === 'limenn:chats:delete') void deleteChats(typeof msg.id === 'string' ? [msg.id] : null);
    return false;
  });
}
// Messages asked in the limenn bar on the chat tab this workspace drives belong to the same conversation: show them here.
const SITE_OF_LABEL = Object.fromEntries(ALL_SITES.map((s) => [LABEL[s], s])) as Record<string, Site>;
async function adoptBarTurns(entries: HistoryEntry[]) {
  const fresh = entries.filter((e) => e.source === 'overlay' && e.status !== 'error' && e.at >= thread.startedAt && e.site && SITE_OF_LABEL[e.site] && !thread.turns.some((t) => t.id === e.id));
  if (!fresh.length) return;
  const r = await chrome.storage.session.get([JOBS_KEY, WS_TABS_KEY]);
  const jobs = (r[JOBS_KEY] ?? {}) as Record<string, JobState>;
  const tabs = (r[WS_TABS_KEY] ?? {}) as Record<string, number>;
  let added = false;
  for (const e of fresh) {
    const site = SITE_OF_LABEL[e.site!];
    const job = jobs[e.id];
    if (!job || tabs[site] == null || job.tabId !== tabs[site] || thread.turns.some((t) => t.id === e.id)) continue;
    thread.turns.push({ id: e.id, site, prompt: e.prompt, files: e.files, status: 'sent', viaBar: true, protectedCount: e.protected, clean: job.items.find((i) => i.kind === 'prompt')?.clean ?? '' });
    thread.seenBy[site] = [...(thread.seenBy[site] ?? []), e.id];
    added = true;
  }
  if (!added) return;
  save();
  render().then(scrollDown);
}
chrome.storage.session.onChanged.addListener((c) => c[HISTORY_KEY] && adoptBarTurns((c[HISTORY_KEY].newValue ?? []) as HistoryEntry[]));

$('send').addEventListener('click', send);
$('prompt').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    send();
  }
});
$('prompt').addEventListener('input', () => {
  const ta = $<HTMLTextAreaElement>('prompt');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, innerHeight * 0.4)}px`;
});
$('attach').addEventListener('click', () => $('files').click());
$<HTMLInputElement>('files').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const list = [...(input.files ?? [])];
  input.value = '';
  await addFiles(list);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  if (!e.dataTransfer) return;
  // A dropped folder adds its supported files (subfolders too).
  const { files, truncated } = await droppedFiles(e.dataTransfer, isSupported);
  if (truncated) toast('That folder is large: only its first 500 entries were looked at.', true);
  await addFiles(files);
});

/** Attached or dropped files. A Word/Excel/PowerPoint file with this conversation's placeholders is the AI's work coming back: restore it instead of attaching it. */
async function addFiles(list: File[]) {
  const office = list.filter((f) => isOfficeFile(f.name));
  const vault = office.length ? await loadVault() : null;
  const toRestore: File[] = [];
  for (const f of list) {
    if (vault && isOfficeFile(f.name) && (await hasKnownPlaceholders(f.name, new Uint8Array(await f.arrayBuffer()), (id) => vault.lookup(id)).catch(() => false))) toRestore.push(f);
    else if (/\.pdf$/i.test(f.name) && (await restorePdfFile(f))) continue;
    else files.push(f);
  }
  renderChips();
  if (toRestore.length) await restoreFiles(toRestore);
}

// ---------- files the AI made: put the real values back ----------

/** A PDF with this conversation's placeholders is the AI's work coming back: save a copy with the real values painted in. */
async function restorePdfFile(f: File): Promise<boolean> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const r = await chrome.runtime.sendMessage({ type: 'limenn:restore-file', name: f.name, b64: btoa(bin) }).catch(() => null);
  if (!r?.ok || !r.restored) return false;
  downloadFile(r.name, Uint8Array.from(atob(r.b64), (c) => c.charCodeAt(0)), 'application/pdf');
  toast(`Saved ${r.name}: ${r.restored} value${r.restored === 1 ? '' : 's'} filled in${r.simple ? ' (simple text-only copy: this PDF could not be painted over)' : ''}.`);
  return true;
}

function downloadFile(name: string, bytes: Uint8Array, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: type || 'application/octet-stream' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function restoreFiles(list: File[]) {
  const vault = await loadVault();
  const done: string[] = [];
  for (const f of list) {
    try {
      const r = await restoreOfficeFile(f.name, new Uint8Array(await f.arrayBuffer()), (id) => vault.lookup(id));
      if (!r.restored) {
        toast(`${f.name}: no placeholders from this conversation in it${r.unknown.length ? ` (${r.unknown.slice(0, 3).join(', ')} belong to another conversation)` : ''}.`, true);
        continue;
      }
      downloadFile(r.name, r.bytes, f.type);
      done.push(`${r.name}: ${r.restored} value${r.restored === 1 ? '' : 's'} filled in${r.unknown.length ? `, ${r.unknown.length} unknown placeholder${r.unknown.length === 1 ? '' : 's'} left` : ''}`);
    } catch (err) {
      toast(`${f.name}: ${(err as Error).message}`, true);
    }
  }
  if (done.length) toast(`Saved with your real data: ${done.join(' · ')}`);
}

$('chips').addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.dataset.file) files.splice(+t.dataset.file, 1);
  if (t.dataset.unpick) picked = picked.filter((p) => p.id !== t.dataset.unpick);
  renderChips();
  renderVaultPick();
});
$('vault').addEventListener('click', () => {
  renderVaultPick();
  $('vault-pick').hidden = !$('vault-pick').hidden;
});
$('vault-pick').addEventListener('click', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-pick]')?.dataset.pick;
  const doc = docVault.docs.find((d) => d.id === id);
  if (!doc) return;
  picked = picked.some((p) => p.id === doc.id) ? picked.filter((p) => p.id !== doc.id) : [...picked, { id: doc.id, name: doc.name }];
  renderChips();
  renderVaultPick();
});
// Click a word in your message, in what the AI saw or in an answer to protect it (or everything shaped like it) from now on.
attachProtect($('thread'), {
  selector: '.msg.you .text, pre.clean, .msg.ai .text',
  onAdded: (rule, target) => {
    const turn = thread.turns.find((t) => t.id === target.closest<HTMLElement>('.turn')?.dataset.id);
    if (turn?.status === 'cleaned') return 'Saved. It applies when you press “clean again & send”.';
    const sent = turn?.clean != null && customEntities(turn.clean, [rule]).length > 0;
    return sent ? 'This message already went out with it; it is replaced from your next message on.' : 'Applies to every message and file from now on.';
  },
});

/** The answer as plain text with every placeholder replaced by the real value (what the user pastes into an email). */
async function restoredText(turn: Turn): Promise<string> {
  if (!turn.raw) return turn.answer ?? '';
  const vault = await loadVault();
  return turn.raw.replace(new RegExp(PLACEHOLDER_RE.source, 'g'), (m, id) => vault.lookup(placeholderId(id))?.value ?? m);
}

// ---------- details: the side panel, showing one message ----------

const sidebar = () => (globalThis as unknown as { browser?: { sidebarAction?: { open(): Promise<void>; close?(): Promise<void> } } }).browser?.sidebarAction;
let windowId: number | undefined;
// Whether this window's side panel is open (the background tells us when it opens or closes).
let panelOpen = false;
chrome.windows?.getCurrent().then(
  (w) => {
    windowId = w.id;
    chrome.runtime.sendMessage({ type: 'limenn:panel:query', windowId }).then((r) => (panelOpen = !!r?.open), () => {});
  },
  () => {},
);
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'limenn:panel-state' && msg.windowId === windowId) panelOpen = msg.open;
  return false;
});
function closePanel() {
  if (chrome.sidePanel) chrome.runtime.sendMessage({ type: 'limenn:panel:close', windowId }).catch(() => {});
  else sidebar()?.close?.().catch(() => {});
  panelOpen = false;
}
/** Opens the panel right in the click (browsers only allow that from a user action), then points it at the message. */
function openDetails(jobId?: string) {
  if (chrome.sidePanel && windowId != null) chrome.sidePanel.open({ windowId }).catch(console.error);
  else sidebar()?.open().catch(console.error);
  const id = jobId ?? [...thread.turns].reverse().find((t) => t.clean != null)?.id;
  if (id) chrome.runtime.sendMessage({ type: 'limenn:show-job', jobId: id }).catch(() => {});
}
// The header button toggles the panel; a message's own "details" link always shows that message.
$('details-btn').addEventListener('click', () => (panelOpen ? closePanel() : openDetails()));

$('thread').addEventListener('click', async (e) => {
  const el = e.target as HTMLElement;
  if (el.dataset.details) return openDetails(el.dataset.details);
  if (el.dataset.showChat) return void chrome.runtime.sendMessage({ type: 'limenn:workspace:show-chat', site: el.dataset.showChat });
  const copyId = el.dataset.copy ?? el.dataset.copyRaw;
  if (copyId) {
    const turn = thread.turns.find((t) => t.id === copyId);
    if (!turn) return;
    // Formatted and plain text together, so a paste into Word or Outlook keeps headings, lists and tables. The
    // clipboard item is created right in the click (Safari/WebKit needs that); its contents are filled in after.
    const real = !!el.dataset.copy;
    const text = real ? restoredText(turn) : Promise.resolve(turn.raw ?? turn.answer ?? '');
    const html = (async () => {
      if (!turn.blocks?.length) return textHtml(await text);
      if (!real) return treeHtml(turn.blocks, undefined, mathToMathml);
      const vault = await loadVault();
      return treeHtml(turn.blocks, (s) => s.replace(new RegExp(PLACEHOLDER_RE.source, 'g'), (m, id) => vault.lookup(placeholderId(id))?.value ?? m), (tex, d) => mathToMathml(restoreTex(tex, vault), d));
    })();
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': html.then((h) => new Blob([h], { type: 'text/html' })),
          'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })),
        }),
      ]);
    } catch {
      await navigator.clipboard.writeText(await text);
    }
    const label = el.textContent;
    el.textContent = 'copied ✓';
    setTimeout(() => (el.textContent = label), 1600);
    return;
  }
  if (el.dataset.protectRisk) {
    const [tid, n, k] = el.dataset.protectRisk.split(':');
    const risk = thread.turns.find((t) => t.id === tid)?.review?.[+n]?.risks[+k];
    if (!risk) return;
    await addProtected(makeRule('words', risk.text, guessType(risk.text)));
    risk.protected = true;
    save();
    return void render();
  }
  if (el.dataset.suggest) {
    const [tid, k] = el.dataset.suggest.split(':');
    const w = thread.turns.find((t) => t.id === tid)?.suggest?.[+k];
    if (!w || w.protected) return;
    await addProtected(makeRule('words', w.text, 'PERSON'));
    w.protected = true;
    save();
    toast(`“${w.text}” is protected from now on.`);
    return void render();
  }
  if (el.dataset.rehydrate) {
    const id = el.dataset.rehydrate;
    const [tid, key] = [id.slice(0, id.indexOf('|')), id.slice(id.indexOf('|') + 1)];
    const turn = thread.turns.find((t) => t.id === tid);
    if (!turn || rehydrating.has(id)) return;
    rehydrating.add(id);
    render();
    const r = await chrome.runtime.sendMessage({ type: 'limenn:workspace:rehydrate', site: turn.site, key }).catch((e: Error) => ({ ok: false, error: e.message }));
    rehydrating.delete(id);
    const problem = restoreProblem(r);
    if (problem) toast(`Could not rehydrate: ${problem}`, true);
    else {
      saveB64(r.name, r.b64);
      turn.saved = { ...turn.saved, [key]: r.name };
    }
    save();
    return void render();
  }
  if (el.dataset.review) {
    const turn = thread.turns.find((t) => t.id === el.dataset.turn);
    if (!turn) return;
    if (el.dataset.review === 'dismiss') {
      Object.assign(turn, { status: 'error', error: 'Not sent: you chose not to send it.', review: undefined });
      save();
      return void render();
    }
    return void resend(turn, el.dataset.review === 'force');
  }
  const id = el.dataset.showClean;
  if (!id) return;
  const pre = document.querySelector<HTMLElement>(`[data-clean="${id}"]`);
  if (pre) pre.hidden = !pre.hidden;
});

chrome.storage.local.get(DOCVAULT_KEY).then((r) => (docVault = (r[DOCVAULT_KEY] as DocVaultState | undefined) ?? emptyDocVault()));
chrome.storage.local.onChanged.addListener((c) => {
  if (c[DOCVAULT_KEY]) {
    docVault = (c[DOCVAULT_KEY].newValue as DocVaultState | undefined) ?? emptyDocVault();
    if (!$('vault-pick').hidden) renderVaultPick();
  }
});
Promise.all([chrome.storage.session.get([THREAD_KEY, ARCHIVE_KEY, CHAT_PROJECTS_KEY]), loadSettings()]).then(async ([r, settings]) => {
  const keep = !IS_MAC_APP && !!settings.keepChats;
  if (!keep) void unsealRemove(KEPT_CHATS_KEY, true);
  // This session's chats; after a browser restart (session empty) the kept ones.
  const kept = keep && !r[THREAD_KEY] ? await unseal<{ thread?: Thread; archive?: Thread[]; projects?: ChatProject[] }>(KEPT_CHATS_KEY) : undefined;
  const saved = (r[THREAD_KEY] as Thread | undefined) ?? kept?.thread;
  if (saved?.id) thread = saved; // threads from before history existed are dropped
  archive = (r[THREAD_KEY] ? (r[ARCHIVE_KEY] as Thread[] | undefined) : kept?.archive) ?? [];
  const projects = (r[CHAT_PROJECTS_KEY] as ChatProject[] | undefined) ?? kept?.projects;
  chatProjects = Array.isArray(projects) ? projects.filter((p) => typeof p?.id === 'string' && !!projectName(p.name)).map((p) => ({ id: p.id, name: projectName(p.name) })) : [];
  // Kept chats reopen where each assistant's conversation is (see reopened).
  if (!r[THREAD_KEY] && kept?.thread) thread = reopened(thread);
  // A turn that was still running when the tab was closed won't finish.
  thread.turns.forEach((t) => t.status === 'running' && Object.assign(t, { status: 'error', error: 'Interrupted' }));
  keepChats = keep; // from here on, changes are kept
  historyNote();
  render();
  renderHistory();
  chrome.storage.session.get(HISTORY_KEY).then((h) => adoptBarTurns((h[HISTORY_KEY] ?? []) as HistoryEntry[]));
});
$('prompt').focus();

// The document vault is a beta feature: its button shows only when switched on in Settings.
const showVaultButton = (on: boolean) => {
  $('vault').hidden = !on;
  if (!on) $('vault-pick').hidden = true;
};
loadSettings().then((s) => showVaultButton(s.docVault));
chrome.storage.local.onChanged.addListener((c) => {
  if (!c[SETTINGS_KEY]) return;
  const s = c[SETTINGS_KEY].newValue as Settings | undefined;
  showVaultButton(!!s?.docVault);
  setKeepChats(!IS_MAC_APP && !!s?.keepChats);
});

// Footer: license and feedback open the matching section in settings.
for (const [id, section] of [['ws-license', 'license'], ['ws-feedback', 'feedback']] as const) {
  document.getElementById(id)?.addEventListener('click', (e) => {
    e.preventDefault();
    openSettingsAt(section);
  });
}
