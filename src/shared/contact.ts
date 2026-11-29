// Contact, feedback and license links. limenn makes no network requests of its own, so feedback is never sent
// from here: these build a pre-filled e-mail (mailto:) or GitHub issue URL that the user's own mail app or browser
// opens, and the user decides whether to send it. Nothing is attached automatically except what the user sees.
import { IS_FIREFOX, IS_MAC_APP } from './platform';

export const CONTACT_EMAIL = 'julius@limenn.io';
export const REPO_URL = 'https://github.com/jatlantic/Limenn';
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

export type FeedbackKind = 'bug' | 'missed' | 'idea' | 'other';

export const FEEDBACK_KINDS: Record<FeedbackKind, string> = {
  bug: 'Something doesn’t work',
  missed: 'Personal data was missed or wrongly replaced',
  idea: 'Idea or wish',
  other: 'Other',
};

/** mailto: bodies longer than this get cut by some mail apps. */
export const MAX_FEEDBACK = 1500;

export function buildInfo(): string {
  const v = chrome.runtime.getManifest().version;
  const build = IS_MAC_APP ? 'Mac app' : IS_FIREFOX ? 'Firefox' : 'Chrome';
  return `limenn ${v} · ${build} · ${navigator.platform || 'unknown platform'}`;
}

function body(message: string, includeInfo: boolean): string {
  const text = message.trim().slice(0, MAX_FEEDBACK);
  return includeInfo ? `${text}\n\n---\n${buildInfo()}` : text;
}

export function feedbackMailto(kind: FeedbackKind, message: string, includeInfo: boolean): string {
  const subject = `limenn feedback: ${FEEDBACK_KINDS[kind]}`;
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body(message, includeInfo))}`;
}

export function feedbackIssueUrl(kind: FeedbackKind, message: string, includeInfo: boolean): string {
  const title = `${FEEDBACK_KINDS[kind]}: ${message.trim().split('\n')[0].slice(0, 80)}`;
  const label = kind === 'bug' || kind === 'missed' ? 'bug' : kind === 'idea' ? 'enhancement' : '';
  const q = new URLSearchParams({ title, body: body(message, includeInfo) });
  if (label) q.set('labels', label);
  return `${REPO_URL}/issues/new?${q}`;
}

export function licenseMailto(): string {
  const subject = 'limenn commercial license';
  const text = 'Hello,\n\nWe would like to use limenn commercially.\n\nOrganisation:\nNumber of users:\nBrowser / Mac app:\n\n';
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
}

/** Ask the settings page to scroll to a section (works when it is opened now or already open, also in the Mac app). */
export const OPEN_SECTION_KEY = 'openSection';
export async function openSettingsAt(section: 'feedback' | 'license'): Promise<void> {
  await chrome.storage.session.set({ [OPEN_SECTION_KEY]: section });
  await chrome.runtime.openOptionsPage();
}
