// Vehicle number plates (FADP, GDPR and POPIA all name them as identifying). Three ways in:
// 1. a plate shape distinctive enough on its own (Swiss canton + digits, German "M-AB 1234", French/Dutch hyphen
//    groups, Italian, Spanish, UK, South African province plates);
// 2. any plate-like code right after a plate label ("Kennzeichen", "plaque", "targa", "number plate" …);
// 3. a plate-like code with a vehicle word shortly before it ("Toyota Fortuner, EC 456-789").
// Spaces only between parts: a tab is a spreadsheet cell border, a line break a new row.
import type { Entity, RuleInfo } from './types';

const F = 'vehicle.ts';
/** Not a letter or digit on either side (also no hyphen, so "X-AB-123-CD-Y" isn't cut out of a longer code). */
const B = '(?<![\\p{L}\\p{N}-])';
const E = '(?![\\p{L}\\p{N}]|-[\\p{L}\\p{N}]|[.,]\\d)';
const re = (s: string) => new RegExp(B + s + E, 'gu');

const CANTONS = 'AG|AI|AR|BE|BL|BS|FR|GE|GL|GR|JU|LU|NE|NW|OW|SG|SH|SO|SZ|TG|TI|UR|VD|VS|ZG|ZH|FL';
/** Currencies and units that sit next to numbers like plate letters do: "CHF 100 000", "1000 CHF", "500 GB". */
const NOT_PLATE_WORD = /^(?:CHF|EUR|USD|GBP|ZAR|CAD|CNY|CZK|DKK|HKD|NOK|NZD|PLN|SEK|SGD|HUF|BRL|MXN|NGN|KWH|MWH|GB|MB|KB|TB|KM|KG|MG|ML|CM|MM|PS|KW|HP|NR|NO)$/;
const words = (m: string) => m.split(/[  ·-]+/);
const noUnits = (m: string) => !words(m).some((w) => NOT_PLATE_WORD.test(w));
const isYear = (d: string) => /^(?:19|20)\d{2}$/.test(d);

interface PlateRule {
  id: string;
  definition: string;
  examples: string[];
  conditions?: string;
  re: RegExp;
  validate?: (m: string) => boolean;
}

const SHAPES: PlateRule[] = [
  {
    id: 'plate-ch', definition: 'Swiss/Liechtenstein plate: canton + 3–6 digits', examples: ['ZH 123456', 'TI 98765', 'VD·452'],
    conditions: 'Four digits are skipped: "BE 2025" and "GE 1205" are years and postcodes far more often',
    re: re(`(?:${CANTONS})[ \\u00a0·]?\\d{3,6}`),
    validate: (m) => !/^[A-Z]{2}[  ·]?\d{4}$/.test(m),
  },
  {
    id: 'plate-de', definition: 'German plate: district (1–3 letters), hyphen, 1–2 letters, 1–4 digits, optional E/H', examples: ['M-AB 1234', 'HH-XY 99E', 'KA-C 12', 'B-MW1234'],
    conditions: 'Not a year as the number ("EU-US 2024"); not a currency or unit',
    re: re('[A-ZÄÖÜ]{1,3}-[A-Z]{1,2}[ -]?\\d{1,4}[EH]?'),
    validate: (m) => !isYear(m.replace(/^.*?(\d+)[EH]?$/, '$1')) && noUnits(m),
  },
  {
    id: 'plate-at', definition: 'Austrian plate: district (1–2 letters), hyphen, digits and letters', examples: ['W-12345 X', 'GU-123 AB', 'L-4711 B'],
    conditions: 'A postcode with country prefix ("A-1010 Wien", "CH-8001 Zürich") is not a plate',
    re: re('[A-Z]{1,2}-\\d{1,5}[ ]?[A-Z]{1,3}'),
    validate: (m) => !/^(?:A|D|F|I|CH|DE|AT|FL|LI)-\d{4,5}/.test(m) && noUnits(m),
  },
  {
    id: 'plate-hyphen-groups', definition: 'French (AB-123-CD) and Dutch plates: three hyphenated groups of letters or digits, 6–7 characters', examples: ['AB-123-CD', '12-ABC-3', 'GF-NV-45', '1-ABC-23'],
    conditions: 'Each group only letters or only digits; letters and digits both present; not a date',
    re: re('[A-Z0-9]{1,3}-[A-Z0-9]{2,3}-[A-Z0-9]{1,3}'),
    validate: (m) => {
      const g = m.split('-');
      const n = g.join('').length;
      return (n === 6 || n === 7) && g.every((x) => /^(?:[A-Z]+|\d+)$/.test(x)) && /[A-Z]/.test(m) && /\d/.test(m);
    },
  },
  {
    id: 'plate-it', definition: 'Italian plate (and French with spaces): 2 letters, 3 digits, 2 letters', examples: ['AB 123 CD', 'EX123YZ'],
    conditions: 'Not a currency or unit ("HD 500 GB")',
    re: re('[A-HJ-NPR-TV-Z]{2}[ ]?\\d{3}[ ]?[A-HJ-NPR-TV-Z]{2}'),
    validate: noUnits,
  },
  {
    id: 'plate-es', definition: 'Spanish plate: 4 digits, 3 consonants', examples: ['1234 BCD', '0425-KLM'],
    conditions: 'Not a currency or unit ("1000 CHF"); a year with a space ("2024 BMW") is skipped',
    re: re('\\d{4}[ -]?[BCDFGHJKLMNPRSTVWXYZ]{3}'),
    validate: (m) => noUnits(m) && !/^(?:19|20)\d{2} /.test(m),
  },
  {
    id: 'plate-uk', definition: 'UK plate: 2 letters, 2 digits, 3 letters', examples: ['AB12 CDE', 'LV71XYZ'],
    re: re('[A-Z]{2}\\d{2}[ ]?[A-Z]{3}'),
    validate: noUnits,
  },
  {
    id: 'plate-za-province', definition: 'South African plate with a province code at the end (GP, MP, NW, EC, FS, NC, ZN, L)', examples: ['BC 12 DE GP', 'ABC 123 MP', 'XYZ 789 L', 'BC12DEGP'],
    re: re('(?:[A-Z]{2}[ ]?\\d{2}[ ]?[A-Z]{2}|[A-Z]{3}[ ]?\\d{3})[ ]?(?:GP|MP|NW|EC|FS|NC|ZN|L)'),
    validate: noUnits,
  },
  {
    id: 'plate-za-region', definition: 'South African Western Cape (C…) and KwaZulu-Natal (N…) plates: digits in two groups', examples: ['CA 123-456', 'CY 12-345', 'ND 123-456', 'CAW 123 456'],
    conditions: 'Not a currency ("CHF 100 000", "NOK 1 500")',
    re: re('[CN][A-Z]{1,2}[ ]\\d{1,3}[- ]\\d{3}'),
    validate: noUnits,
  },
];

/** Labels after which a plate-like code is a plate, in English, German, French, Italian, Spanish, Dutch and Afrikaans. */
const LABEL =
  /(?<![\p{L}])(?:licen[cs]e[ \t]plate|number[ \t]plate|registration[ \t]plate|vehicle[ \t]registration|car[ \t]registration|(?:Kfz-|Auto|Fahrzeug|Polizei)?[Kk]ennzeichen|Nummernschild|Kontrollschild|plaque(?:[ \t]d['’]immatriculation)?|(?:num[ée]ro[ \t]d['’])?immatriculation|(?:numero[ \t]di[ \t])?targa|matr[ií]cula|kenteken|nommerplaat|registrasienommer)(?:[ \t](?:number|no\.?|nr\.?|nummer))?(?![\p{L}])[ \t]*[:#*=]?[ \t]*(?:(?:is|ist|lautet|est|è|es)[ \t]+)?/giu;
/** "Kennzeichen ZH 123456 parkiert": whole upper-case tokens joined by one space, hyphen or dot, up to 12 characters, with a digit. */
const LABELLED_VALUE = /^[A-ZÄÖÜ0-9]{1,8}(?![\p{L}\p{N}])(?:[ ·-][A-ZÄÖÜ0-9]{1,8}(?![\p{L}\p{N}]))*/u;

function labelledPlate(text: string, from: number): [number, number] | null {
  const m = LABELLED_VALUE.exec(text.slice(from, from + 40));
  if (!m) return null;
  let v = m[0];
  while (v.length > 12) {
    const cut = v.search(/[ ·-][^ ·-]*$/);
    if (cut <= 0) return null;
    v = v.slice(0, cut);
  }
  return /\d/.test(v) && !isYear(v) ? [from, from + v.length] : null;
}

// A plate-shaped code (letters + digits with a separator or a province code) with a vehicle word up to 60 characters
// before it: "registration EC 321-654", "Toyota Fortuner, EC 456-789", "ND 12345".
const PLATE = /(?<![\p{L}\p{N}])[A-Z]{1,3} ?\d{2,6}(?:[ -]\d{2,4})?(?: [A-Z]{1,3}){0,2}(?![\p{L}\p{N}]|-\d)/gu;
const VEHICLE_CONTEXT = /(?:vehicle|registration|reg\.|plate|car\b|bakkie|Toyota|Suzuki|Volkswagen|VW|BMW|Mercedes|Ford|Nissan|Hyundai|Kia|Honda|Mazda|Renault|Fahrzeug|Kennzeichen|Auto|véhicule|plaque|immatriculation|veicolo|targa|matrícula|kenteken)/i;

export function detectVehiclePlates(text: string): Entity[] {
  const out: Entity[] = [];
  const add = (start: number, end: number, score: number) => out.push({ start, end, text: text.slice(start, end), type: 'VEHICLE_PLATE', source: 'regex', score });
  for (const r of SHAPES) {
    r.re.lastIndex = 0;
    for (const m of text.matchAll(r.re)) if (!r.validate || r.validate(m[0])) add(m.index!, m.index! + m[0].length, 0.9);
  }
  LABEL.lastIndex = 0;
  for (const m of text.matchAll(LABEL)) {
    const span = labelledPlate(text, m.index! + m[0].length);
    if (span) add(span[0], span[1], 1);
  }
  PLATE.lastIndex = 0;
  for (const m of text.matchAll(PLATE)) {
    const v = m[0];
    if (!/\d/.test(v) || !/[A-Z]/.test(v) || !/[ -]/.test(v) || /^(?:ISO|EN|DIN|IEC|RFC|CVE|ART|Rule|Unit|Page|No|Nr)\b/i.test(v) || !noUnits(v)) continue;
    if (VEHICLE_CONTEXT.test(text.slice(Math.max(0, m.index! - 60), m.index!))) add(m.index!, m.index! + v.length, 0.9);
  }
  return out;
}

export const VEHICLE_CATALOG: RuleInfo[] = [
  ...SHAPES.map((r) => ({ ...r, group: 'detect' as const, type: 'VEHICLE_PLATE', file: F })),
  {
    id: 'plate-labelled', group: 'detect', type: 'VEHICLE_PLATE', file: F,
    definition: 'Plate-like code after a plate label (EN, DE, FR, IT, ES, NL, AF)',
    examples: ['license plate K4R-278', 'Kennzeichen ZH 123456', 'plaque VD 4521', 'targa AB 123 CD', 'kenteken 12-ABC-3'],
    conditions: 'Upper-case tokens, up to 12 characters, with a digit; not a bare year',
    re: LABEL,
  },
  {
    id: 'plate-context', group: 'detect', type: 'VEHICLE_PLATE', file: F,
    definition: 'Plate-shaped code with a vehicle word (registration, Toyota, Kennzeichen …) up to 60 characters before',
    examples: ['EC 321-654', 'CA 123-456', 'YZ 14 NH GP', 'ND 12345'],
    conditions: 'Letters + digits with a separator; spaces only', re: PLATE,
  },
  { id: 'plate-context-words', group: 'detect', type: 'VEHICLE_PLATE', file: F, definition: 'Vehicle words that make a plate-shaped code a plate', examples: ['registration', 'Toyota', 'Kennzeichen', 'bakkie'], re: VEHICLE_CONTEXT },
];
