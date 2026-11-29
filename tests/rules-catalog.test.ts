import { describe, expect, it } from 'vitest';
import { catalogRows, RULE_CATALOG } from '../src/pii/catalog';

describe('rules catalog (Rules sheet of the benchmark workbook)', () => {
  it('has unique ids and a definition for every rule', () => {
    const ids = RULE_CATALOG.map((r) => r.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    for (const r of RULE_CATALOG) expect(r.definition, r.id).not.toBe('');
    for (const r of RULE_CATALOG) expect(!!r.re || !!r.words || !!r.conditions, `${r.id}: needs a pattern, a word list or a note`).toBe(true);
  });
  it('matches every listed example with its own pattern', () => {
    const failures: string[] = [];
    for (const r of RULE_CATALOG) {
      if (!r.re) continue;
      for (const ex of r.examples) {
        const re = new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g');
        const hits = [...ex.matchAll(re)].map((m) => m[0]);
        const ok = hits.length > 0 && (!r.validate || hits.some((h) => r.validate!(h.replace(/[.,;:]+$/, ''))));
        if (!ok) failures.push(`${r.id}: ${JSON.stringify(ex)}`);
      }
    }
    expect(failures).toEqual([]);
  });
  it('fits every pattern into one Excel cell', () => {
    for (const row of catalogRows()) expect(row.regex.length, row.id).toBeLessThan(32767);
  });
});
