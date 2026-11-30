import { describe, expect, it } from 'vitest';
import { detect, hasTypeShape } from '../src/pii/pipeline';
import { isGenericPhrase } from '../src/pii/public-terms';
import { DEFAULT_SETTINGS, type Entity, type EntityType } from '../src/pii/types';

const settings = { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false };

/** A fake span model that tags the given strings wherever they occur. */
function spanModel(tags: [string, EntityType][]) {
  return async (text: string): Promise<Entity[]> =>
    tags.flatMap(([s, type]) => [...text.matchAll(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))].map((m) => ({ type, text: s, start: m.index!, end: m.index! + s.length, score: 0.95, source: 'ner' as const })));
}

describe('model false positives (tester feedback 30.11.2026)', () => {
  it('drops everyday words and payment brands, keeps real names', async () => {
    const text = 'Send the Venmo and Zelle exports records and the March email to Michael Brennan about the Water Recovery Review.';
    const d = await detect(text, { settings, spanNer: spanModel([['email', 'EMAIL'], ['Zelle exports', 'ORG'], ['Venmo', 'ORG'], ['Water Recovery Review', 'ORG'], ['Michael Brennan', 'PERSON']]) });
    expect(d.entities.map((e) => e.text)).toEqual(['Michael Brennan']);
  });

  it('keeps decimal amounts in a spreadsheet, still finds the name and IBAN', async () => {
    const text = '--- Sheet Ledger ---\n2000/016 - Insurance\t1057.76\t881.1\t-176.66\t1057.76\nAnna Keller\tCH93 0076 2011 6238 5295 7\t1057.76';
    const d = await detect(text, { settings, tabular: true, spanNer: spanModel([['1057.76', 'ID_NUMBER'], ['Anna Keller', 'PERSON']]) });
    const found = d.entities.map((e) => e.text);
    expect(found).not.toContain('1057.76');
    expect(found).toContain('Anna Keller');
    expect(found.some((t) => t.startsWith('CH93'))).toBe(true);
  });

  it('does not read an amount after a label as an ID ("Insurance 1057.76")', async () => {
    const d = await detect('2000/016 - Insurance 1057.76\nPolicy no. 48213', { settings });
    expect(d.entities.map((e) => e.text)).toEqual(['48213']);
  });

  it('checks the shape of each type', () => {
    expect(hasTypeShape({ type: 'EMAIL', text: 'email' })).toBe(false);
    expect(hasTypeShape({ type: 'EMAIL', text: 'a@b.ch' })).toBe(true);
    expect(hasTypeShape({ type: 'ID_NUMBER', text: '1057.76' })).toBe(false);
    expect(hasTypeShape({ type: 'ID_NUMBER', text: 'EMP-20431' })).toBe(true);
    expect(hasTypeShape({ type: 'PHONE', text: '1234' })).toBe(false);
    expect(hasTypeShape({ type: 'PHONE', text: '071 222 33 44' })).toBe(true);
  });

  it('treats only all-generic phrases as generic', () => {
    expect(isGenericPhrase('Zelle exports')).toBe(true);
    expect(isGenericPhrase('Water Recovery Review')).toBe(true);
    expect(isGenericPhrase('email')).toBe(true);
    expect(isGenericPhrase('Brennan Report')).toBe(false);
    expect(isGenericPhrase('Kalinka Gardens')).toBe(false);
  });
});

import { nameNeighbours } from '../src/pii/filters';
describe('words next to a protected name', () => {
  const at = (text: string, value: string) => ({ start: text.indexOf(value), end: text.indexOf(value) + value.length, type: 'PERSON' });
  it('offers the missed first name, not verbs, greetings or titles', () => {
    const t1 = 'tell me about steve Eismann';
    expect(nameNeighbours(t1, [at(t1, 'Eismann')])).toEqual(['steve']);
    const t2 = 'dear Mr Eismann hosts a podcast';
    expect(nameNeighbours(t2, [at(t2, 'Eismann')])).toEqual([]);
    const t3 = 'about Steve Eismann Junior';
    expect(nameNeighbours(t3, [at(t3, 'Steve Eismann')])).toEqual(['Junior']);
  });
});
