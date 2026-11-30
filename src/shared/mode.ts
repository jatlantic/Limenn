// The protection mode, shared by the limenn bar, the workspace and the side panel:
//   off     → messages and files go to the AI unchanged                         (left, open lock)
//   protect → cleaned on this computer and sent right away                    (middle, lock: the default)
//   review  → protect, and also show you what the AI will see before sending  (right, shield: strongest)
// Stored as ENABLED_KEY (false = off) plus REVIEW_KEY, so every open tab follows a change at once.
import { ICON } from './icons';
import { ENABLED_KEY } from './messages';

export type Mode = 'off' | 'review' | 'protect';
export const REVIEW_KEY = 'limenn.review';

const MODES: { mode: Mode; icon: string; label: string; title: string }[] = [
  { mode: 'off', icon: ICON.lockOpen, label: 'Off', title: 'Protection off: messages and files go to the AI unchanged' },
  { mode: 'protect', icon: ICON.lock, label: 'Protect', title: 'Clean on this computer and send right away (default)' },
  { mode: 'review', icon: ICON.shield, label: 'Protect + review', title: 'Clean on this computer, then show you what the AI will see before it is sent' },
];

/** The 3-position switch (open lock · lock · shield = off · protect · protect + review), same in the bar and the workspace. */
export const modeSwitchHtml = () =>
  `<div class="mode" role="radiogroup" aria-label="Protection">${MODES.map((m) => `<button type="button" role="radio" data-mode="${m.mode}" aria-checked="false" aria-label="${m.label}" title="${m.label}: ${m.title}">${m.icon}</button>`).join('')}<span class="mode-label" aria-hidden="true"></span></div>`;

/** Label of the send button for a mode. */
export const sendLabel = (m: Mode) => (m === 'off' ? 'Send unprotected' : 'Send safely');

export async function readMode(): Promise<Mode> {
  const r = await chrome.storage.local.get([ENABLED_KEY, REVIEW_KEY]);
  return r[ENABLED_KEY] === false ? 'off' : r[REVIEW_KEY] === true ? 'review' : 'protect';
}

export const writeMode = (m: Mode) => chrome.storage.local.set((m === 'off' ? { [ENABLED_KEY]: false } : { [ENABLED_KEY]: true, [REVIEW_KEY]: m === 'review' }) as Record<string, boolean>);

/** Wire a switch made by modeSwitchHtml(): shows the stored mode, follows changes from other tabs, saves clicks. */
export function bindModeSwitch(el: HTMLElement, onMode: (m: Mode) => void) {
  const show = (m: Mode) => {
    el.dataset.mode = m;
    el.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
    el.querySelector('.mode-label')!.textContent = MODES.find((x) => x.mode === m)!.label;
    onMode(m);
  };
  readMode().then(show);
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && (c[ENABLED_KEY] || c[REVIEW_KEY])) readMode().then(show);
  });
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-mode]');
    if (b) writeMode(b.dataset.mode as Mode);
  });
}
