// Every hand-written rule in one list, for the "Rules" sheet of the benchmark workbook and for
// tests/rules-catalog.test.ts (each example must match its pattern). Each module owns its own entries.
import { DEMOGRAPHIC_CATALOG } from './demographic';
import { FILTERS_CATALOG } from './filters';
import { FINANCE_CATALOG } from './finance';
import { GUARD_CATALOG } from './guard';
import { HEALTH_CATALOG } from './health';
import { MERGE_CATALOG } from './merge';
import { PIPELINE_CATALOG } from './pipeline';
import { PUBLIC_TERMS_CATALOG } from './public-terms';
import { REGEX_CATALOG } from './regex';
import { STRUCTURED_CATALOG } from './structured';
import { VEHICLE_CATALOG } from './vehicle';
import type { RuleInfo } from './types';

export const RULE_CATALOG: RuleInfo[] = [
  ...REGEX_CATALOG,
  ...STRUCTURED_CATALOG,
  ...VEHICLE_CATALOG,
  ...DEMOGRAPHIC_CATALOG,
  ...HEALTH_CATALOG,
  ...FINANCE_CATALOG,
  ...MERGE_CATALOG,
  ...PIPELINE_CATALOG,
  ...FILTERS_CATALOG,
  ...PUBLIC_TERMS_CATALOG,
  ...GUARD_CATALOG,
];

/** One row per rule for the workbook: the pattern as source text and flags, word lists joined. */
export function catalogRows() {
  return RULE_CATALOG.map((r) => ({
    id: r.id,
    group: r.group,
    type: r.type,
    file: `src/pii/${r.file}`,
    definition: r.definition,
    examples: r.examples.map((e) => e.replace(/\n/g, '⏎')).join(' · '),
    conditions: r.conditions ?? '',
    regex: r.re ? r.re.source : r.words ? r.words.join(' | ') : '',
    flags: r.re ? r.re.flags : r.words ? 'word list' : '',
  }));
}
