// What limenn replaces: one switch per data type (requirement 1.2), presets per jurisdiction (1.4), and the
// organisation's policy set by its admin (1.1, 2.4). In the Mac app the admin's policy arrives in POLICY_KEY, written
// only by the native side (pages can read it, not change it); elsewhere it is simply absent.
import type { EntityType } from '../pii/types';

export const POLICY_KEY = 'limenn.orgPolicy';
export const ACCOUNT_KEY = 'limenn.account';

export interface OrgPolicy {
  /** Types sent unchanged. */
  disabledTypes?: EntityType[];
  /** Users can't change the switches; the admin's choice applies. */
  locked?: boolean;
  /** The preset the admin started from (shown to users). */
  jurisdiction?: JurisdictionId;
}

/** Who manages the settings (Mac app, signed in). */
export interface AccountSummary {
  role: 'admin' | 'user';
  org: string;
  admin: string;
  plan: string;
}

/** Every type limenn detects, in the order the settings show them, with a plain label and an example. */
export const TYPE_INFO: { type: EntityType; label: string; example: string }[] = [
  { type: 'PERSON', label: 'Names of people', example: 'Anna Brunner' },
  { type: 'ORG', label: 'Companies and organisations', example: 'Brunner Treuhand AG' },
  { type: 'ADDRESS', label: 'Street addresses', example: 'Bahnhofstrasse 12' },
  { type: 'LOCATION', label: 'Cities, regions and countries', example: 'Zürich, Ticino' },
  { type: 'POSTAL_CODE', label: 'Postal codes', example: '8001' },
  { type: 'EMAIL', label: 'Email addresses', example: 'anna@firm.ch' },
  { type: 'PHONE', label: 'Phone numbers', example: '+41 44 123 45 67' },
  { type: 'NATIONAL_ID', label: 'National ID and social security numbers', example: '756.1234.5678.97' },
  { type: 'ID_NUMBER', label: 'Other ID, customer and contract numbers', example: 'K-204-881' },
  { type: 'CASE_REF', label: 'Case and file references', example: 'Az. 12 O 345/24' },
  { type: 'IBAN', label: 'Bank accounts (IBAN)', example: 'CH93 0076 2011 6238 5295 7' },
  { type: 'CREDIT_CARD', label: 'Card numbers', example: '4111 1111 1111 1111' },
  { type: 'FINANCIAL', label: 'Money amounts (see "Money amounts")', example: 'CHF 8 400' },
  { type: 'DATE', label: 'Dates (birth dates and others)', example: '12.03.1984' },
  { type: 'HEALTH', label: 'Health information', example: 'diabetes type 2' },
  { type: 'MARITAL_STATUS', label: 'Marital status', example: 'divorced' },
  { type: 'OCCUPATION', label: 'Jobs and professions', example: 'teacher' },
  { type: 'IP', label: 'IP addresses', example: '192.168.1.20' },
  { type: 'URL', label: 'Web addresses', example: 'brunner.ch/team' },
];
export const ALL_TYPES = TYPE_INFO.map((t) => t.type);

export type JurisdictionId = 'fadp' | 'gdpr' | 'popia';

/** A category the law names, and the types that cover it today (empty: limenn doesn't detect it yet). */
export interface Category {
  label: string;
  types: EntityType[];
}

const IDENTIFIERS: Category[] = [
  { label: 'Names', types: ['PERSON'] },
  { label: 'Contact details', types: ['EMAIL', 'PHONE', 'ADDRESS', 'POSTAL_CODE'] },
  { label: 'Places that identify someone', types: ['LOCATION'] },
  { label: 'Identification numbers', types: ['NATIONAL_ID', 'ID_NUMBER', 'CASE_REF'] },
  { label: 'Financial accounts', types: ['IBAN', 'CREDIT_CARD'] },
  { label: 'Online identifiers', types: ['IP', 'URL'] },
  { label: 'Vehicle number plates', types: [] },
];

/** Defaults per law. Gaps are listed, not hidden: v0.1 doesn't filter every category yet. */
export const JURISDICTIONS: { id: JurisdictionId; label: string; categories: Category[] }[] = [
  {
    id: 'fadp',
    label: 'Switzerland: FADP (revDSG)',
    categories: [
      ...IDENTIFIERS,
      { label: 'Health and intimate sphere', types: ['HEALTH'] },
      { label: 'Social security measures', types: ['NATIONAL_ID'] },
      { label: 'Religious, political or trade-union views', types: [] },
      { label: 'Ethnic origin, genetic and biometric data', types: [] },
      { label: 'Criminal proceedings and sanctions', types: ['CASE_REF'] },
    ],
  },
  {
    id: 'gdpr',
    label: 'EU: GDPR, including special categories (Art. 9)',
    categories: [
      ...IDENTIFIERS,
      { label: 'Health data', types: ['HEALTH'] },
      { label: 'Racial or ethnic origin', types: [] },
      { label: 'Political opinions, religious beliefs, trade-union membership', types: [] },
      { label: 'Genetic and biometric data', types: [] },
      { label: 'Sex life or sexual orientation', types: [] },
      { label: 'Criminal convictions (Art. 10)', types: ['CASE_REF'] },
    ],
  },
  {
    id: 'popia',
    label: 'South Africa: POPIA, including special information',
    categories: [
      ...IDENTIFIERS,
      { label: 'Marital status and personal circumstances', types: ['MARITAL_STATUS', 'DATE'] },
      { label: 'Employment history', types: ['OCCUPATION'] },
      { label: 'Health, including disability', types: ['HEALTH'] },
      { label: 'Financial history', types: ['FINANCIAL', 'IBAN', 'CREDIT_CARD'] },
      { label: 'Religion, race, ethnic origin, trade-union membership, political views', types: [] },
      { label: 'Biometric information', types: [] },
      { label: 'Criminal behaviour', types: ['CASE_REF'] },
    ],
  },
];

/** Types a jurisdiction needs replaced; everything else is a free choice. */
export function jurisdictionTypes(id: JurisdictionId): EntityType[] {
  const j = JURISDICTIONS.find((x) => x.id === id);
  return j ? [...new Set(j.categories.flatMap((c) => c.types))] : ALL_TYPES;
}

/** Categories of a jurisdiction limenn can't filter yet. */
export const jurisdictionGaps = (id: JurisdictionId) => JURISDICTIONS.find((x) => x.id === id)?.categories.filter((c) => !c.types.length).map((c) => c.label) ?? [];

const isType = (t: unknown): t is EntityType => ALL_TYPES.includes(t as EntityType);

/** The stored policy, with anything unknown dropped (it comes from the server, through the native side). */
export function parsePolicy(raw: unknown): OrgPolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const p: OrgPolicy = {};
  if (Array.isArray(o.disabledTypes)) p.disabledTypes = o.disabledTypes.filter(isType);
  if (o.locked === true) p.locked = true;
  if (o.jurisdiction === 'fadp' || o.jurisdiction === 'gdpr' || o.jurisdiction === 'popia') p.jurisdiction = o.jurisdiction;
  return Object.keys(p).length ? p : null;
}

export function parseAccount(raw: unknown): AccountSummary | null {
  const o = raw as Partial<AccountSummary> | null;
  if (!o || (o.role !== 'admin' && o.role !== 'user')) return null;
  return { role: o.role, org: String(o.org ?? ''), admin: String(o.admin ?? ''), plan: String(o.plan ?? '') };
}

/**
 * Which types are sent unchanged: a locked policy decides; otherwise the user's own choice, or the organisation's
 * standard until the user has made one.
 */
export function effectiveDisabled(own: EntityType[] | undefined, policy: OrgPolicy | null): { types: EntityType[]; locked: boolean } {
  if (policy?.locked && policy.disabledTypes) return { types: policy.disabledTypes, locked: true };
  return { types: (own ?? policy?.disabledTypes ?? []).filter(isType), locked: false };
}

/** Types to leave unchanged for one item: the file's own (e.g. spreadsheet dates) plus the switched-off ones. */
export function keepTypes(fileTypes: EntityType[] | undefined, disabled: EntityType[] | undefined): EntityType[] | undefined {
  const all = [...(fileTypes ?? []), ...(disabled ?? [])];
  return all.length ? [...new Set(all)] : undefined;
}
