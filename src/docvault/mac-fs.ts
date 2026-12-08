// VaultFs in the limenn Mac app: each project folder is read and written by the native side (security-scoped
// bookmark, every path confined to the folder). Same `<folder>/.limenn/` cache and `limenn-prepared/` copies
// as the extension, so a folder prepared in one works in the other.
import { macFolder } from '../host/mac';
import { isSupported, type VaultFs } from './types';

export function macVaultFs(access: 'readwrite' | 'read', project?: string): VaultFs {
  const f = macFolder;
  return {
    list: async () => (await f.list(project)).filter((x) => isSupported(x.name)),
    read: (path) => f.read(path, project),
    readCache: (name) => f.readCache(name, project),
    writeCache: (name, data) => f.writeCache(name, data, project),
    removeCache: (name) => f.removeCache(name, project),
    ...(access === 'readwrite' ? { writePrepared: (path: string, text: string) => f.writePrepared(path, text, project), removePrepared: (path: string) => f.removePrepared(path, project) } : {}),
  };
}
