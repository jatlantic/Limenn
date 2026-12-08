import { afterEach, describe, expect, it, vi } from 'vitest';
import { splitDocId } from '../src/shared/jobs';
import { macVaultFs } from '../src/docvault/mac-fs';

describe('Projects (several folders, Mac app)', () => {
  afterEach(() => delete (globalThis as { __limennCall?: unknown }).__limennCall);

  it('splits project-qualified document ids; plain ids stay the extension folder', () => {
    expect(splitDocId('pabc123:0f1e2d')).toEqual({ project: 'pabc123', id: '0f1e2d' });
    expect(splitDocId('0f1e2d')).toEqual({ id: '0f1e2d' });
  });

  it('every folder call names its project; read-only folders get no prepared copies', async () => {
    const call = vi.fn(async (op: string, _args?: Record<string, unknown>) => (op === 'fs.list' ? [{ path: 'a.docx', name: 'a.docx', size: 1, mtime: 1 }, { path: 'x.exe', name: 'x.exe', size: 1, mtime: 1 }] : null));
    (globalThis as { __limennCall?: unknown }).__limennCall = call;
    const fs = macVaultFs('readwrite', 'p1');
    expect((await fs.list()).map((f) => f.name)).toEqual(['a.docx']);
    await fs.readCache('index.json');
    await fs.writePrepared!('a.docx', 'x');
    expect(call.mock.calls.map((c) => c[1]?.project)).toEqual(['p1', 'p1', 'p1']);
    expect(macVaultFs('read', 'p2').writePrepared).toBeUndefined();
  });
});
