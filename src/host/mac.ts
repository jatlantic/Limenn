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

export const macFolder = {
  /** Shows the native folder picker. Resolves with null when the user cancels. */
  pick: () => macCall<MacFolderStatus | null>('fs.pick'),
  status: () => macCall<MacFolderStatus>('fs.status'),
  unlink: () => macCall<void>('fs.unlink'),
  list: () => macCall<MacFileEntry[]>('fs.list'),
  read: async (path: string) => b64ToBytes(await macCall<string>('fs.read', { path })),
  readCache: (name: string) => macCall<string | null>('fs.readCache', { name }),
  writeCache: (name: string, data: string) => macCall<void>('fs.writeCache', { name, data }),
  removeCache: (name: string) => macCall<void>('fs.removeCache', { name }),
  writePrepared: (path: string, text: string) => macCall<void>('fs.writePrepared', { path, text }),
  removePrepared: (path: string) => macCall<void>('fs.removePrepared', { path }),
};

/** Text recognition with Apple's Vision framework (German, French, Italian, English), on this Mac. */
export const macOcr = (image: Uint8Array) => macCall<string>('ocr', { image: bytesToB64(image) });
