import { describe, expect, it } from 'vitest';
import { hasFixture } from './fixtures';
import { isPublicTerm } from '../src/pii/public-terms';
import { detectIds } from '../src/pii/structured';

// Found by the lawyer persona (release-tests/personas/lawyer.json, LAW-A2 and LAW-A5), 15.12.2026.
describe('legal references', () => {
  it('finds case numbers by their shape, without a label', () => {
    for (const [text, ref] of [
      ['wurde mit Strafbefehl ST.2025.4471 der Staatsanwaltschaft verurteilt', 'ST.2025.4471'],
      ['Geschäft SB.2024.112 ist hängig', 'SB.2024.112'],
      ['see UH.2023.45 for the appeal', 'UH.2023.45'],
      // The same shape elsewhere: letters, a year and a sequence number, joined by . / or -, in either order.
      ['CCMA case WECT14582-26 was set down', 'WECT14582-26'],
      ['matter GAJB 2231-25 is pending', 'GAJB 2231-25'],
      ['Geschäftsnummer PS/2025/118 der Kammer', 'PS/2025/118'],
      ['dossier PE-2024-3318 au tribunal', 'PE-2024-3318'],
    ]) {
      const hit = detectIds(text).find((e) => e.text === ref);
      expect(hit?.type, text).toBe('CASE_REF');
    }
    // Not case numbers: versions, dates, amounts.
    for (const text of ['macOS 14.2025.1', 'am 12.03.2025 bezahlt', 'Art. 336c OR', 'CHF 2.2025.10', 'ISO-2025-1', 'COVID-2020-19', 'section 186(1)(a)', 'Act 50 of 1999', 'from 2024-2025']) expect(detectIds(text).filter((e) => e.type === 'CASE_REF'), text).toEqual([]);
  });

  it('keeps courts and prosecutors readable: public bodies, not personal data', () => {
    for (const t of ['Arbeitsgericht Zürich', 'Staatsanwaltschaft Winterthur/Unterland', 'Bezirksgericht Horgen', 'Obergericht des Kantons Zürich', 'Handelsgericht', 'Schlichtungsbehörde Zürich', 'Friedensrichteramt Horgen', 'Amtsgericht Köln', 'Labour Court Johannesburg', 'High Court', "Tribunal des prud'hommes de Genève", 'Ministère public Genève', 'Pretura di Lugano'])
      expect(isPublicTerm(t), t).toBe(true);
    for (const t of ['Kälin Logistik AG', 'Marco Bernasconi', 'Gerichtsstrasse 5', 'Anwaltskanzlei Imhof', 'Court Holdings Ltd']) expect(isPublicTerm(t), t).toBe(false);
  });
});

// Found by the Cape Town lawyer persona (release-tests/personas/lawyer-capetown.json), 15.12.2026.
describe('South African legal texts', () => {
  it('an SA ID number is an ID, not a card number', async () => {
    const { detectRegex } = await import('../src/pii/regex');
    const hits = detectRegex('my ID is 8001015009087 if you need it');
    expect(hits.map((h) => h.type)).toContain('NATIONAL_ID');
    expect(hits.map((h) => h.type)).not.toContain('CREDIT_CARD');
    const { redact } = await import('../src/pii/pipeline');
    const { DEFAULT_SETTINGS } = await import('../src/pii/types');
    const { Vault } = await import('../src/pii/vault');
    expect((await redact('my ID is 8001015009087 if you need it', { settings: { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false }, vault: new Vault() })).clean).toBe('my ID is [NATIONAL-ID-1] if you need it');
    // A real 16-digit card stays a card.
    expect(detectRegex('card 4532 0151 1283 0366').map((h) => h.type)).toContain('CREDIT_CARD');
  });
  it('CCMA and the courts stay readable', () => {
    for (const t of ['CCMA', 'Labour Court', 'Labour Appeal Court', 'Western Cape High Court', 'CSOS', 'Rental Housing Tribunal', 'Department of Employment and Labour']) expect(isPublicTerm(t), t).toBe(true);
  });
  it('Afrikaans company forms take the whole name', async () => {
    const { detectPeopleAndOrgs } = await import('../src/pii/structured');
    const names = (t: string) => detectPeopleAndOrgs(t).filter((e) => e.type === 'ORG').map((e) => e.text);
    expect(names('ONS KLIËNT: DU TOIT BOERDERY (EDMS) BPK / U KLIËNT')).toContain('DU TOIT BOERDERY (EDMS) BPK');
    expect(names('Die uwe Kruger & Le Roux Ingelyf')).toContain('Kruger & Le Roux Ingelyf');
    expect(names('Ons kliënt, Rooibos Plase (Edms) Bpk, ontken')).toContain('Rooibos Plase (Edms) Bpk');
  });
  it('a place inside a court or prosecutor name stays too', async () => {
    const { redact } = await import('../src/pii/pipeline');
    const { DEFAULT_SETTINGS } = await import('../src/pii/types');
    const { Vault } = await import('../src/pii/vault');
    const text = 'Strafbefehl der Staatsanwaltschaft Winterthur/Unterland wegen Veruntreuung';
    const spanNer = async (t: string) => [{ type: 'LOCATION' as const, start: t.indexOf('Winterthur'), end: t.indexOf('Winterthur') + 10, text: 'Winterthur', score: 0.95, source: 'ner' as const }];
    const r = await redact(text, { settings: { ...DEFAULT_SETTINGS, enableJev: false }, vault: new Vault(), ner: async () => [], spanNer });
    expect(r.clean).toBe(text);
  });
});

// Found by the lawyer persona with fixtures/lawyer/*.pdf (LAW-A8, LAW-A9), 15.12.2026.
describe('health terms in any grammatical form', () => {
  it('finds a listed condition with German and English endings', async () => {
    const { detectHealth } = await import('../src/pii/health');
    const found = (t: string) => detectHealth(t).map((e) => e.text);
    expect(found('wegen eines lumbalen Bandscheibenvorfalls')).toContain('Bandscheibenvorfalls');
    expect(found('leidet seit Jahren an Depressionen')).toContain('Depressionen');
    expect(found('wegen seines Krebses')).toContain('Krebses');
    expect(found('two hernias and migraines')).toEqual(expect.arrayContaining(['migraines']));
    // Ordinary words that only start like a condition stay.
    expect(found('Sie suchten eine Lösung')).toEqual([]);
  });
});

describe('PDF form fields and comments', () => {
  it.skipIf(!hasFixture('lawyer/vollmacht.pdf'))('are read with the page, so they are cleaned and not lost', async () => {
    const { readFileSync } = await import('node:fs');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const { extractText } = await import('../src/docvault/extract');
    const r = await extractText('vollmacht.pdf', new Uint8Array(readFileSync(new URL('../fixtures/lawyer/vollmacht.pdf', import.meta.url))), { pdfjs });
    for (const v of ['Name: Corinne Wälti', 'AHV-Nummer: 756.1234.5678.97', 'Telefon: 079 412 58 33', 'Mandantin Wälti hat Depression']) expect(r.text).toContain(v);
    // Not twice: a value already on the page isn't added again.
    expect(r.text.split('Corinne Wälti').length - 1).toBe(1);
  });
});
