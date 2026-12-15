// The import list in Settings: the sample CSV it offers must import cleanly, and files saved by Excel (";", BOM,
// CRLF, quotes) must too. Release check V01-40 uses the same files.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CSV_COLUMNS, parseCsvRows, parseRulesCsv, sampleCsv } from '../src/pii/custom';
import { hasFixture } from './fixtures';

const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', 'fixtures', name), 'utf8');

describe('protected list CSV', () => {
  it('the sample has exactly the columns the import reads, and every row imports', () => {
    const csv = sampleCsv();
    expect(csv.split('\r\n')[0]).toBe(CSV_COLUMNS.join(','));
    const rules = parseRulesCsv(csv)!;
    expect(rules.map((r) => [r.kind, r.value, r.type])).toEqual([
      ['words', 'Projekt Falke', 'ORG'],
      ['words', 'Thandi Nkosi', 'PERSON'],
      ['shape', 'EMP-#####', 'ID_NUMBER'],
      ['shape', '*@acme.co.za', 'EMAIL'],
    ]);
  });

  it.skipIf(!hasFixture('protected-import-excel.csv'))('reads a file saved by Excel and drops what it cannot use', () => {
    const rules = parseRulesCsv(fixture('protected-import-excel.csv'))!;
    expect(rules.map((r) => [r.kind, r.value, r.type])).toEqual([
      ['words', 'Projekt Falke', 'ORG'],
      ['words', 'Nkosi; Partners Inc.', 'ORG'],
      ['shape', 'EMP-#####', 'ID_NUMBER'],
      ['words', 'anna.meier@acme.ch', 'EMAIL'], // no type: guessed
      ['words', 'Vehicle 1', 'VEHICLE_PLATE'], // "vehicle plate" → VEHICLE_PLATE
    ]);
  });

  it('needs a value column', () => {
    expect(parseRulesCsv('name,kind\nAnna,PERSON\n')).toBeUndefined();
    expect(parseRulesCsv('')).toBeUndefined();
  });

  it('parses quoted cells with separators, quotes and line breaks', () => {
    expect(parseCsvRows('a,"b,""c""\nd"\r\n\r\ne,f', ',')).toEqual([['a', 'b,"c"\nd'], ['e', 'f']]);
  });
});
