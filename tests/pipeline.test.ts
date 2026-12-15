import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hasFixture } from './fixtures';
import { redact } from '../src/pii/pipeline';
import { DEFAULT_SETTINGS } from '../src/pii/types';
import { Vault } from '../src/pii/vault';

const settings = { ...DEFAULT_SETTINGS, enableNer: false };

describe('redact', () => {
  it('redacts regex PII and restores it exactly', async () => {
    const vault = new Vault();
    const text = 'Write to anna@example.ch, IBAN CH93 0076 2011 6238 5295 7, phone +41 79 123 45 67.';
    const r = await redact(text, { settings: { ...settings, enableJev: false }, vault });
    expect(r.clean).toBe('Write to [EMAIL-1], IBAN [IBAN-1], phone [PHONE-1].');
    expect(vault.restore(r.clean)).toBe(text);
  });

  it('respects the allow list', async () => {
    const r = await redact('Hi Claude, mail a@b.ch', { settings: { ...settings, enableJev: false }, vault: new Vault(), allow: new Set(['a@b.ch']) });
    expect(r.clean).toBe('Hi Claude, mail a@b.ch');
  });
});

describe('german letter addresses', () => {
  const s = { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false };
  it('keeps a floor + street + town together as one address, not a person', async () => {
    const r = await redact('Sehr geehrter Herr Huth,\nWohnung 3. OG, Marktstr. 59, 47798 Krefeld', { settings: s, vault: new Vault() });
    expect(r.clean).toBe('Sehr geehrter Herr [PERSON-1],\nWohnung [ADDRESS-1]');
    expect(r.entities.find((e) => e.type === 'ADDRESS')?.text).toBe('3. OG, Marktstr. 59, 47798 Krefeld');
  });
  it('still reads "SURNAME, Firstname"', async () => {
    const r = await redact('BOURCARD, Zoey', { settings: s, vault: new Vault() });
    expect(r.clean).toBe('[PERSON-1]');
  });
});

const letter = hasFixture('expected.json', 'rent_letter.txt');
describe.skipIf(!letter)('fixture: rent-deposit letter (rules only)', () => {
  // A skipped describe still runs its body, so the files are only read when they are there.
  const expected = letter ? JSON.parse(readFileSync(new URL('../fixtures/expected.json', import.meta.url), 'utf8'))['rent_letter.txt'] : undefined;
  const text = letter ? readFileSync(new URL('../fixtures/rent_letter.txt', import.meta.url), 'utf8') : '';
  it('removes every must-redact value, keeps the amounts, and labels no street as a person', async () => {
    const r = await redact(text, { settings: { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false }, vault: new Vault() });
    expect(expected.mustRedact.filter((v: string) => r.clean.includes(v))).toEqual([]);
    expect(expected.mustKeep.filter((v: string) => !r.clean.includes(v))).toEqual([]);
    const persons = r.entities.filter((e) => e.type === 'PERSON').map((e) => e.text);
    expect(persons.filter((p) => expected.mustNotBePerson.some((n: string) => p.includes(n)))).toEqual([]);
  });
});

describe('propagation', () => {
  const s = { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false };
  it('catches a known name in other casing', async () => {
    const vault = new Vault();
    await redact('From: Steven Murphy <s@x.ch>', { settings: s, vault });
    const r = await redact('hi again, steven murphy here', { settings: s, vault });
    expect(r.clean).toContain('[PERSON-1]');
  });
  it('does not turn common words into surnames', async () => {
    const vault = new Vault();
    await redact('From: Anna Wolf <a@x.ch>', { settings: s, vault });
    const r = await redact('Der Wolf im Wald. Herr Wolf kommt.', { settings: s, vault });
    expect(r.clean).toContain('Der Wolf im Wald');
    expect(r.clean).toContain('Herr [PERSON-1-SURNAME]');
  });
});

describe('model gate and ensemble', () => {
  it('drops roles and pronouns from model hits, keeps names', async () => {
    const { passesProperNounGate, isRoleOrPronoun } = await import('../src/pii/filters');
    for (const r of ['the applicant', 'The second applicant', 'She', 'the Government', 'die Beschwerdeführerin', 'Ministry of Foreign Affairs', 'la requérante'])
      expect(isRoleOrPronoun(r)).toBe(true);
    for (const n of ['Anna Meier', 'Justice Nourse', 'Helvetia']) expect(isRoleOrPronoun(n)).toBe(false);
    const mk = (text: string, start: number) => ({ start, end: start + text.length, text, type: 'PERSON' as const, source: 'ner' as const, score: 0.9 });
    // In normally capitalised text a lowercase model hit is a common word ("winter"), not a name …
    const a = 'Anna Meier signed the Report in Zürich after the winter break.';
    expect(passesProperNounGate(mk('winter', a.indexOf('winter')), a)).toBe(false);
    // … but chat lines, self-introductions and text typed all in lowercase keep lowercase names.
    const b = '[09:01] Customer: hi, john smith here';
    expect(passesProperNounGate(mk('john smith', b.indexOf('john')), b)).toBe(true);
    const c = 'Please draft this. I am maria keller from Basel.';
    expect(passesProperNounGate(mk('maria keller', c.indexOf('maria')), c)).toBe(true);
    const d = 'i need a settlement letter for john smith and his landlord';
    expect(passesProperNounGate(mk('john smith', d.indexOf('john')), d)).toBe(true);
    const f = 'summarise this scanned letter, including who wrote it and to whom';
    expect(passesProperNounGate(mk('who wrote it', f.indexOf('who')), f)).toBe(false);
  });
  it('accepts agreement and confident single-model spans, defers the rest', async () => {
    const { combineModels, DEFAULT_ENSEMBLE } = await import('../src/pii/ensemble');
    const e = (start: number, end: number, type: any, score: number) => ({ start, end, text: 'x', type, source: 'ner' as const, score });
    const token = [e(0, 10, 'PERSON', 0.6), e(20, 30, 'ORG', 0.95)];
    const span = [e(0, 12, 'PERSON', 0.4), e(40, 50, 'DATE', 0.7), e(60, 70, 'ID_NUMBER', 0.35)];
    const r = combineModels(token, span, { ...DEFAULT_ENSEMBLE, spanHigh: {}, spanHighDefault: 0.5 });
    expect(r.accepted.map((x) => [x.start, x.end, x.type])).toEqual([[0, 10, 'PERSON'], [40, 50, 'DATE'], [20, 30, 'ORG']]);
    expect(r.uncertain.map((x) => x.type)).toEqual(['ID_NUMBER']);
  });
});

describe('names typed partly in lowercase', () => {
  // A stand-in for the cased name model: tags known names only when they are capitalised, like the real one.
  const NAMES = new Set(['Steve', 'Eismann', 'Maria']);
  const ner = async (t: string) => {
    let prev = false;
    return (t.match(/\S+/g) ?? []).map((word) => {
      const hit = NAMES.has(word);
      const entity = hit ? (prev ? 'I-PER' : 'B-PER') : 'O';
      prev = hit;
      return { word, entity, score: 0.999 };
    });
  };
  const s = { ...DEFAULT_SETTINGS, enableJev: false };
  it('takes the whole name when only the surname is capitalised', async () => {
    const r = await redact('tell me about steve Eismann', { settings: s, vault: new Vault(), ner });
    expect(r.clean).toBe('tell me about [PERSON-1]');
  });
  it('takes a lowercase first name after a relation word, not everyday words', async () => {
    expect((await redact('and his wife maria lives here', { settings: s, vault: new Vault(), ner })).clean).toBe('and his wife [PERSON-1] lives here');
    expect((await redact('the meeting is about Eismann', { settings: s, vault: new Vault(), ner })).clean).toBe('the meeting is about [PERSON-1]');
  });
  it('the span model can widen a name too', async () => {
    const spanNer = async (t: string) => [{ type: 'PERSON' as const, start: t.indexOf('steve'), end: t.length, text: 'steve Eismann', score: 0.96, source: 'ner' as const }];
    const r = await redact('tell me about steve Eismann', { settings: { ...s, enableNer: true }, vault: new Vault(), ner: async (t) => (await ner(t.replace('Steve', 'steve'))), spanNer });
    expect(r.clean).toBe('tell me about [PERSON-1]');
  });
});

describe('names remembered within a chat', () => {
  const NAMES = new Set(['Steve', 'Eismann']);
  const ner = async (t: string) => {
    let prev = false;
    return (t.match(/\S+/g) ?? []).map((word) => {
      const hit = NAMES.has(word);
      const entity = hit ? (prev ? 'I-PER' : 'B-PER') : 'O';
      prev = hit;
      return { word, entity, score: 0.999 };
    });
  };
  const s = { ...DEFAULT_SETTINGS, enableJev: false };
  it('catches the first name or surname alone, in any case, in later messages', async () => {
    const vault = new Vault();
    await redact('tell me about steve Eismann', { settings: s, vault, ner });
    expect((await redact('what does steve think about it?', { settings: s, vault })).clean).toBe('what does [PERSON-1-FIRST] think about it?');
    expect((await redact('is eismann still podcasting', { settings: s, vault })).clean).toBe('is [PERSON-1-SURNAME] still podcasting');
  });
});

describe('lowercase places', () => {
  const ner = async (t: string) => (t.match(/\S+/g) ?? []).map((word) => ({ word, entity: word === 'Zug' ? 'B-LOC' : 'O', score: 0.995 }));
  const s = { ...DEFAULT_SETTINGS, enableJev: false };
  it('takes a lowercase town after a place word only', async () => {
    expect((await redact('we live in zug now', { settings: s, vault: new Vault(), ner })).clean).toBe('we live in [LOCATION-1] now');
    expect((await redact('zug is nice', { settings: s, vault: new Vault(), ner })).clean).toBe('zug is nice');
  });
});
