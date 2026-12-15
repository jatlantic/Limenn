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

/** Every type limenn detects, in the order the settings show them, with a plain label and a Swiss example. */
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
  { type: 'VEHICLE_PLATE', label: 'Vehicle number plates', example: 'ZH 123456' },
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

export type JurisdictionId = 'gdpr' | 'popia' | 'fadp';

/** Examples in the chosen law's country (GDPR: Germany as the common case); the Swiss ones above are the default. */
const EXAMPLES: Record<JurisdictionId, Partial<Record<EntityType, string>>> = {
  fadp: {},
  gdpr: {
    PERSON: 'Lena Schmidt',
    ORG: 'Schmidt Steuerberatung GmbH',
    ADDRESS: 'Hauptstraße 5',
    LOCATION: 'München, Bayern',
    POSTAL_CODE: '80331',
    EMAIL: 'lena@kanzlei.de',
    PHONE: '+49 89 1234567',
    NATIONAL_ID: '65 170839 J 003',
    ID_NUMBER: 'KD-2024-0815',
    CASE_REF: 'Az. 3 C 117/24',
    VEHICLE_PLATE: 'M-AB 1234',
    IBAN: 'DE89 3704 0044 0532 0130 00',
    FINANCIAL: '8.400 €',
    DATE: '12.03.1984',
    URL: 'kanzlei-schmidt.de/team',
  },
  popia: {
    PERSON: 'Thandi Nkosi',
    ORG: 'Nkosi Attorneys Inc.',
    ADDRESS: '14 Long Street',
    LOCATION: 'Cape Town, Western Cape',
    POSTAL_CODE: '8001',
    EMAIL: 'thandi@nkosi.co.za',
    PHONE: '+27 21 123 4567',
    NATIONAL_ID: '8001015009087',
    ID_NUMBER: '2016/495765/07',
    CASE_REF: 'Case No. 2024/118',
    VEHICLE_PLATE: 'CA 123-456',
    IBAN: 'GB29 NWBK 6016 1331 9268 19',
    FINANCIAL: 'R 8 400',
    DATE: '1984/03/12',
    URL: 'nkosi.co.za/team',
  },
};

/** The example shown for a type: from the chosen law's country, else Swiss. */
export function typeExample(type: EntityType, jurisdiction?: JurisdictionId | ''): string {
  const own = jurisdiction ? EXAMPLES[jurisdiction]?.[type] : undefined;
  return own ?? TYPE_INFO.find((t) => t.type === type)?.example ?? '';
}

/**
 * How a law treats a type, and where it says so. Checked against the official texts on 2026-12-14 (sources and
 * reasoning: docs/legal-basis.md; change both together).
 * - personal: personal data whenever it relates to a person (all three laws define this openly, not as a list)
 * - strict: a category the law sets stricter rules for
 * - partly: strict only for some values (a criminal case number, but not a civil one)
 */
export interface LawBasis {
  level: 'personal' | 'strict' | 'partly';
  why: string;
}

const G = 'GDPR Art. 4(1)';
const P = 'POPIA s. 1';
const F = 'FADP Art. 5(a)';
const basis = (gdpr: string | LawBasis | null, popia: string | LawBasis | null, fadp: string | LawBasis | null): Record<JurisdictionId, LawBasis | null> => {
  const b = (v: string | LawBasis | null): LawBasis | null => (typeof v === 'string' ? { level: 'personal', why: v } : v);
  return { gdpr: b(gdpr), popia: b(popia), fadp: b(fadp) };
};
const ANY = `${F}: any information relating to an identified or identifiable natural person.`;
const INDIRECT = `${F}: personal data when, with other details, it points to a person.`;

export const LAW_BASIS: Record<EntityType, Record<JurisdictionId, LawBasis | null>> = {
  PERSON: basis(`${G} names “a name” as an identifier.`, `${P}(h): the name, with other information about the person or if the name itself reveals some.`, ANY),
  DATE: basis(`${G}: a birth date relates to a person and helps identify them. Other dates count when tied to a person.`, `${P}(a) names “age” and “birth”. Other dates count when tied to a person.`, ANY),
  MARITAL_STATUS: basis(`${G}: any information relating to a person, including their social identity.`, `${P}(a) names “marital status”.`, ANY),
  OCCUPATION: basis(`${G}: any information relating to a person, including their economic or social identity.`, `${P}(b) names “employment history”.`, ANY),
  HEALTH: basis({ level: 'strict', why: 'GDPR Art. 9(1): “data concerning health”, a special category.' }, { level: 'strict', why: 'POPIA s. 26(a): “health”, special personal information.' }, { level: 'strict', why: 'FADP Art. 5(c)(2): “data relating to health”, sensitive personal data.' }),
  ADDRESS: basis(`${G}: relates to a person and identifies them directly or indirectly.`, `${P}(c) names “physical address”.`, ANY),
  POSTAL_CODE: basis(`${G}: identifies indirectly, together with other details.`, `${P}(c) names “location information”.`, INDIRECT),
  LOCATION: basis(`${G}: identifies indirectly, together with other details.`, `${P}(c) names “location information”.`, INDIRECT),
  EMAIL: basis(`${G}: identifies a person directly or indirectly. General company addresses (info@…) don't.`, `${P}(c) names “e-mail address”.`, ANY),
  PHONE: basis(`${G}: identifies a person directly or indirectly.`, `${P}(c) names “telephone number”.`, ANY),
  NATIONAL_ID: basis(`${G} names “an identification number”; Art. 87 lets countries set extra rules for national ones.`, `${P}(c) names “any identifying number”.`, ANY),
  ID_NUMBER: basis(`${G} names “an identification number”.`, `${P}(c) names “any identifying number”.`, ANY),
  CASE_REF: basis(
    { level: 'partly', why: `Criminal cases: GDPR Art. 10 (convictions and offences). Others: personal data, ${G}.` },
    { level: 'partly', why: `Criminal cases: POPIA s. 26(b) (alleged offences and proceedings). Others: ${P}(c).` },
    { level: 'partly', why: 'Administrative and criminal cases: FADP Art. 5(c)(5), sensitive personal data. Civil cases: Art. 5(a).' },
  ),
  VEHICLE_PLATE: basis(`${G}: identifies the keeper indirectly, through the register.`, `${P}(c): an “identifying number” or other “particular assignment to the person”.`, INDIRECT),
  IBAN: basis(`${G}: identifies the account holder.`, `${P}(c) names “any identifying number”; s. 105 makes serious misuse of account numbers an offence.`, ANY),
  CREDIT_CARD: basis(`${G}: identifies the card holder.`, `${P}(c) names “any identifying number”; s. 105 makes serious misuse of account numbers an offence.`, ANY),
  FINANCIAL: basis(`${G}: a person's salary, rent or debt relates to them (economic identity). Amounts not about a person don't count.`, `${P}(b) names “financial … history”. Amounts not about a person or company don't count.`, `${F}: when the amount relates to a person.`),
  IP: basis(`${G} names “an online identifier”; Recital 30 names IP addresses. Also EU Court of Justice, C-582/14 (Breyer).`, `${P}(c) names “online identifier”.`, `${F}: when someone can be identified through it.`),
  URL: basis(`${G}: when the address points to a person (a profile or staff page).`, `${P}(c): an “online identifier”, when the address points to a person.`, `${F}: when the address points to a person.`),
  ORG: basis(null, `${P}: also protects an “identifiable, existing juristic person”, so companies too.`, null),
};
/** Why a law doesn't cover a type. */
export const NOT_COVERED: Partial<Record<EntityType, Partial<Record<JurisdictionId, string>>>> = {
  ORG: {
    gdpr: 'Not covered: GDPR Recital 14 leaves out companies, their name and contact details. A one-person business or a firm named after someone can still identify a person.',
    fadp: 'Not covered: FADP Art. 2(1) protects natural persons only. A one-person business or a firm named after someone can still identify a person.',
  },
};

/** Kinds of data a law names that limenn can't find yet; `strict`: with stricter rules. */
export const GAPS: { label: string; laws: JurisdictionId[]; strict: boolean }[] = [
  { label: 'Racial or ethnic origin', laws: ['gdpr', 'popia', 'fadp'], strict: true },
  { label: 'Political opinions', laws: ['gdpr', 'popia', 'fadp'], strict: true },
  { label: 'Religious or philosophical beliefs', laws: ['gdpr', 'popia', 'fadp'], strict: true },
  { label: 'Trade-union membership', laws: ['gdpr', 'popia', 'fadp'], strict: true },
  { label: 'Sex life or sexual orientation', laws: ['gdpr', 'popia', 'fadp'], strict: true },
  { label: 'Genetic data', laws: ['gdpr', 'popia', 'fadp'], strict: true },
  { label: 'Biometric data', laws: ['gdpr', 'popia', 'fadp'], strict: true },
  { label: 'Criminal convictions and offences (only case numbers are found)', laws: ['gdpr', 'popia', 'fadp'], strict: true },
  { label: 'Social assistance', laws: ['fadp'], strict: true },
  { label: 'Other private sphere', laws: ['fadp'], strict: true },
  { label: 'Gender, pregnancy, nationality, language, education, personal opinions, private letters', laws: ['popia'], strict: false },
];

/** The settings show the types in these groups, in this order. */
export const TYPE_GROUPS: { label: string; types: EntityType[] }[] = [
  { label: 'People', types: ['PERSON', 'DATE', 'MARITAL_STATUS', 'OCCUPATION', 'HEALTH'] },
  { label: 'Contact and places', types: ['ADDRESS', 'POSTAL_CODE', 'LOCATION', 'EMAIL', 'PHONE'] },
  { label: 'ID numbers and references', types: ['NATIONAL_ID', 'ID_NUMBER', 'CASE_REF', 'VEHICLE_PLATE'] },
  { label: 'Money', types: ['IBAN', 'CREDIT_CARD', 'FINANCIAL'] },
  { label: 'Online', types: ['IP', 'URL'] },
  { label: 'Companies', types: ['ORG'] },
];

/** Short names of the laws, for the small markers next to each type. */
export const LAW_SHORT: Record<JurisdictionId, string> = { gdpr: 'GDPR', popia: 'POPIA', fadp: 'FADP' };

/** Country flags for the column headers (emoji: drawn by the system font, nothing loaded). */
export const LAW_FLAG: Record<JurisdictionId, string> = { gdpr: '🇪🇺', popia: '🇿🇦', fadp: '🇨🇭' };

/** Recommended: every type replaced. An organisation's standard, when set, takes its place. */
export const DEFAULT_DISABLED: EntityType[] = [];

/** Same types switched off, in any order. */
export const sameTypes = (a: EntityType[], b: EntityType[]) => a.length === b.length && a.every((t) => b.includes(t));

/** The warning for switched-off personal data: a count and the first few, never the whole list. */
export function offWarning(off: EntityType[], label: (t: EntityType) => string, show = 3): { title: string; description: string } | null {
  if (!off.length) return null;
  if (off.length >= ALL_TYPES.length - 1) return { title: 'Protection is off', description: 'Personal data is sent to the assistant unchanged.' };
  const names = off.slice(0, show).map(label).join(', ') + (off.length > show ? ` and ${off.length - show} more` : '');
  return { title: `${off.length} kind${off.length === 1 ? ' is' : 's are'} sent unchanged`, description: `${names}: switched off, so the assistant sees them.` };
}

/** The laws in the order of the settings' columns. */
export const LAWS: JurisdictionId[] = ['gdpr', 'popia', 'fadp'];

/** The laws under which a type is personal data. */
export const lawsFor = (type: EntityType): JurisdictionId[] => LAWS.filter((l) => LAW_BASIS[type][l]);

/** Switched-off types to warn about: personal data under the organisation's law, or under every law if none is set. */
export const coveredTypes = (law?: JurisdictionId): EntityType[] => ALL_TYPES.filter((t) => (law ? LAW_BASIS[t][law] : lawsFor(t).length === LAWS.length));

const isType = (t: unknown): t is EntityType => ALL_TYPES.includes(t as EntityType);

/** The stored policy, with anything unknown dropped (it comes from the server, through the native side). */
export function parsePolicy(raw: unknown): OrgPolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const p: OrgPolicy = {};
  if (Array.isArray(o.disabledTypes)) p.disabledTypes = o.disabledTypes.filter(isType);
  if (o.locked === true) p.locked = true;
  if (o.jurisdiction === 'gdpr' || o.jurisdiction === 'popia' || o.jurisdiction === 'fadp') p.jurisdiction = o.jurisdiction;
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
