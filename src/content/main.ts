// Runs on the supported chat sites (claude.ai, chatgpt.com). Three jobs:
//  1. Show the Limenn bar (overlay.ts) where the user types privately.
//  2. Put the cleaned prompt + redacted files into the site's composer and send.
//  3. Restore placeholders like [PERSON-1] in the rendered conversation with the real values (display only).
// All site-specific DOM knowledge lives in the adapters (./adapters) so it is easy to fix when a site changes.
import { joinSplitValues } from './split';
import { type ContentRequest, type ContentResponse, VAULT_KEY } from '../shared/messages';
import { composeMessage } from '../shared/compose';
import type { JobState } from '../shared/jobs';
import { PLACEHOLDER_RE, placeholderId, type VaultData } from '../pii/vault';
import { pickAdapter } from './adapters';
import { mountOverlay } from './overlay';
import { type ANode, captureTree, treePlain } from '../shared/answer-format';

const FORMULA = '.katex, mjx-container, math';
import { b64, fetchOutput, findOutputs, outputSelector } from './outputs';
import { IS_MAC_APP } from '../shared/platform';

const found = pickAdapter(location.href);
if (!found) throw new Error(`Limenn: no adapter for ${location.host}`);
const site = found;
const SELECTORS = site.selectors;

const q = <T extends Element>(list: string[], root: ParentNode = document): T | null => {
  for (const s of list) {
    const el = root.querySelector<T>(s);
    if (el) return el;
  }
  return null;
};
const qAll = (list: string[]): Element[] => {
  for (const s of list) {
    const els = [...document.querySelectorAll(s)];
    if (els.length) return els;
  }
  return [];
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(fn: () => T | null | undefined | false, timeout = 15000, every = 150): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`Timed out waiting for ${location.host}`);
    await wait(every);
  }
}

// ---------- Composer ----------

// A composer is either a rich-text editor (contenteditable, e.g. ProseMirror) or a plain <textarea>.
const composerText = (el: HTMLElement | null) => (el instanceof HTMLTextAreaElement ? el.value : el?.textContent) ?? '';

/** Set a textarea's value the way typing would, so React-controlled inputs pick it up. */
function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Empty the composer, and make sure it really is empty: execCommand does nothing in an editor that has no focus (a
 * background tab), and text added on top of a leftover draft went out twice (the note before and after the prompt).
 */
async function clearComposer(el: HTMLElement) {
  el.focus();
  if (!composerText(el).trim()) return;
  if (el instanceof HTMLTextAreaElement) return setTextareaValue(el, '');
  document.execCommand('selectAll');
  document.execCommand('delete');
  if (!composerText(el).trim()) return;
  // Select the editor's contents ourselves and ask the editor to delete them, the way a keypress would.
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  el.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }));
  document.execCommand('delete');
  await wait(100);
  if (composerText(el).trim()) throw new Error(`Could not empty the ${site.label} message box. Please clear it once by hand and send again.`);
}

function insertText(el: HTMLElement, text: string) {
  el.focus();
  if (el instanceof HTMLTextAreaElement) return setTextareaValue(el, el.value + text);
  // ProseMirror handles paste natively: keeps newlines and lets Claude turn long text into an attachment.
  const dt = new DataTransfer();
  dt.setData('text/plain', text);
  const handled = !el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  if (!handled) document.execCommand('insertText', false, text);
}

/** claude.ai keeps drafts (incl. attachments) — remove anything that didn't come through Limenn. */
async function clearAttachments() {
  for (let i = 0; i < 20; i++) {
    const btn = document.querySelector<HTMLButtonElement>(SELECTORS.attachmentRemove);
    if (!btn) return;
    btn.click();
    await wait(150);
  }
}

async function attachFiles(files: File[]) {
  if (!files.length) return;
  const before = document.querySelectorAll(SELECTORS.attachmentThumb).length;
  const dt = new DataTransfer();
  files.forEach((f) => dt.items.add(f));
  const input = q<HTMLInputElement>(SELECTORS.fileInput);
  if (input) {
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    // Fallback: simulate dropping the files onto the composer.
    const target = q<HTMLElement>(SELECTORS.composer) ?? document.body;
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }
  }
  // Thumbnail markup differs per site; the file names showing up near the composer count as well.
  const composerArea = () => (q<HTMLElement>(SELECTORS.composer)?.closest('form, fieldset') as HTMLElement | null)?.innerText ?? '';
  await waitFor(
    () => document.querySelectorAll(SELECTORS.attachmentThumb).length >= before + files.length || files.every((f) => composerArea().includes(f.name)),
    8000,
  ).catch(() => {
    throw new Error(`${site.label} did not accept the attachment`);
  });
}

/**
 * The chat site's own visible error, if any: a limit banner, toast or alert ("You've reached your limit for file
 * uploads"). Shown in place of our generic message, so the user knows why it did not go out.
 */
const ERROR_WORDS = /limit|reached|exceeded|too many|upgrade|try again|unable to|couldn['’]t|could not|failed|not available|something went wrong|error/i;
function siteError(): string | null {
  const own = (el: Element) => el.closest('#limenn-bar-host');
  const visible = (el: HTMLElement) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const pick = (els: Iterable<HTMLElement>) => {
    for (const el of els) {
      if (own(el) || !visible(el)) continue;
      const t = el.innerText?.replace(/\s+/g, ' ').trim();
      if (t && t.length >= 12 && t.length <= 300 && ERROR_WORDS.test(t)) return t;
    }
    return null;
  };
  // 1. Alerts and toasts anywhere on the page.
  const alerts = pick(document.querySelectorAll<HTMLElement>('[role="alert"], [role="status"], [aria-live="assertive"], [data-testid*="toast" i], [class*="toast" i], [class*="banner" i]'));
  if (alerts) return alerts;
  // 2. Messages shown right around the composer (where ChatGPT and Claude put limit notices).
  const box = q<HTMLElement>(SELECTORS.composer)?.closest('form, footer, [class*="composer" i]')?.parentElement;
  return box ? pick(box.querySelectorAll<HTMLElement>('div, p, span')) : null;
}
const withSiteError = (msg: string) => {
  const err = siteError();
  return err ? `${site.label} says: “${err}”` : msg;
};

async function pressSend(timeout = 60000) {
  // An upload only finishes while the tab is shown; the workspace brings this tab forward before a send with documents.
  const btn = await waitFor(() => {
    const b = q<HTMLButtonElement>(SELECTORS.sendButton);
    return b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' ? b : null;
  }, timeout).catch(() => {
    throw Object.assign(new Error(withSiteError('The send button stayed disabled (the upload may not have finished).')), { name: 'SendUnavailable' });
  });
  await wait(250);
  const users = () => document.querySelectorAll(SELECTORS.userMessage).length;
  const answers = () => qAll(SELECTORS.assistantMessage).length;
  const before = { users: users(), answers: answers(), url: location.href };
  btn.click();
  // Confirm: the composer empties once the site has taken the message.
  await waitFor(() => !composerText(q<HTMLElement>(SELECTORS.composer)).trim(), 10000).catch(() => {
    throw new Error(withSiteError(`${site.label} did not accept the message`));
  });
  // An empty composer alone is not proof: a sign-in wall empties it too (ChatGPT logged out, 2026-12). The message
  // went out when it shows in the conversation, an answer starts, or the page moved to the new conversation.
  await waitFor(() => users() > before.users || answers() > before.answers || location.href !== before.url, 15000).catch(() => {
    throw new Error(withSiteError(`${site.label} did not take the message. Are you signed in? Open the ${site.label} tab to check`));
  });
}

const PENDING_KEY = 'limenn.pendingAnswer';
const WATCH_MS = 10 * 60_000;
/** An answer is complete when the site stopped streaming and the text has been unchanged this long. */
const SETTLE_MS = 1500;

/**
 * After sending: follow the assistant's reply and report it (restored) to the side panel while it streams.
 * The watch is remembered in sessionStorage, because some sites (Grok) reload the page when a new chat gets
 * its own URL, which restarts this script mid-answer; on start, resumePendingAnswer() picks it up again.
 */
function watchAnswer(jobId: string, resume?: { before: number; t0: number }) {
  const before = resume?.before ?? qAll(SELECTORS.assistantMessage).length;
  const started = resume?.t0 ?? Date.now();
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ jobId, before, t0: started }));
  } catch {}
  let last = '';
  let lastRaw = '';
  let lastChange = Date.now();
  let lastDone = false;
  let timer: number | undefined;
  let finished = false;
  let fallback = { text: '', since: Date.now() };
  let lastBeat = 0;
  /** Tells the workspace why nothing is showing (it shows this after a while), and whether this tab is hidden. */
  const heartbeat = (messages: number, chars: number, why: string) => {
    if (Date.now() - lastBeat < 4000) return;
    lastBeat = Date.now();
    chrome.runtime.sendMessage({ type: 'limenn:answer-status', jobId, why, messages, before, chars, hidden: document.hidden, siteError: siteError() }).catch(() => {});
  };
  overlay?.aiState(jobId, 'waiting');
  /** Files the AI attached to this answer (PDF, Word…): the workspace lists them under it with a Rehydrate button. */
  let lastOutputs = '';
  const sendOutputs = (el: HTMLElement | undefined) => {
    if (!el) return;
    const row = el.closest('[data-testid="transcript-row"], [data-testid^="conversation-turn"], article') ?? el;
    const files = findOutputs(outputSelector(site.selectors.outputDownload), row).map(({ key, label, format, seen }) => ({ key, label, format, seen }));
    const k = JSON.stringify(files);
    if (k === lastOutputs) return;
    lastOutputs = k;
    chrome.runtime.sendMessage({ type: 'limenn:answer-outputs', jobId, files }).catch(() => {});
  };
  const lastMsg = () => qAll(SELECTORS.assistantMessage).slice(-1)[0] as HTMLElement | undefined;
  const finish = () => {
    finished = true;
    // File cards often appear just after the text: look again a little later.
    for (const ms of [1500, 5000, 15000]) setTimeout(() => sendOutputs(lastMsg()), ms);
    overlay?.aiState(jobId, 'done');
    obs.disconnect();
    clearInterval(poll);
    clearTimeout(timer);
    try {
      sessionStorage.removeItem(PENDING_KEY);
    } catch {}
  };
  const report = async () => {
    // The vault may still be loading right after a page reload; without it the placeholders could not be mapped back.
    await vaultReady.catch(() => {});
    if (finished) return;
    if (Date.now() - started > WATCH_MS) {
      // Give up, but don't leave the workspace on "writing…" forever.
      if (last && !lastDone) chrome.runtime.sendMessage({ type: 'limenn:answer', jobId, text: last, raw: lastRaw, done: true }).catch(() => {});
      return finish();
    }
    const msgs = qAll(SELECTORS.assistantMessage);
    if (msgs.length <= before) return heartbeat(msgs.length, 0, 'no answer bubble yet');
    const el = msgs[msgs.length - 1] as HTMLElement;
    let body = answerText(el);
    if (!body && !site.isStreaming(el)) {
      // The site's markup may have changed so the answer body is not recognised: once the message has stopped
      // changing, fall back to all of its text rather than showing nothing.
      const all = el.innerText.trim();
      if (all !== fallback.text) fallback = { text: all, since: Date.now() };
      if (all && Date.now() - fallback.since >= 3000) body = all;
    }
    const rawText = unrestoreString(body);
    const text = restoreString(rawText);
    if (!text) return heartbeat(msgs.length, el.innerText.length, 'answer bubble found, no text yet');
    if (text !== last) lastChange = Date.now();
    // A site's "still writing" signal can be missed (Grok has no stable one), which used to end the watch after the
    // first chunk. So an answer only counts as complete once it has also stopped changing for a moment.
    const done = !site.isStreaming(el) && Date.now() - lastChange >= SETTLE_MS;
    if (text === last && done === lastDone) return;
    last = text;
    lastRaw = rawText;
    lastDone = done;
    if (!done) overlay?.aiState(jobId, 'writing');
    chrome.runtime.sendMessage({ type: 'limenn:answer', jobId, text, raw: rawText, blocks: answerBlocks(el), done }).catch(() => {});
    sendOutputs(el);
    if (done) finish();
  };
  const obs = new MutationObserver(() => {
    clearTimeout(timer);
    timer = window.setTimeout(report, 300);
  });
  obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-is-streaming'] });
  // Safety net: background tabs throttle timers and some sites update text without a mutation we see, and the
  // "settled" check needs a tick even when nothing changes any more.
  const poll = window.setInterval(report, 1500);
  // The answer may already be complete (fast reply, or after a reload), so no further mutation would trigger a report.
  timer = window.setTimeout(report, 800);
}

function resumePendingAnswer() {
  try {
    const p = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as { jobId: string; before: number; t0: number } | null;
    if (p && Date.now() - p.t0 < WATCH_MS) watchAnswer(p.jobId, p);
    else sessionStorage.removeItem(PENDING_KEY);
  } catch {}
}

/**
 * Delivery failed, but the cleaned message is still in the composer: when the user sends it by hand in this tab,
 * report it as sent and follow the answer, so it still shows up in the workspace.
 */
let stopManualWatch = () => {};
function watchManualSend(jobId: string) {
  stopManualWatch();
  const users = () => document.querySelectorAll(SELECTORS.userMessage).length;
  const before = users();
  const answersBefore = qAll(SELECTORS.assistantMessage).length;
  const t0 = Date.now();
  const timer = window.setInterval(() => {
    if (Date.now() - t0 > WATCH_MS) return stopManualWatch();
    if (users() <= before) return;
    stopManualWatch();
    chrome.runtime.sendMessage({ type: 'limenn:status', jobId, status: 'sent' }).catch(() => {});
    watchAnswer(jobId, { before: answersBefore, t0: Date.now() });
  }, 1000);
  stopManualWatch = () => clearInterval(timer);
}

async function deliver(job: JobState, send: boolean) {
  stopManualWatch();
  const { text, files } = composeMessage(job);
  const composer = await waitFor(() => q<HTMLElement>(SELECTORS.composer), 8000);
  await clearComposer(composer);
  await clearAttachments();
  let message = text;
  let attached = false;
  try {
    await attachFiles(files.map((f) => new File([f.b64 ? (Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)) as BlobPart) : f.content], f.name, { type: f.mime })));
    attached = files.length > 0;
  } catch {
    // Uploads need an account on some sites (ChatGPT logged out): put the cleaned documents into the message instead.
    await clearAttachments();
    message = composeMessage(job, { inline: true }).text;
  }
  insertText(composer, message);
  if (send) {
    // Count answers before sending: some sites (Grok) show the new answer's bubble right away.
    const before = qAll(SELECTORS.assistantMessage).length;
    try {
      try {
        await pressSend(attached ? 20000 : 30000);
      } catch (e) {
        // The upload never completed: send the cleaned documents inside the message instead of giving up.
        if (!attached || (e as Error).name !== 'SendUnavailable') throw e;
        await clearAttachments();
        if (document.querySelector(SELECTORS.attachmentThumb)) throw e;
        await clearComposer(composer);
        insertText(composer, composeMessage(job, { inline: true }).text);
        await pressSend(30000);
      }
    } catch (e) {
      // The cleaned message stays in the box: if the user sends it by hand, the answer still reaches the workspace.
      watchManualSend(job.id);
      throw e;
    }
    watchAnswer(job.id, { before, t0: Date.now() });
  }
}

/** The visible answer text (without the screen-reader heading and the thinking summary). */
const answerBodies = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(SELECTORS.answerBody)].filter((b) => !b.parentElement?.closest(SELECTORS.answerBody));

/** The answer's structure (lists, headings, tables…) with placeholders in its text, for the workspace to rebuild. */
function answerBlocks(el: HTMLElement): ANode[] {
  return answerBodies(el).flatMap((b) => captureTree(b, unrestoreString));
}

function answerText(el: HTMLElement): string {
  const bodies = answerBodies(el);
  // No markdown body yet = the model is still thinking; report nothing instead of the thinking summary.
  // A drawn formula reads as garbage (every symbol twice): answers with formulas give them as LaTeX instead.
  return bodies.map((b) => (b.querySelector(FORMULA) ? treePlain(captureTree(b)) : b.innerText)).join('\n\n').trim();
}

function lastAnswer(): ContentResponse {
  const msgs = qAll(SELECTORS.assistantMessage);
  const last = msgs[msgs.length - 1] as HTMLElement | undefined;
  if (!last) return { ok: false, error: `No ${site.label} answer found on this page.` };
  return { ok: true, text: restoreString(answerText(last)) };
}

// ---------- Restoring placeholders ----------

let vault: VaultData | null = null;

/** Map restored values in a text back to placeholders (the DOM may already show real values). */
function unrestoreString(s: string): string {
  if (!vault) return s;
  const entries = Object.entries(vault.byPlaceholder).sort((a, b) => b[1].value.length - a[1].value.length);
  let out = s;
  for (const [id, v] of entries) {
    if (v.value.length < 3) continue;
    out = out.split(v.value).join(`[${id}]`);
  }
  return out;
}

const restoreString = (s: string) =>
  vault ? s.replace(PLACEHOLDER_RE, (m, id) => vault!.byPlaceholder[placeholderId(id)]?.value ?? m) : s;

const hasHighlights = 'Highlight' in window && !!CSS.highlights;
const highlight = hasHighlights ? new Highlight() : null;
/** Placeholders in the user's own messages: shown as-is (that is what Claude received), marked as protected. */
const protectedMark = hasHighlights ? new Highlight() : null;
if (highlight) CSS.highlights.set('limenn-restored', highlight);
if (protectedMark) CSS.highlights.set('limenn-protected', protectedMark);

/** Restored answer text nodes, so the user can flip between Claude's raw answer and the restored one. */
const restoredNodes = new Map<Text, { raw: string; restored: string; ranges: [number, number][] }>();
let showRaw = false;

function markPlaceholders(node: Text) {
  if (!protectedMark || !vault || !node.nodeValue) return;
  for (const m of node.nodeValue.matchAll(PLACEHOLDER_RE)) {
    if (!vault.byPlaceholder[placeholderId(m[1])]) continue;
    const r = new Range();
    r.setStart(node, m.index!);
    r.setEnd(node, m.index! + m[0].length);
    protectedMark.add(r);
  }
}

function addRestoredHighlights(node: Text, ranges: [number, number][]) {
  if (!highlight) return;
  for (const [s, e] of ranges) {
    const r = new Range();
    r.setStart(node, s);
    r.setEnd(node, e);
    highlight.add(r);
  }
}

/** Flip all restored answers between "as Claude wrote it" (placeholders) and "restored" (real values). */
function setRaw(on: boolean) {
  showRaw = on;
  highlight?.clear();
  protectedMark?.clear();
  for (const [node, v] of restoredNodes) {
    if (!node.isConnected) {
      restoredNodes.delete(node);
      continue;
    }
    node.nodeValue = on ? v.raw : v.restored;
  }
  // Re-mark: placeholders everywhere in raw mode, restored values otherwise (user messages always show placeholders).
  restoreTree(document.body);
  if (!on) for (const [node, v] of restoredNodes) addRestoredHighlights(node, v.ranges);
}

/**
 * Only nodeValue is changed (no elements inserted) so React's reconciliation on claude.ai keeps working;
 * the CSS Custom Highlight API marks restored values without touching the DOM structure.
 */
function restoreNode(node: Text) {
  if (!vault || !node.nodeValue || !node.nodeValue.includes('[')) return;
  const parent = node.parentElement;
  if (!parent || parent.closest('[contenteditable="true"], textarea, script, style')) return;
  if (parent.closest(SELECTORS.userMessage) || showRaw) {
    // The user's own message stays as sent (and so does the answer in "show what Claude wrote" mode):
    // placeholders are only marked.
    markPlaceholders(node);
    return;
  }
  // Note: don't call .test() on the global regex first — matchAll would continue from its lastIndex
  // and silently skip the first placeholder in the node.
  PLACEHOLDER_RE.lastIndex = 0;
  const raw = node.nodeValue;
  let out = '';
  let pos = 0;
  const ranges: [number, number][] = [];
  for (const m of raw.matchAll(PLACEHOLDER_RE)) {
    const entry = vault.byPlaceholder[placeholderId(m[1])];
    if (!entry) continue;
    out += raw.slice(pos, m.index);
    ranges.push([out.length, out.length + entry.value.length]);
    out += entry.value;
    pos = m.index! + m[0].length;
  }
  if (!ranges.length) return;
  out += raw.slice(pos);
  restoredNodes.set(node, { raw, restored: out, ranges });
  node.nodeValue = out;
  addRestoredHighlights(node, ranges);
}

/** Elements that hold one run of text: a placeholder never spans two of them. */
const TEXT_BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, dt, dd, figcaption, summary';

/**
 * claude.ai writes a streaming answer in pieces, so "[DATE-" and "1]" can end up in two neighbouring text nodes
 * (tables especially). Each placeholder that crosses node borders is moved whole into the node where it starts —
 * nodeValue only, no elements added or removed, so React keeps working — and restoreNode then sees it in one piece.
 */
function joinSplitPlaceholders(block: Element) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const values = joinSplitValues(nodes.map((n) => n.nodeValue ?? ''));
  if (!values) return;
  nodes.forEach((n, i) => {
    if (n.nodeValue !== values[i]) n.nodeValue = values[i];
  });
}

/** Join split placeholders in the text blocks touched by a change, then restore their text nodes. */
function restoreBlocks(blocks: Set<Element>) {
  for (const b of blocks) {
    // Never the chat's own input box: its editor keeps its own model of the text.
    if (!b.isConnected || b.closest('[contenteditable="true"], textarea')) continue;
    joinSplitPlaceholders(b);
    restoreTree(b);
  }
}

const blockOf = (n: Node) => (n.nodeType === Node.TEXT_NODE ? n.parentElement : (n as Element))?.closest?.(TEXT_BLOCK) ?? null;

function restoreTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return restoreNode(root as Text);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  while ((n = walker.nextNode())) restoreNode(n as Text);
}

const observer = new MutationObserver((mutations) => {
  if (!vault) return;
  // Text that may hold part of a placeholder: its block is checked as a whole (once per batch).
  const blocks = new Set<Element>();
  const note = (n: Node) => {
    const t = n.nodeType === Node.TEXT_NODE ? n.nodeValue ?? '' : (n as Element).textContent ?? '';
    if (!/[[\]]/.test(t)) return;
    const b = blockOf(n);
    if (b) blocks.add(b);
  };
  for (const m of mutations) {
    if (m.type === 'characterData') {
      restoreNode(m.target as Text);
      note(m.target);
    } else
      m.addedNodes.forEach((n) => {
        restoreTree(n);
        note(n);
      });
  }
  if (blocks.size) restoreBlocks(blocks);
});

let vaultReady: Promise<void> = Promise.resolve();
async function loadVault() {
  // Firefox does not expose storage.session to content scripts at all, so even reaching for it can throw.
  const s = await Promise.resolve()
    .then(() => chrome.storage.session.get(VAULT_KEY))
    .catch(() => ({}) as Record<string, unknown>);
  const l = await chrome.storage.local.get(VAULT_KEY).catch(() => ({}) as Record<string, unknown>);
  let stored = ((s as Record<string, unknown>)[VAULT_KEY] ?? l[VAULT_KEY] ?? null) as VaultData | null;
  // Firefox keeps storage.session away from content scripts: the background page hands over the session vault.
  if (!stored) stored = (await chrome.runtime.sendMessage({ type: 'limenn:vault:get' }).catch(() => undefined))?.vault ?? null;
  vault = stored;
  if (vault) {
    restoreBlocks(new Set(document.querySelectorAll(TEXT_BLOCK)));
    restoreTree(document.body);
  }
}

// In the Mac app the chat view never gets the placeholder vault: answers are restored in limenn's own workspace,
// so the site can't read the real values from its page. Only delivering and following the answer run there.
if (!IS_MAC_APP) {
  chrome.storage.onChanged.addListener((changes) => {
    if (changes[VAULT_KEY]) loadVault();
  });
  vaultReady = loadVault().catch(() => {});
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}

// ---------- Limenn bar + messaging ----------

const overlay = IS_MAC_APP
  ? null
  : mountOverlay(
      site,
      deliver,
      async (jobId: string) => {
        const before = qAll(SELECTORS.assistantMessage).length;
        await pressSend();
        watchAnswer(jobId, { before, t0: Date.now() });
      },
      setRaw,
    );

resumePendingAnswer();

chrome.runtime.onMessage.addListener((msg: ContentRequest | { type: 'limenn:job'; job: JobState }, sender, sendResponse: (r: ContentResponse) => void) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (msg.type === 'limenn:job') {
    overlay?.onJob(msg.job);
    return false;
  }
  if ((msg as { type: string }).type === 'limenn:vault-changed') {
    vaultReady = loadVault().catch(() => {});
    return false;
  }
  if (msg.type === 'limenn:raw') {
    setRaw(msg.on);
    overlay?.syncRaw(msg.on);
    return false;
  }
  if ((msg as { type: string }).type === 'limenn:fetch-output') {
    // From the workspace: hand over a file the AI made, as the site gives it (placeholders only). The real values
    // are filled in by limenn's own pages, never in the chat page.
    fetchOutput(outputSelector(site.selectors.outputDownload), (msg as unknown as { key: string }).key).then(
      ({ name, bytes }) => sendResponse({ ok: true, name, b64: b64(bytes) } as unknown as ContentResponse),
      (e: Error) => sendResponse({ ok: false, error: e.message } as unknown as ContentResponse),
    );
    return true;
  }
  if ((msg as { type: string }).type === 'limenn:deliver') {
    // From the Limenn workspace tab: put the cleaned message in, send it, follow the answer.
    deliver((msg as unknown as { job: JobState }).job, true).then(
      () => sendResponse({ ok: true }),
      (e: Error) => sendResponse({ ok: false, error: e.message }),
    );
    return true;
  }
  if ((msg as { type: string }).type === 'limenn:show-bar') {
    overlay?.show();
    return false;
  }
  if (msg.type === 'limenn:ping') sendResponse({ ok: true });
  else if (msg.type === 'limenn:lastAnswer') sendResponse(lastAnswer());
  return false;
});

// ---------- chat title (the workspace names its chats like the site does) ----------
{
  let last = '';
  const report = () => {
    const t = document.title.replace(/\s*[-–|]\s*(?:Claude|ChatGPT|Grok)\s*$/i, '').trim();
    // The site's own name or slogan ("ChatGPT: Chat, Work, Create & Code with AI") on its start page is not a chat title.
    if (!t || t === last || location.pathname === '/' || /^(?:Claude|ChatGPT|Grok|New chat|Neuer Chat)$/i.test(t) || /^(?:Claude|ChatGPT|Grok)\s*[:|–-]/i.test(t)) return;
    last = t;
    chrome.runtime.sendMessage({ type: 'limenn:chat-title', title: t }).catch(() => {});
  };
  new MutationObserver(report).observe(document.head ?? document.documentElement, { childList: true, subtree: true, characterData: true });
  setTimeout(report, 1500);
}
