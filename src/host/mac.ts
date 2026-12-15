// Mac-only services for the shared pages: the linked document folder and on-device OCR (Apple Vision).
// Only meaningful when IS_MAC_APP (src/shared/platform.ts); the native side checks every argument again.
import type { MacFileEntry, MacFolderStatus } from './mac-types';

type Call = <T = unknown>(op: string, args?: Record<string, unknown>) => Promise<T>;

function macCall<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const call = (globalThis as unknown as { __limennCall?: Call }).__limennCall;
  if (!call) return Promise.reject(new Error('Not running in the limenn Mac app.'));
  return call<T>(op, args);
}

export const bytesToB64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Project folders. Without `project`, file operations use the only project (older callers). */
export const macFolder = {
  /** Shows the native folder picker: adds a project, or picks a moved one again. Null when the user cancels. */
  pick: (project?: string) => macCall<MacFolderStatus | null>('fs.pick', project ? { project } : {}),
  status: () => macCall<MacFolderStatus>('fs.status'),
  /** Removes one project, or all without an id. */
  unlink: (project?: string) => macCall<void>('fs.unlink', project ? { project } : {}),
  list: (project?: string) => macCall<MacFileEntry[]>('fs.list', { project }),
  read: async (path: string, project?: string) => b64ToBytes(await macCall<string>('fs.read', { path, project })),
  readCache: (name: string, project?: string) => macCall<string | null>('fs.readCache', { name, project }),
  writeCache: (name: string, data: string, project?: string) => macCall<void>('fs.writeCache', { name, data, project }),
  removeCache: (name: string, project?: string) => macCall<void>('fs.removeCache', { name, project }),
  writePrepared: (path: string, text: string, project?: string) => macCall<void>('fs.writePrepared', { path, text, project }),
  removePrepared: (path: string, project?: string) => macCall<void>('fs.removePrepared', { path, project }),
};

/** Text recognition with Apple's Vision framework (German, French, Italian, English), on this Mac. */
export const macOcr = (image: Uint8Array) => macCall<string>('ocr', { image: bytesToB64(image) });

/** Admin tools of the signed-in organisation (settings page only; the server checks the admin role). */
export interface MacOrgMembers {
  /** The organisation's standard policy (JSON object as text). */
  standard: string;
  members: { id: string; email: string; role: 'admin' | 'user'; policy: string | null }[];
}
export const macAccount = {
  members: () => macCall<MacOrgMembers>('account.members'),
  /** `user` null = the organisation's standard. */
  setPolicy: (user: string | null, settings: object) => macCall<void>('account.setPolicy', { user, settings: JSON.stringify(settings) }),
};

/** One chat in the app's sidebar (workspace page only). */
export interface MacChat {
  id: string;
  title: string;
  meta: string;
  current: boolean;
  started: boolean;
}
/** The app's own window: the workspace lists its chats in the native sidebar. */
export const macUi = {
  chats: (chats: MacChat[]) => macCall<void>('ui.chats', { chats }),
};
