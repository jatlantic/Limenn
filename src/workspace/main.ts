// Limenn workspace: a tab of its own where the user writes and reads. Each message is cleaned on this device,
// sent through the user's ChatGPT, Claude or Grok account in a background tab (content script delivers it), and
// the answer comes back here with the real values filled in. Switching assistants carries the conversation
// so far along, as cleaned text only.
import { IS_MAC_APP } from '../shared/platform';
import type { SiteAdapter } from '../content/adapters';
import { DOCVAULT_KEY, type DocVaultState, emptyDocVault, HISTORY_KEY, type HistoryEntry, type JobFile, type JobState } from '../shared/jobs';
import { logoSvg } from '../shared/logo';
import { ENABLED_KEY, SETTINGS_KEY } from '../shared/messages';
import { addProtected, loadSettings, loadVault } from '../shared/storage';
import type { Settings } from '../pii/types';
import { PLACEHOLDER_RE, placeholderId } from '../pii/vault';
import { SUPPORTED_EXT } from '../docvault/types';
import { hasKnownPlaceholders, isOfficeFile, OFFICE_EXT, restoreOfficeFile } from '../office/restore';
import { customEntities, guessType, makeRule } from '../pii/custom';
import { RISK_LABEL, riskContext } from '../pii/guard';
import { attachProtect } from '../shared/protect-popover';
import { openSettingsAt } from '../shared/contact';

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
  /** Sent with protection switched off. */
  unprotected?: boolean;
  /** The message went out with earlier turns as context in front of it (so the shown text starts after '---'). */
  hadContext?: boolean;
  /** Held back by the leak guard: what still looks personal, per document, for the user to decide on. */
  review?: ReviewItem[];
  answer?: string;
  raw?: string;
  /** Last note from the chat tab about why no answer text is there yet. */
  diag?: { why: string; messages: number; hidden: boolean; at: number };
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
}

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
$<HTMLInputElement>('files').accept = `${SUPPORTED_EXT.join(',')},application/pdf,text/*,image/*`;

let thread: Thread = freshThread('chatgpt');
let archive: Thread[] = [];
let files: File[] = [];
let picked: { id: string; name: string }[] = [];
let docVault: DocVaultState = emptyDocVault();
let busy = false;

const save = () => chrome.storage.session.set({ [THREAD_KEY]: thread, [ARCHIVE_KEY]: archive }).catch(() => {});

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
  let pos = 0;
  for (const m of turn.raw.matchAll(new RegExp(PLACEHOLDER_RE.source, 'g'))) {
    const real = vault.lookup(placeholderId(m[1]))?.value;
    html += esc(turn.raw.slice(pos, m.index));
    html += real ? `<mark title="${esc(m[0])}">${esc(real)}</mark>` : esc(m[0]);
    pos = m.index! + m[0].length;
  }
  return html + esc(turn.raw.slice(pos));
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

async function render() {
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
          ? `<div class="status error"><span class="dot"></span>${esc(t.error ?? 'Something went wrong')}${t.clean != null ? ` <button data-details="${t.id}" title="Open the side panel for this message">details</button>` : ''}</div>`
          : t.status === 'running'
            ? `<div class="status"><span class="dot"></span>${esc(t.step ?? 'cleaning on this device…')}</div>`
            : t.status === 'cleaned'
              ? `<div class="status error"><span class="dot"></span>held back: ${reviewCount(t)} thing${reviewCount(t) === 1 ? '' : 's'} in the cleaned text still look${reviewCount(t) === 1 ? 's' : ''} personal. Nothing was sent.</div>${reviewHtml(t)}`
              : t.unprotected
                ? `<div class="status unprotected"><span class="dot"></span>protection off · sent to ${LABEL[t.site]} unchanged</div>`
                : `<div class="status done"><span class="dot"></span>${t.protectedCount ?? 0} values protected · sent to ${LABEL[t.site]} <button data-show-clean="${t.id}" title="Show exactly what was sent, with placeholders">what ${LABEL[t.site]} saw</button> <button data-details="${t.id}" title="Open the side panel for this message: what was found, per document">details</button></div>`;
      const ai =
        t.answer || t.raw
          ? `<div class="msg ai"><div class="who"><b>${LABEL[t.site]}</b>${t.done ? '' : `<span class="ai-busy" title="${LABEL[t.site]} is still writing"><i></i><i></i><i></i></span> writing`}</div><div class="text">${await answerHtml(t)}</div>${t.done ? `<div class="ai-actions"><button class="btn sm primary" data-copy="${t.id}" title="Copy the answer with your real data filled in">copy with your real data</button><button class="btn sm ghost" data-copy-raw="${t.id}" title="Copy the answer as the AI wrote it, with placeholders">copy as ${LABEL[t.site]} wrote it</button></div>` : ''}</div>`
          : t.status === 'sent'
            ? `<div class="msg ai waiting"><div class="who"><b>${LABEL[t.site]}</b><span class="ai-busy" title="Cleaning is done; ${LABEL[t.site]} is working on the answer"><i></i><i></i><i></i></span> is working on it</div><div class="handoff">limenn is done (cleaned on your device). The wait now is on ${LABEL[t.site]}'s side.</div>${t.diag && Date.now() - t.diag.at < 20000 ? `<div class="text" style="opacity:.7;font-size:12px">${esc(t.diag.why)}${t.diag.hidden ? ' (the chat tab is in the background)' : ''}. <button data-show-chat="${t.site}">show the ${LABEL[t.site]} tab</button></div>` : ''}</div>`
            : '';
      return `<article class="turn" data-id="${t.id}">
        <div class="msg you"><div class="who">you</div><div class="text" title="Click a word to protect it from now on">${t.prompt ? esc(t.prompt) : '<span class="muted">(no message, document only)</span>'}</div>${t.files.length ? `<div class="files">${t.files.map((f) => `<span>${esc(f)}</span>`).join('')}</div>` : ''}</div>
        ${status}
        <pre class="clean" data-clean="${t.id}" title="Click a word that should not have been sent to protect it from now on" hidden>${esc(t.clean ?? '')}</pre>
        ${ai}
      </article>`;
    }),
  );
  $('thread').querySelectorAll('.turn').forEach((n) => n.remove());
  $('thread').insertAdjacentHTML('beforeend', html.join(''));
}

function renderChips() {
  $('chips').hidden = !files.length && !picked.length;
  $('chips').innerHTML =
    picked.map((d) => `<span class="chip">vault · ${esc(d.name)}<button data-unpick="${esc(d.id)}" aria-label="Remove" title="Remove this document from the message">×</button></span>`).join('') +
    files.map((f, i) => `<span class="chip">${esc(f.name)}<button data-file="${i}" aria-label="Remove" title="Remove this file">×</button></span>`).join('');
}

function renderVaultPick() {
  const ready = docVault.docs.filter((d) => d.status === 'ready');
  $('vault-pick').innerHTML = ready.length
    ? ready.map((d) => `<button data-pick="${esc(d.id)}" title="Attach this prepared document (cleaned instantly)" class="${picked.some((p) => p.id === d.id) ? 'on' : ''}"><span>${esc(d.name)}</span><small>${d.entityCount} protected</small></button>`).join('')
    : `<div class="empty">${docVault.folder ? 'No prepared documents yet. Progress is shown in the side panel.' : 'No vault folder linked. Link one in the side panel.'}</div>`;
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
  const unprotected = (await chrome.storage.local.get(ENABLED_KEY))[ENABLED_KEY] === false;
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
      displayPrompt: prompt,
      unprotected,
      input: { prompt: context + prompt, files: jf, vaultDocs: sending.picked },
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

/** Take over what the background reports about a message: cleaned text, whether it went out, or what held it back. */
function applyResult(turn: Turn, job: JobState, hadContext: boolean) {
  const p = job.items.find((i) => i.kind === 'prompt');
  turn.hadContext = hadContext;
  // Show only the new message, not the context block sent along with it.
  turn.clean = p ? (hadContext ? p.clean.slice(p.clean.indexOf('---\n\n') + 5) : p.clean) : '';
  turn.protectedCount = job.items.reduce((a, i) => a + i.entities.length, 0);
  turn.status = job.status === 'sent' ? 'sent' : job.status === 'error' ? 'error' : 'cleaned';
  turn.error = job.error;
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

chrome.runtime.onMessage.addListener((msg) => {
  const turn = thread.turns.find((t) => t.id === (msg.job?.id ?? msg.jobId));
  if (!turn) return false;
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
  if (msg.type === 'limenn:answer-status') {
    if (!turn.answer) {
      turn.diag = { why: msg.why, messages: msg.messages, hidden: msg.hidden, at: Date.now() };
      render();
    }
    return false;
  }
  if (msg.type === 'limenn:answer') {
    turn.answer = msg.text;
    turn.raw = msg.raw;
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
$('new-chat').addEventListener('click', () => {
  archiveCurrent();
  thread = freshThread(thread.site, true);
  save();
  render();
  $('prompt').focus();
});
// Protection on/off: the same setting as the Limenn bar and the side panel.
function setEnabledUi(on: boolean) {
  $<HTMLInputElement>('enabled').checked = on;
  $('enabled-label').textContent = on ? 'protect on' : 'protect off';
  document.body.classList.toggle('off', !on);
  $('off-badge').hidden = on;
  render();
}
chrome.storage.local.get(ENABLED_KEY).then((r) => setEnabledUi(r[ENABLED_KEY] !== false));
chrome.storage.local.onChanged.addListener((c) => c[ENABLED_KEY] && setEnabledUi(c[ENABLED_KEY].newValue !== false));
$<HTMLInputElement>('enabled').addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked;
  chrome.storage.local.set({ [ENABLED_KEY]: on });
  if (!on) toast('Protection is off: messages and files go to the AI unchanged until you switch it back on.', true);
});
$('open-site').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'limenn:workspace:open-site', site: thread.site }));

// ---------- history (this browser session only) ----------

function archiveCurrent() {
  if (!thread.turns.length) return;
  archive = [...archive.filter((t) => t.id !== thread.id), thread].slice(-50);
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const SOURCE: Record<HistoryEntry['source'], string> = { workspace: 'workspace', overlay: 'limenn bar', panel: 'side panel' };

async function renderHistory() {
  const entries = (((await chrome.storage.session.get(HISTORY_KEY))[HISTORY_KEY] ?? []) as HistoryEntry[]).slice().reverse();
  const threadOf = (id: string) => [thread, ...archive].find((t) => t.turns.some((x) => x.id === id));
  $('history-list').innerHTML = entries.length
    ? entries
        .map((e) => {
          const th = e.source === 'workspace' ? threadOf(e.id) : undefined;
          const files = e.files.length ? ` · ${e.files.length} file${e.files.length > 1 ? 's' : ''}` : '';
          return `<li><button ${th ? `data-thread="${th.id}"` : 'disabled'} title="${th ? 'Open this conversation' : 'Asked directly on the site'}">
            <span class="meta"><b>${esc(e.site ?? '')}</b><span>${time(e.at)}</span><span>${SOURCE[e.source]}</span><span>${e.protected} protected${files}</span>${e.status === 'error' ? '<span class="danger">failed</span>' : ''}</span>
            <span class="q">${esc(e.prompt || e.files.join(', ') || '(empty)')}</span></button></li>`;
        })
        .join('')
    : '<li class="empty">Nothing asked yet in this session.</li>';
}

function setHistoryOpen(open: boolean) {
  // History and the side panel (details) take turns: opening one closes the other.
  if (open && panelOpen) closePanel();
  $('history').hidden = !open;
  // Wide windows: the drawer pushes the page aside instead of covering the header.
  document.body.classList.toggle('history-open', open);
  $('history-btn').setAttribute('aria-expanded', String(open));
  if (open) renderHistory();
}
$('history-btn').addEventListener('click', () => setHistoryOpen($('history').hidden === true));
$('history-close').addEventListener('click', () => setHistoryOpen(false));
document.addEventListener('keydown', (e) => e.key === 'Escape' && setHistoryOpen(false));
$('history-list').addEventListener('click', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-thread]')?.dataset.thread;
  const found = archive.find((t) => t.id === id);
  if (!found || id === thread.id) return setHistoryOpen(false);
  // Reopen it: continuing starts fresh chats that receive the conversation so far as cleaned context.
  archiveCurrent();
  thread = { ...found, seenBy: {}, newChat: Object.fromEntries(ALL_SITES.map((s) => [s, true])) };
  archive = archive.filter((t) => t.id !== found.id);
  save();
  render().then(scrollDown);
  setHistoryOpen(false);
});
$('history-clear').addEventListener('click', async () => {
  await chrome.storage.session.remove([HISTORY_KEY, ARCHIVE_KEY]);
  archive = [];
  renderHistory();
  toast('History cleared.');
});
chrome.storage.session.onChanged.addListener((c) => c[HISTORY_KEY] && !$('history').hidden && renderHistory());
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
$<HTMLInputElement>('files').addEventListener('change', (e) => {
  files.push(...((e.target as HTMLInputElement).files ?? []));
  (e.target as HTMLInputElement).value = '';
  renderChips();
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  const dropped = [...(e.dataTransfer?.files ?? [])];
  // A Word/Excel/PowerPoint file with this conversation's placeholders is the AI's work coming back: restore it.
  const vault = await loadVault();
  const lookup = (id: string) => vault.lookup(id);
  const toRestore: File[] = [];
  for (const f of dropped) {
    if (isOfficeFile(f.name) && (await hasKnownPlaceholders(f.name, new Uint8Array(await f.arrayBuffer()), lookup).catch(() => false))) toRestore.push(f);
    else files.push(f);
  }
  renderChips();
  if (toRestore.length) await restoreFiles(toRestore);
});

// ---------- files the AI made: put the real values back ----------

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

$<HTMLInputElement>('restore-files').accept = OFFICE_EXT.join(',');
$('restore').addEventListener('click', () => $('restore-files').click());
$<HTMLInputElement>('restore-files').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const list = [...(input.files ?? [])];
  input.value = '';
  await restoreFiles(list);
});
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
// Click a word in your message (or in what the AI saw) to protect it, or everything shaped like it, from now on.
attachProtect($('thread'), {
  selector: '.msg.you .text, pre.clean',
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
  setHistoryOpen(false);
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
    const text = el.dataset.copy ? await restoredText(turn) : (turn.raw ?? turn.answer ?? '');
    await navigator.clipboard.writeText(text);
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
chrome.storage.session.get([THREAD_KEY, ARCHIVE_KEY]).then((r) => {
  const saved = r[THREAD_KEY] as Thread | undefined;
  if (saved?.id) thread = saved; // threads from before history existed are dropped
  archive = (r[ARCHIVE_KEY] as Thread[] | undefined) ?? [];
  // A turn that was still running when the tab was closed won't finish.
  thread.turns.forEach((t) => t.status === 'running' && Object.assign(t, { status: 'error', error: 'Interrupted' }));
  render();
});
$('prompt').focus();

// The document vault is a beta feature: its button shows only when switched on in Settings.
const showVaultButton = (on: boolean) => {
  $('vault').hidden = !on;
  if (!on) $('vault-pick').hidden = true;
};
loadSettings().then((s) => showVaultButton(s.docVault));
chrome.storage.local.onChanged.addListener((c) => c[SETTINGS_KEY] && showVaultButton(!!(c[SETTINGS_KEY].newValue as Settings | undefined)?.docVault));

// Footer: license and feedback open the matching section in settings.
for (const [id, section] of [['ws-license', 'license'], ['ws-feedback', 'feedback']] as const) {
  document.getElementById(id)?.addEventListener('click', (e) => {
    e.preventDefault();
    openSettingsAt(section);
  });
}
