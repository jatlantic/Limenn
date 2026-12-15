// Kept chats (encrypted store) and earlier turns sent as already-cleaned context. Invented people only.
import { describe, expect, it } from 'vitest';
import { composeMessage } from '../src/shared/compose';
import type { JobState } from '../src/shared/jobs';
import { fromB64, seal, toB64, unseal, unsealRemove } from '../src/shared/sealed';

/** chrome.storage.local stand-in. */
function memoryArea() {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: async (k: string | string[]) => Object.fromEntries((Array.isArray(k) ? k : [k]).filter((x) => x in data).map((x) => [x, structuredClone(data[x])])),
    set: async (o: Record<string, unknown>) => void Object.assign(data, structuredClone(o)),
    remove: async (k: string | string[]) => void (Array.isArray(k) ? k : [k]).forEach((x) => delete data[x]),
  } as unknown as chrome.storage.StorageArea & { data: Record<string, unknown> };
}

describe('kept chats are stored encrypted', () => {
  const chats = { thread: { id: 't1', turns: [{ prompt: 'Brief an Lena Brunner, IBAN CH93 0076 2011 6238 5295 7' }] }, projects: [{ id: 'p1', name: 'Mandat Brunner' }] };

  it('round-trips, and nothing readable is stored', async () => {
    const area = memoryArea();
    await seal('limenn.keptChats', chats, area);
    const raw = JSON.stringify(area.data);
    for (const v of ['Lena', 'Brunner', 'CH93', 'Mandat']) expect(raw).not.toContain(v);
    expect(await unseal('limenn.keptChats', area)).toEqual(chats);
  });

  it('uses a fresh IV for every write', async () => {
    const area = memoryArea();
    await seal('k', chats, area);
    const a = (area.data.k as { iv: string }).iv;
    await seal('k', chats, area);
    expect((area.data.k as { iv: string }).iv).not.toBe(a);
  });

  it('switching off removes the chats and the key', async () => {
    const area = memoryArea();
    await seal('k', chats, area);
    await unsealRemove('k', true, area);
    expect(Object.keys(area.data)).toEqual([]);
    expect(await unseal('k', area)).toBeUndefined();
  });

  it('gives nothing back for damaged data or a missing key', async () => {
    const area = memoryArea();
    await seal('k', chats, area);
    const rec = area.data.k as { data: string };
    const bytes = fromB64(rec.data);
    bytes[0] ^= 1;
    rec.data = toB64(bytes);
    expect(await unseal('k', area)).toBeUndefined();
    await unsealRemove('k', true, area);
    await area.set({ k: { v: 1, iv: 'AAAA', data: 'AAAA' } });
    expect(await unseal('k', area)).toBeUndefined();
  });

  it('base64 handles large records', () => {
    const big = new Uint8Array(200_000).map((_, i) => i % 251);
    expect(fromB64(toB64(big))).toEqual(big);
  });
});

describe('earlier turns go along as already-cleaned context', () => {
  const job = (context?: string): JobState =>
    ({ id: 'j', status: 'cleaned', items: [{ id: 'prompt', kind: 'prompt', name: 'Prompt', original: '', clean: 'And [PERSON-1]?', entities: [], warnings: [], steps: {} }], context }) as unknown as JobState;

  it('is put in front of the cleaned prompt, unchanged', () => {
    const ctx = 'Earlier in this conversation (with another assistant):\n\nUser: Who is [PERSON-1]?\nClaude: A client.\n\n---\n\n';
    expect(composeMessage(job(ctx)).text.endsWith(`${ctx}And [PERSON-1]?`)).toBe(true);
    expect(composeMessage(job()).text.endsWith('\n\nAnd [PERSON-1]?')).toBe(true);
  });
});
