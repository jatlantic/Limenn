// VaultFs in the limenn Mac app: the linked folder is read and written by the native side (security-scoped
// bookmark, every path confined to the folder). Same `<folder>/.limenn/` cache and `limenn-prepared/` copies
// as the extension, so a folder prepared in one works in the other.
import { macFolder } from '../host/mac';
import { isSupported, type VaultFs } from './types';

export function macVaultFs(access: 'readwrite' | 'read'): VaultFs {
  return {
    list: async () => (await macFolder.list()).filter((f) => isSupported(f.name)),
    read: macFolder.read,
    readCache: macFolder.readCache,
    writeCache: macFolder.writeCache,
    removeCache: macFolder.removeCache,
    ...(access === 'readwrite' ? { writePrepared: macFolder.writePrepared, removePrepared: macFolder.removePrepared } : {}),
  };
}
