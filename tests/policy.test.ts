import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyDoc, docId, loadDoc, scanVault } from '../src/docvault/cache';
import { nodeVaultFs } from '../src/docvault/node-fs';
import { residualRisks } from '../src/pii/guard';
import { redact } from '../src/pii/pipeline';
import { DEFAULT_SETTINGS, type EntityType } from '../src/pii/types';
import { Vault } from '../src/pii/vault';
import { SETTINGS_KEY } from '../src/shared/messages';
import { ALL_TYPES, effectiveDisabled, jurisdictionGaps, jurisdictionTypes, keepTypes, parseAccount, parsePolicy, POLICY_KEY, TYPE_INFO } from '../src/shared/policy';
import { ENTITY_TYPES } from '../src/pii/custom';

const settings = { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false };
const TEXT = 'Write to anna.meier@example.ch about IBAN CH93 0076 2011 6238 5295 7.';

/** chrome.storage.local backed by a plain object, for loadSettings/saveSettings. */
function fakeChrome(initial: Record<string, unknown>) {
  const data: Record<string, unknown> = structuredClone(initial);
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in data).map((k) => [k, structuredClone(data[k])])),
        set: async (items: Record<string, unknown>) => void Object.assign(data, structuredClone(items)),
        remove: async () => {},
      },
    },
  });
  return data;
}
afterEach(() => vi.unstubAllGlobals());

describe('data type switches', () => {
  it('lists every detected type once', () => {
    expect(new Set(ALL_TYPES)).toEqual(new Set(ENTITY_TYPES));
    expect(TYPE_INFO.length).toBe(ENTITY_TYPES.length);
  });

  it('a switched-off type is sent unchanged, the rest is still replaced', async () => {
    const r = await redact(TEXT, { settings, vault: new Vault(), keepTypes: keepTypes(undefined, ['EMAIL']) });
    expect(r.clean).toContain('anna.meier@example.ch');
    expect(r.clean).not.toContain('CH93 0076');
  });

  it('own "always protect" words are replaced even when their type is off', async () => {
    const manual = [{ start: 9, end: 30, text: 'anna.meier@example.ch', type: 'EMAIL' as EntityType, source: 'manual' as const, score: 1 }];
    const r = await redact(TEXT, { settings, vault: new Vault(), manual, keepTypes: ['EMAIL'] });
    expect(r.clean).not.toContain('anna.meier@example.ch');
  });

  it('the leak guard does not hold back a type the user switched off', () => {
    expect(residualRisks('mail me at x.y@example.ch').map((r) => r.reason)).toContain('email');
    expect(residualRisks('mail me at x.y@example.ch', undefined, ['EMAIL'])).toEqual([]);
  });

  it('prepared vault documents follow the switches at send time', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'limenn-policy-'));
    try {
      await writeFile(join(dir, 'a.txt'), TEXT);
      const fs = nodeVaultFs(dir);
      await scanVault(fs, { settings, extract: async (_n: string, b: Uint8Array) => ({ text: new TextDecoder().decode(b), meta: 'text' }) });
      const doc = (await loadDoc(fs, await docId('a.txt')))!;
      expect(applyDoc(doc, new Vault()).clean).not.toContain('anna.meier');
      expect(applyDoc(doc, new Vault(), { disabledTypes: ['EMAIL'] }).clean).toContain('anna.meier@example.ch');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('organisation policy', () => {
  it('drops unknown fields and types', () => {
    expect(parsePolicy({ disabledTypes: ['EMAIL', 'NOPE'], locked: true, jurisdiction: 'gdpr', extra: 1 })).toEqual({ disabledTypes: ['EMAIL'], locked: true, jurisdiction: 'gdpr' });
    expect(parsePolicy('x')).toBeNull();
    expect(parsePolicy({})).toBeNull();
    expect(parseAccount({ role: 'admin', org: 'Firm' })).toEqual({ role: 'admin', org: 'Firm', admin: '', plan: '' });
    expect(parseAccount({ role: 'owner' })).toBeNull();
  });

  it('locked policy wins; otherwise the user, then the standard', () => {
    expect(effectiveDisabled(['DATE'], { disabledTypes: ['EMAIL'], locked: true })).toEqual({ types: ['EMAIL'], locked: true });
    expect(effectiveDisabled(['DATE'], { disabledTypes: ['EMAIL'] })).toEqual({ types: ['DATE'], locked: false });
    expect(effectiveDisabled(undefined, { disabledTypes: ['EMAIL'] })).toEqual({ types: ['EMAIL'], locked: false });
    expect(effectiveDisabled(undefined, null)).toEqual({ types: [], locked: false });
  });

  it('loadSettings applies a locked policy; saveSettings keeps the user\'s own choice under it', async () => {
    const { loadSettings, saveSettings } = await import('../src/shared/storage');
    const data = fakeChrome({ [SETTINGS_KEY]: { disabledTypes: ['DATE'] }, [POLICY_KEY]: { disabledTypes: ['EMAIL'], locked: true } });
    const s = await loadSettings();
    expect(s.disabledTypes).toEqual(['EMAIL']);
    await saveSettings({ ...s, disabledTypes: [] });
    expect((data[SETTINGS_KEY] as { disabledTypes: string[] }).disabledTypes).toEqual(['DATE']);
  });

  it('jurisdictions name types and list their gaps', () => {
    expect(jurisdictionTypes('gdpr')).toContain('HEALTH');
    expect(jurisdictionGaps('gdpr')).not.toContain('Vehicle number plates');
    expect(jurisdictionGaps('popia').length).toBeGreaterThan(0);
  });
});

describe('settings groups and law markers', () => {
  it('lists every type exactly once', async () => {
    const { TYPE_GROUPS, ALL_TYPES } = await import('../src/shared/policy');
    const listed = TYPE_GROUPS.flatMap((g) => g.types);
    expect([...listed].sort()).toEqual([...ALL_TYPES].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });
  it('marks which laws require a type', async () => {
    const { lawsFor } = await import('../src/shared/policy');
    expect(lawsFor('PERSON')).toEqual(['fadp', 'gdpr', 'popia']);
    expect(lawsFor('MARITAL_STATUS')).toEqual(['popia']);
    expect(lawsFor('VEHICLE_PLATE')).toEqual(['fadp', 'gdpr', 'popia']);
    expect(lawsFor('ORG')).toEqual([]);
  });
});
