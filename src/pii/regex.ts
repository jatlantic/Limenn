import { detectFinancial, type FinancialPolicy } from './finance';
import { detectDemographic } from './demographic';
import { detectHealth } from './health';
import { detectVehiclePlates } from './vehicle';
import { detectAddresses, detectBuildings, detectByColumn, detectDates, detectIds, detectPeopleAndOrgs } from './structured';
import type { Entity, EntityType, RuleInfo } from './types';

interface Rule {
  type: EntityType;
  id: string;
  definition: string;
  examples: string[];
  conditions?: string;
  re: RegExp;
  /** Optional checksum / sanity validation on the matched text. */
  validate?: (m: string) => boolean;
  /** Use a capture group instead of the whole match. */
  group?: number;
}

const digits = (s: string) => s.replace(/\D/g, '');

/** Spaces within one line: everything \s matches except tab and line breaks. */
const HSPACE = ' \\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000\\ufeff';
/**
 * The same pattern with \s limited to spaces within a line. A tab separates table cells and a line break separates
 * rows (spreadsheets, Word tables), so a phone number or ID must not run into the next cell or row.
 */
export function sameLine(re: RegExp): RegExp {
  let out = '';
  let inClass = false;
  const src = re.source;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      const n = src[i + 1];
      out += n === 's' ? (inClass ? HSPACE : `[${HSPACE}]`) : c + n;
      i++;
    } else {
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      out += c;
    }
  }
  return new RegExp(out, re.flags);
}

/** Types whose value is a number: a cell border inside keeps the cell with the most digits. */
const NUMBERISH = new Set<EntityType>(['PHONE', 'ID_NUMBER', 'NATIONAL_ID', 'IBAN', 'CREDIT_CARD', 'POSTAL_CODE', 'CASE_REF', 'VEHICLE_PLATE', 'IP', 'FINANCIAL', 'DATE']);

/**
 * A detection that still spans a tab (cell border) keeps one cell: for numbers the one with the most digits, for
 * names, companies and addresses the last one, where their anchor is ("Heutige Adresse⇥Talstrasse 105").
 */
function withinCell(e: Entity): Entity | null {
  if (!e.text.includes('\t')) return e;
  const parts: [number, string][] = [];
  let pos = 0;
  for (const part of e.text.split('\t')) {
    if (/[\p{L}\p{N}]/u.test(part)) parts.push([pos, part]);
    pos += part.length + 1;
  }
  if (!parts.length) return null;
  const digits = (t: string) => t.replace(/\D/g, '').length;
  const [at, best] = NUMBERISH.has(e.type) ? parts.reduce((x, y) => (digits(y[1]) > digits(x[1]) ? y : x)) : parts[parts.length - 1];
  const text = best.trim();
  const start = e.start + at + best.indexOf(text);
  return { ...e, start, end: start + text.length, text };
}

/** 13 plain digits shaped like a South African ID number (birth date, citizenship, Luhn). */
const isZaId = (m: string) => /^\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{4}[01][89]\d$/.test(m) && luhn(m);

export function luhn(num: string): boolean {
  const d = digits(num);
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = +d[d.length - 1 - i];
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const re = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of re) {
    const v = ch >= 'A' ? (ch.charCodeAt(0) - 55).toString() : ch;
    for (const c of v) rem = (rem * 10 + +c) % 97;
  }
  return rem === 1;
}

/** Swiss AHV/AVS number 756.XXXX.XXXX.XX with EAN-13 check digit. */
export function ahvValid(raw: string): boolean {
  const d = digits(raw);
  if (d.length !== 13 || !d.startsWith('756')) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += +d[i] * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === +d[12];
}

// Standards, products and units that look like codes: ISO27001, COVID-19, SHA256, H264, RTX4090, Q2-2023
const CODE_WORDS = /^(?:ISO|DIN|IEC|EN|RFC|CVE|ECLI|COVID|SARS|SHA|MD5|UTF|H26|RTX|GTX|GPT|DDR|USB|PCIE|LTE|ART|RSA|AES|TLS|Q[1-4]-|FY|CHF|EUR|USD|GBP)/;

// Codes that identify banks, securities or message formats rather than people, and timestamps:
// CH-8001 (postcode) · DEUTDEFF500 (BIC) · DE0008471021 (ISIN) · MT202COV (SWIFT) · 2022-02-16T10
const NOT_PERSONAL_CODE = /^(?:[A-Z]{1,2}-\d{4,5}|[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?|[A-Z]{2}[A-Z0-9]{9}\d|MT\d{3}[A-Z]*|\d{4}-\d{2}-\d{2}T\d{2})$/;
const MONTHS =
  'Jan(?:uar|uary)?|Feb(?:ruar|ruary)?|Mär(?:z)?|Mar(?:ch)?|Apr(?:il)?|Mai|May|Jun(?:i|e)?|Jul(?:i|y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Okt(?:ober)?|Oct(?:ober)?|Nov(?:ember)?|Dez(?:ember)?|Dec(?:ember)?';

const L = "A-Za-zÄÖÜäöüßéèàç"; // letters incl. umlauts/accents
const ADDRESS_RES = [
  // compound German street names: "Bahnhofstrasse 12", "Rosenweg 3a"
  `[A-ZÄÖÜ][${L}-]*(?:strasse|straße|str\\.|gasse|weg|platz|allee|ring|rain|halde|graben)\\s\\d{1,4}[a-z]?`,
  // separate-word: "Sankt Leonhard Strasse 5", "Lake Road 12"
  `(?:[A-ZÄÖÜ][${L}-]+\\s){1,2}(?:Strasse|Straße|Street|Road|Avenue|Lane|Drive)\\s\\d{1,4}[a-z]?`,
  // English number-first: "221B Baker Street"
  `\\d{1,4}[A-Za-z]?\\s(?:[A-Z][${L}-]+\\s){1,2}(?:Street|St\\.|Road|Rd\\.|Avenue|Ave\\.|Lane|Drive|Boulevard|Blvd\\.)`,
  // French/Italian: "Rue du Lac 4", "Via Cantonale 10"
  `(?:Rue|Avenue|Chemin|Route|Via)\\s(?:de la |du |des |de |d'|della )?[A-ZÄÖÜ][${L}-]+\\s\\d{1,4}[a-z]?`,
];

const RULES: Rule[] = ([
  // Unicode letters on both sides of the @: "hadivià@aol.com", "info@societe-expédition.fr"
  { type: 'EMAIL', id: 'email', definition: 'E-mail address; letters with accents allowed on both sides of the @', examples: ['hadivià@aol.com', 'anna.meier@example.ch'], re: /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}(?![\p{L}\p{N}])/gu },
  // Standards and schema hosts (XML namespaces, schema locations) are not personal: w3.org, schemas.*, purl.org …
  { type: 'URL', id: 'url-http', definition: 'Web link with http(s)', examples: ['https://anna-meier.ch/cv'], conditions: 'Standard and schema hosts (w3.org, schemas.*, purl.org, example.com …) are not personal', re: /\bhttps?:\/\/[^\s<>"')\]]+/g, validate: (m) => !/^https?:\/\/(?:www\.)?(?:w3\.org|schemas\.[^/]+|purl\.org|fpml\.org|xmlns\.[^/]+|json-schema\.org|ietf\.org|iso\.org|schema\.org|ogp\.me|example\.(?:com|org|net))(?:\/|$)/i.test(m) },
  // Personal profiles without a scheme: linkedin.com/in/…, github.com/…, www.anna-meier.ch
  { type: 'URL', id: 'url-profile', definition: 'Personal profile link without a scheme (LinkedIn, GitHub, Xing, Instagram, X, Facebook …)', examples: ['linkedin.com/in/anna-meier', 'github.com/annameier'], re: /\b(?:www\.)?(?:linkedin\.com\/in|github\.com|gitlab\.com|xing\.com\/profile|behance\.net|instagram\.com|x\.com|twitter\.com|facebook\.com)\/[A-Za-z0-9_.%-]+\/?/g },
  { type: 'URL', id: 'url-www', definition: 'www. host with a hyphenated, personal-looking name', examples: ['www.anna-meier.ch'], re: /\bwww\.[a-z0-9]+(?:-[a-z0-9]+)+\.[a-z]{2,6}(?:\/[^\s<>"')\]]*)?/g },
  { type: 'IBAN', id: 'iban', definition: 'IBAN with a valid check (mod 97)', examples: ['CH93 0076 2011 6238 5295 7'], conditions: 'Mod-97 check digits must be valid', re: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, validate: ibanValid },
  // A labelled IBAN is personal even when its check digits are wrong (typos, sample data): "IBAN: DE12 3456 7890 …"
  { type: 'IBAN', id: 'iban-labelled', definition: 'IBAN after the word IBAN, also with wrong check digits (typos, sample data)', examples: ['IBAN: DE12 3456 7890 1234 5678 90'], re: /\bIBAN\)?\s?[:#]?\s*([A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){1,7}(?: ?[A-Z0-9]{1,4})?)\b/g, group: 1 },
  { type: 'NATIONAL_ID', id: 'ahv', definition: 'Swiss AHV/AVS number 756.XXXX.XXXX.XX', examples: ['756.1234.5678.97'], conditions: 'EAN-13 check digit must be valid', re: /\b756[.\s]?\d{4}[.\s]?\d{4}[.\s]?\d{2}\b/g, validate: ahvValid },
  // Written with separators, 756.XXXX.XXXX.XX is unmistakably an AHV number, even with a wrong check digit.
  { type: 'NATIONAL_ID', id: 'ahv-separated', definition: 'AHV number written with separators: unmistakable even with a wrong check digit', examples: ['756.1111.2222.33'], re: /\b756([.-])\d{4}\1\d{4}\1\d{2}\b/g },
  { type: 'NATIONAL_ID', id: 'us-ssn', definition: 'US Social Security number', examples: ['123-45-6789'], re: /\b\d{3}-\d{2}-\d{4}\b/g }, // US SSN
  // South African company / close corporation registration number: 2016/495765/07
  { type: 'ID_NUMBER', id: 'za-company-reg', definition: 'South African company / close corporation registration number YYYY/NNNNNN/NN', examples: ['2016/495765/07', '1994/065980/07'], re: /\b(?:18|19|20)\d{2}\/\d{6}\/\d{2}\b/g },
  // South African ID: YYMMDD, 4 digits, citizenship 0/1, 8 or 9, Luhn check. Taken before the card rule, which the
  // same 13 digits would also pass.
  { type: 'NATIONAL_ID', id: 'za-id', definition: 'South African ID number: birth date YYMMDD, 4 digits, citizenship 0/1, 8/9, Luhn check', examples: ['8001015009087'], conditions: 'Valid date and Luhn check', re: /\b\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{4}[01][89]\d\b/g, validate: luhn },
  { type: 'CREDIT_CARD', id: 'card-luhn', definition: 'Card number, 13–19 digits with a valid Luhn check', examples: ['4532 0151 1283 0366'], conditions: 'Luhn check must be valid; not a South African ID number', re: /\b(?:\d[ -]?){12,18}\d\b/g, validate: (m) => luhn(m) && !isZaId(m) },
  // Card-shaped groups count without the Luhn check: 4532 1187 6548 3951 · 3756 123456 78901 · 3494-4142-6960-097
  { type: 'CREDIT_CARD', id: 'card-groups', definition: 'Card-shaped digit groups 4-4-4-3/4, counted without the Luhn check', examples: ['4532 1187 6548 3951', '3494-4142-6960-097'], re: /(?<![\d.,-])[2-6]\d{3}([ -])\d{4}\1\d{4}\1\d{3,4}(?![\d-]|[.,]\d)/g },
  { type: 'CREDIT_CARD', id: 'card-amex', definition: 'American Express-shaped groups 4-6-5', examples: ['3756 123456 78901'], re: /(?<![\d.,-])3\d{3}([ -])\d{6}\1\d{5}(?![\d-]|[.,]\d)/g },
  // …and so does any 12–19-digit number right after a card label: "Numero Carta: 1234 5678 9012 3456"
  {
    type: 'CREDIT_CARD', id: 'card-labelled', definition: '12–19 digits right after a card label', examples: ['Numero Carta: 1234 5678 9012 3456', 'card number 1234 5678 9012'],
    re: /(?:card|Karte|Kreditkarte|carte|carta|tarjeta|Visa|Mastercard|Amex|CC)(?:[ \t]?(?:number|nummer|nr\.?|no\.?|numéro|numero|n°))?[^\n\d]{0,12}?((?:\d[ -]?){11,18}\d)(?![\d-])/gi,
    group: 1,
  },
  {
    type: 'PHONE', id: 'phone', definition: 'Phone number, international or national', examples: ['+41 79 123 45 67', '+27 73 133 2396', '084-712-4898', '(555) 123-4567'], conditions: '9–15 digits',
    // +41 79 123 45 67, 0041 44 ..., 079 123 45 67, +49 (0)30 1234567, (555) 123-4567
    re: /(?<![\w.])(?:(?:\+|00)\d{1,3}[\s./-]?(?:\(0\)[\s./-]?)?|0)(?:\(?\d{1,4}\)?[\s./-]?){2,5}\d{2,4}(?!\w|\.\d)|\(\d{3}\)\s?\d{3}-\d{4}\b|\b\d{3}[-.]\d{3}[-.]\d{4}\b/g,
    validate: (m) => {
      const n = digits(m).length;
      return n >= 9 && n <= 15;
    },
  },
  { type: 'IP', id: 'ipv4', definition: 'IPv4 address', examples: ['192.168.1.20'], re: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g },
  { type: 'IP', id: 'ipv6', definition: 'IPv6 address, full form', examples: ['2001:0db8:85a3:0000:0000:8a2e:0370:7334'], re: /\b(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}\b/g },
  // compressed IPv6: 2001:db8::1, fe80::1ff:fe23:4567:890a
  { type: 'IP', id: 'ipv6-short', definition: 'IPv6 address, compressed form', examples: ['2001:db8::1', 'fe80::1ff:fe23:4567:890a'], conditions: 'Must contain :: and a group of 3+ hex digits', re: /(?<![\w:])(?:[0-9a-fA-F]{1,4}:){1,6}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,5})?(?![\w:])/g, validate: (m) => /[0-9a-fA-F]{3}/.test(m) && m.includes('::') },
  { type: 'DATE', id: 'date-numeric', definition: 'Date day.month.year (also / and -)', examples: ['05.01.2026', '3/4/2025'], re: /\b(?:0?[1-9]|[12]\d|3[01])[./-](?:0?[1-9]|1[0-2])[./-](?:19|20)\d{2}\b/g },
  { type: 'DATE', id: 'date-iso', definition: 'ISO date year-month-day', examples: ['2026-03-01'], re: /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b/g },
  { type: 'DATE', id: 'date-day-month', definition: 'Date day month-name year (DE/EN)', examples: ['3 March 2026', '20. Januar 2025'], re: new RegExp(`\\b(?:0?[1-9]|[12]\\d|3[01])\\.?\\s(?:${MONTHS})\\.?\\s(?:19|20)\\d{2}\\b`, 'g') },
  { type: 'DATE', id: 'date-month-day', definition: 'Date month-name day, year (EN)', examples: ['March 3, 2026', 'September 24th, 2026'], re: new RegExp(`\\b(?:${MONTHS})\\.?\\s(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?,?\\s(?:19|20)\\d{2}\\b`, 'g') },
  { type: 'ADDRESS', id: 'street', definition: 'Street and house number: German compound streets, Street/Road/Avenue/Lane/Drive + number, number-first English/ZA streets, French/Italian streets', examples: ['Bahnhofstrasse 12', 'Lake Road 12', '16 Kudu Street', '221B Baker Street', 'Rue du Lac 4', 'Via Cantonale 10'], re: new RegExp(`(?<![${L}0-9])(?:${ADDRESS_RES.join('|')})(?![${L}0-9])`, 'g') },
  {
    type: 'POSTAL_CODE', id: 'postcode-place', definition: 'CH/AT 4-digit or DE 5-digit postcode followed by a capitalised place', examples: ['8001 Zürich', 'CH-9000 St. Gallen', '10115 Berlin'], conditions: 'Space only between code and place (a tab is a cell border)',
    // CH/AT 4-digit or DE 5-digit followed by a capitalised place name: "8001 Zürich", "CH-9000 St. Gallen"
    // A space only: a tab separates spreadsheet cells ("00186<TAB>Payment" is a reference next to a description).
    re: /\b(?:(?:CH|D|DE|A|AT)-)?\d{4,5} (?:St\. )?[A-ZÄÖÜ][a-zäöüéè]+(?: [A-ZÄÖÜ][a-zäöüéè]+)?(?![\p{L}])/gu,
  },
  // Bank/payment references made of slash-separated parts: "3201/KAL/001869", "0012/AB/77341" (one identifier, not a
  // phone number and a postcode).
  { type: 'ID_NUMBER', id: 'payment-ref', definition: 'Bank/payment reference made of slash-separated parts', examples: ['3201/KAL/001869'], re: /(?<![\p{L}\p{N}/])\d{2,6}\/[A-Z]{2,6}\/\d{3,10}(?![\p{N}/])/gu },
  // Long digit runs are identifiers (account, customer, tax numbers) when they are not amounts, phones or dates.
  { type: 'ID_NUMBER', id: 'long-digits', definition: 'Long digit run (9–19 digits): account, customer or tax numbers', examples: ['705077123456'], conditions: 'Not inside an amount, phone or date', re: /(?<![\p{L}\p{N}.,'’/+-])\d{9,19}(?![\p{L}\p{N}]|[.,'’]\d)/gu },
  // UUIDs and device/user identifiers: e4a8e5b2-5c3d-497f-9d2c-1b66c4b923a1 · a2b4c6d8e0f2a4b6c8d0e2f4a6b8c0d2
  { type: 'ID_NUMBER', id: 'uuid', definition: 'UUID / device or user identifier', examples: ['e4a8e5b2-5c3d-497f-9d2c-1b66c4b923a1'], re: /\b[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}\b/gi },
  {
    type: 'ID_NUMBER', id: 'hex-token', definition: 'Lowercase token of 16+ letters and digits (keys, user IDs)', examples: ['a2b4c6d8e0f2a4b6c8d0e2f4'], conditions: 'At least 4 digits and 4 letters',
    re: /(?<![\p{L}\p{N}])[0-9a-z]{16,}(?![\p{L}\p{N}])/gu,
    validate: (m) => (m.match(/\d/g) ?? []).length >= 4 && (m.match(/[a-z]/g) ?? []).length >= 4,
  },
  // Upper-case codes mixing letters and digits: D9QCBRN6LB · BW95664TX · H2347624 · C64-5447-393 · ENG-NY-20230849
  {
    type: 'ID_NUMBER', id: 'upper-code', definition: 'Upper-case code mixing letters and digits', examples: ['D9QCBRN6LB', 'BW95664TX', 'C64-5447-393'], conditions: 'Not a standard, unit, BIC, ISIN or SWIFT code (see code-words, not-personal-code)',
    re: /(?<![\p{L}\p{N}\-/.])[A-Z0-9]{1,20}(?:-[A-Z0-9]{2,10}){0,4}(?![\p{L}\p{N}]|-\w)/gu,
    validate: (m) => {
      const d = (m.match(/\d/g) ?? []).length;
      const l = (m.match(/[A-Z]/g) ?? []).length;
      if (!l || !d || CODE_WORDS.test(m) || NOT_PERSONAL_CODE.test(m)) return false;
      return m.includes('-') ? d >= 4 && m.length >= 7 : d >= 2 && l >= 1 && m.length >= 8 && !/^[A-Z]+\d{1,2}$/.test(m);
    },
  },
  // ECHR-style application numbers: "application no. 32340/96", "(47676/99)"
  { type: 'ID_NUMBER', id: 'echr-number', definition: 'ECHR-style application number', examples: ['application no. 32340/96'], re: /(?<![\p{N}/.])\d{4,6}\/(?:\d{2}|(?:19|20)\d{2})(?![\p{N}/])/gu },
  {
    type: 'ID_NUMBER', id: 'labelled-id', definition: 'Identifier after a label such as Patient-Nr., Policy No, Kundennummer, Customer ID', examples: ['Patient-Nr. 48213', 'Policy No: AB-1234-XY', 'Kundennummer 99812'], conditions: 'The value must contain a digit',
    // labelled identifiers: "Patient-Nr. 48213", "Policy No: AB-1234-XY", "Kundennummer 99812"
    re: /\b(?:(?:Patienten|Patient|Kunden|Versicherten|Mitarbeiter|Personal|Policen|Vertrags|Fall|Akten|Konto|Customer|Policy|Case|Account|Member|Employee|Passport|Pass|Steuer|Tax|User|Device|Medical[ \t]Record|Record|Driver'?s?[ \t]License|License|Licence|Certificate|National)[-\s_]?(?:nummer|nr\.?|no\.?|number|identifier|id|ID)|MRN|SSN)(?![\p{L}])[:\s#*|"'=]*([A-Z0-9][A-Z0-9-/.]{3,})/giu,
    group: 1,
    validate: (m) => /\d/.test(m), // "| Employee ID | Name |" is a table header
  },
] as Rule[]).map((r) => ({ ...r, re: sameLine(r.re) }));

// Self-introductions catch names even when typed in lowercase ("my name is max mustermann"),
// which the cased BERT model misses.
const NAME_INTRO =
  /\b(?:my name is|my name's|i am called|i'm called|call me|named|mein name ist|ich heisse|ich heiße|mein name lautet|je m'appelle|mon nom est|mi chiamo|il mio nome è)\s+((?:[\p{L}][\p{L}'-]+)(?:\s+[\p{L}][\p{L}'-]+){0,2})/giu;
const NAME_STOP = new Set(
  'and und et e or oder from aus von de da di at in bei with mit i ich je io tell me him her his ihm ihr sein about über and, but aber please bitte is ist am bin was war the der die das le la il'.split(' '),
);

function detectNameIntros(text: string): Entity[] {
  const out: Entity[] = [];
  for (const m of text.matchAll(NAME_INTRO)) {
    const words = m[1].split(/\s+/);
    const keep: string[] = [];
    for (const w of words) {
      if (NAME_STOP.has(w.toLowerCase())) break;
      keep.push(w);
    }
    if (!keep.length) continue;
    const value = keep.join(' ');
    const start = m.index! + m[0].length - m[1].length;
    out.push({ start, end: start + value.length, text: value, type: 'PERSON', source: 'regex', score: 0.95 });
  }
  return out;
}

export function detectRegex(text: string, opts: { financialPolicy?: FinancialPolicy } = {}): Entity[] {
  // Plates first: a plate and an ID rule finding the same span keep the plate (the merge is stable for equal spans).
  const out: Entity[] = [
    ...detectVehiclePlates(text),
    ...detectNameIntros(text),
    ...detectDates(text),
    ...detectIds(text),
    ...detectPeopleAndOrgs(text),
    ...detectAddresses(text),
    ...detectByColumn(text),
    ...detectBuildings(text),
    ...detectHealth(text),
    ...detectDemographic(text),
    ...detectFinancial(text, opts.financialPolicy),
  ];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (const m of text.matchAll(rule.re)) {
      let value = m[0];
      let start = m.index!;
      if (rule.group) {
        const g = m[rule.group];
        if (!g) continue;
        start += m[0].lastIndexOf(g);
        value = g;
      }
      value = value.replace(/[.,;:]+$/, '');
      if (rule.validate && !rule.validate(value)) continue;
      out.push({ start, end: start + value.length, text: value, type: rule.type, source: 'regex', score: 1 });
    }
  }
  return out.map(withinCell).filter((e): e is Entity => e !== null);
}

// ---------------------------------------------------------------- catalog (Rules sheet)

export const REGEX_CATALOG: RuleInfo[] = [
  ...RULES.map((r) => ({ id: r.id, group: 'detect' as const, type: r.type, file: 'regex.ts', definition: r.definition, examples: r.examples, conditions: r.conditions, re: r.re, validate: r.validate })),
  { id: 'name-intro', group: 'detect', type: 'PERSON', file: 'regex.ts', definition: 'Name after a self-introduction, also typed in lowercase', examples: ['my name is max mustermann', 'je m\'appelle Julie Favre', 'mi chiamo Marco Rossi'], conditions: 'Stops at function words (and, from, please …)', re: NAME_INTRO },
  { id: 'code-words', group: 'exclude', type: 'ID_NUMBER', file: 'regex.ts', definition: 'Standards, products and units that look like codes are not identifiers', examples: ['ISO27001', 'COVID-19', 'SHA256', 'RTX4090'], re: CODE_WORDS },
  { id: 'not-personal-code', group: 'exclude', type: 'ID_NUMBER', file: 'regex.ts', definition: 'Codes of banks, securities and message formats, and timestamps: not personal', examples: ['CH-8001', 'DEUTDEFF500', 'DE0008471021', 'MT202COV', '2022-02-16T10'], re: NOT_PERSONAL_CODE },
];
