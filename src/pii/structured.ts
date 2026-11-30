// Extra structured detectors: dates in more languages/styles, identifiers (labelled and code-shaped),
// and person/organisation patterns that the cased NER model misses (lowercase chat names, ALL-CAPS headers,
// sign-offs, "SURNAME, Firstname", clinics, companies by legal form).
import { isPublicTerm } from './public-terms';
import type { Entity, EntityType, RuleInfo } from './types';

const e = (text: string, start: number, end: number, type: EntityType, score = 0.95): Entity => ({
  start,
  end,
  text: text.slice(start, end),
  type,
  source: 'regex',
  score,
});

// ---------------- dates ----------------

const MONTH_NAMES = [
  // de / en
  'Januar', 'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
  'January', 'February', 'March', 'May', 'June', 'July', 'October', 'December',
  // fr
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
  // it
  'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
];
const MONTH_ABBR = ['Jan', 'Feb', 'Mär', 'Mar', 'Apr', 'Jun', 'Jul', 'Aug', 'Sep', 'Sept', 'Okt', 'Oct', 'Nov', 'Dez', 'Dec', 'janv', 'févr', 'fév', 'avr', 'juil', 'déc', 'gen', 'giu', 'lug', 'ott', 'dic'];
const MONTH = `(?:${[...MONTH_NAMES].sort((a, b) => b.length - a.length).join('|')}|(?:${MONTH_ABBR.join('|')})\\.?)`;
const DAY = '(?:0?[1-9]|[12]\\d|3[01])';
const ORD = '(?:\\.|er|e|st|nd|rd|th|°)?';
const YEAR = '(?:19|20)\\d{2}';
const NB = '(?<![\\p{L}\\p{N}])';
const NA = '(?![\\p{L}\\p{N}])';

const DATE_RES = [
  // 20 mars 2026 · 1er août 2025 · 24th September 2026 · 3. März · il 3 marzo
  new RegExp(`${NB}${DAY}${ORD}\\s?(?:de\\s|of\\s)?${MONTH}(?:,?\\s${YEAR})?${NA}`, 'giu'),
  // September 24th, 2026 · July 11, 1974 · March 3rd
  new RegExp(`${NB}${MONTH}\\s${DAY}(?:st|nd|rd|th)?(?:,?\\s${YEAR})?${NA}`, 'gu'),
  // 05.01.26 · 27/10/93 (2-digit year)
  new RegExp(`(?<![\\p{L}\\p{N}.])${DAY}[./](?:0?[1-9]|1[0-2])[./]\\d{2}(?![\\d./])`, 'gu'),
  // US 01/16/2026
  new RegExp(`${NB}(?:0?[1-9]|1[0-2])/${DAY}/${YEAR}${NA}`, 'gu'),
  // 2026/03/01
  new RegExp(`${NB}${YEAR}/(?:0?[1-9]|1[0-2])/${DAY}${NA}`, 'gu'),
  // US short 3/14/26
  new RegExp(`(?<![\\p{L}\\p{N}./])(?:0?[1-9]|1[0-2])/(?:1[3-9]|2\\d|3[01])/\\d{2}(?![\\d./])`, 'gu'),
  // month/year periods (CVs, contracts): 03/2019, 3.2019, März 2019, mars 2019, marzo 2019
  new RegExp(`(?<![\\p{L}\\p{N}./])(?:0?[1-9]|1[0-2])[./](?:19|20)\\d{2}(?![\\d./])`, 'gu'),
  new RegExp(`${NB}(?:${[...MONTH_NAMES].sort((a, b) => b.length - a.length).join('|')})\\s${YEAR}${NA}`, 'giu'),
];

// A bare year is a quasi-identifier when the context makes it a date about someone:
// "born in 1974", "seit 2019", "depuis 2015", "between 1982 and 1984", "1982–1984", "zwischen 1982 und 1984".
const Y = '(?:19|20)\\d{2}';
const YEAR_CONTEXT = new RegExp(
  `${NB}(?:born in|born|since|until|till|from|in|during|geboren|seit|bis|von|im jahr|im jahre|ab|né en|née en|nés en|depuis|jusqu'en|en|dès|nato nel|nata nel|dal|fino al|nel|durante)[ \\t]+(${Y})${NA}`,
  'giu',
);
const YEAR_RANGE = new RegExp(
  `${NB}(?:between[ \\t]+${Y}[ \\t]+and[ \\t]+${Y}|zwischen[ \\t]+${Y}[ \\t]+und[ \\t]+${Y}|entre[ \\t]+${Y}[ \\t]+et[ \\t]+${Y}|tra[ \\t]+il[ \\t]+${Y}[ \\t]+e[ \\t]+il[ \\t]+${Y}|${Y}[ \\t]?[–-][ \\t]?(?:${Y}|\\d{2}))${NA}`,
  'giu',
);

export function detectDates(text: string): Entity[] {
  const out: Entity[] = [];
  YEAR_RANGE.lastIndex = 0;
  for (const m of text.matchAll(YEAR_RANGE)) {
    // keep only the years ("between 1982 and 1984" → two DATE spans) so the sentence stays readable
    for (const y of m[0].matchAll(/(?:19|20)\d{2}|(?<=[–-][ \t]?)\d{2}(?!\d)/g)) out.push(e(text, m.index! + y.index!, m.index! + y.index! + y[0].length, 'DATE', 0.85));
  }
  YEAR_CONTEXT.lastIndex = 0;
  for (const m of text.matchAll(YEAR_CONTEXT)) {
    const s = m.index! + m[0].lastIndexOf(m[1]);
    out.push(e(text, s, s + 4, 'DATE', 0.8));
  }
  for (const re of DATE_RES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      // "Mai" / "mars" / "May" alone are common words; a bare "3 Mai" still counts, a month name alone never matches.
      out.push(e(text, m.index!, m.index! + m[0].length, 'DATE'));
    }
  }
  return out;
}

// ---------------- identifiers ----------------

const ID_LABELS = [
  'Rechnung(?:s)?', 'Invoice', 'Facture', 'Fattura', 'Bestell(?:ung)?', 'Order', 'Commande', 'Ordine', 'Auftrag(?:s)?', 'Ticket', 'Case', 'Fall', 'Dossier',
  'Pratica', 'Referenz', 'Ref\\.?', 'Réf\\.?', 'Riferimento', 'Rif\\.?', 'Kunden', 'Customer', 'Client', 'Cliente', 'Patient(?:en)?', 'Paziente', 'Matricule',
  'Matricola', 'Personal', 'Mitarbeiter', 'Employee', 'Staff', 'Vertrag(?:s)?', 'Contrat', 'Contract', 'Contratto', 'Police', 'Policy', 'Polizza', 'Policen',
  'Schaden(?:s)?', 'Claim', 'Sinistre', 'Sinistro', 'Mandat', 'Mandats', 'Akte', 'Akten', 'Konto', 'Account', 'Compte', 'Conto', 'Mitglied(?:s)?', 'Member',
  'Membre', 'Versicherten', 'Versicherungs', 'Assuré', 'Assicurato', 'Steuer', 'Tax', 'Fiscal', 'Contribuable', 'Contribuente', 'Passport', 'Pass', 'Passeport',
  'Passaporto', 'Ausweis', 'ID', 'Carte', 'Karte', 'Tessera', 'Kennzeichen', 'Plaque', 'Targa', 'Immatriculation', 'Fahrzeug', 'Vehicle', 'Véhicule', 'Veicolo',
  'Versichertenkarte', 'Krankenkassen', 'Insurance', 'Assurance', 'Assicurazione', 'Aktenzeichen', 'Geschäfts', 'Verfahrens', 'Procédure', 'Procedura',
  'Patient\\(e\\)', 'Sendung(?:s)?', 'Tracking', 'Lieferschein', 'Delivery', 'Livraison', 'Serien', 'Serial',
];
const ID_SUFFIX = '(?:[-\\s]?(?:nummer|nr\\.?|no\\.?|nº|n°|number|num\\.?|numéro|numero|id|ID|code|#))?';
const CODE = '([A-Z0-9][A-Z0-9\\-/.]*\\d[A-Z0-9\\-/.]*|\\d[\\d\\s]{3,}\\d)';
// "Invoice no. 2025-1088", "Kundennummer: 705077", "N° patient 834126", "Matricule: 64666", "numero pratica 2024/118"
const LABELLED_ID = new RegExp(`${NB}(?:(?:${ID_LABELS.join('|')})${ID_SUFFIX}(?![\\p{L}])|(?:N°|Nº|No\\.|Nr\\.|n°|nº|numéro|numero|Number)\\s?(?:de\\s|du\\s|di\\s|of\\s)?(?:${ID_LABELS.join('|')})?)\\s?[:#]?\\s?${CODE}`, 'giu');
// Code-shaped tokens without a label: W585016, T-35852, BL-87198, RA-9277, AB-48213-X
const CODE_ID = /(?<![\p{L}\p{N}\-/.])[A-Z]{1,3}-?\d{4,}(?:-[A-Z0-9]{1,4})?(?![\p{L}\p{N}])/gu;
const CODE_STOP = /^(?:ISO|EN|DIN|IEC|COVID|SARS|CVE|RFC|ART|CHE|UID|IP|TCP|USB|HDMI|PCIE?|DDR|RTX|GTX|GPT|LTE|AHV|AVS|CH|DE|FR|IT|AT|Q|H)-?\d/;

// Case references (Aktenzeichen) after their label. A file reference is shared by every letter of a case, so it gets
// its own type: the AI can tell documents of the same case apart without learning the number.
// "Az. 12 O 345/24", "Aktenzeichen: VN-2026-00412", "Unser Zeichen 4711/26-ks", "Case No. 2024/118", "Réf. dossier: B-3391"
const CASE_LABEL = String.raw`(?:Aktenzeichen|Az\.|AZ|Gz\.|Geschäftszeichen|Gesch\.-?Z\.|(?:Unser|Ihr|Unsere|Ihre)[ \t]Zeichen|Vorgangs(?:nummer|-?Nr\.?)|Fall(?:nummer|-?Nr\.?)|Akten(?:nummer|-?Nr\.?)|Schaden(?:nummer|-?Nr\.?)|Case[ \t](?:No\.?|number|ref\.?)|File[ \t](?:No\.?|number|ref\.?)|Reference[ \t](?:No\.?|number)|(?:Our|Your)[ \t]ref(?:erence)?\.?|Réf(?:\.|érence)(?:[ \t]dossier)?|N°[ \t]de[ \t]dossier|Dossier[ \t]n°|Rif\.|Pratica[ \t]n\.?)`;
const CASE_VALUE = String.raw`(\d{1,4}[ \t]?[A-Z]{1,4}[ \t]?\d{1,6}\/\d{2,4}|[A-Z0-9][A-Z0-9\-/.]*\d[A-Za-z0-9\-/.]*)`;
// The label may carry a qualifier before the colon: "Aktenzeichen Amtsgericht: 12 C 345/26".
const CASE_REF = new RegExp(String.raw`${NB}${CASE_LABEL}(?:[ \t]\p{Lu}[\p{L}.-]+){0,2}?[ \t]?[:#]?[ \t]*${CASE_VALUE}`, 'gu');

function stripCode(v: string) {
  return v.replace(/[.\-/\s]+$/, '');
}

// Court and case numbers: Swiss Federal Court "4A_123/2020", "6B_1234/2019"; ECHR-style "nos. 511 and 513".
const COURT_REFS: RegExp[] = [
  /(?<![\p{L}\p{N}])\d[A-Z]_\d{1,5}\/(?:19|20)\d{2}(?![\p{N}])/gu,
  /(?<![\p{L}\p{N}])(?:[A-Z]{1,3}\.)?(?:19|20)\d{2}\.\d{1,5}(?:\.[A-Z0-9]{1,4})?(?![\p{N}.])(?=[^\n]{0,40}(?:Urteil|arrêt|sentenza|Entscheid|décision|decisione|Verfahren|procédure|procedura|Dossier|dossier))/gu,
];
const PLURAL_NOS = /(?<![\p{L}])(?:nos|Nos|Nrn|n°s)\.?[ \t]*\d{2,6}(?:\/\d{2,4})?(?:[ \t]*(?:,|and|und|et|e)[ \t]*\d{2,6}(?:\/\d{2,4})?)+/gu;

// Swiss plates "ZH 123456", "TI 98765" (≥3 digits); health card numbers (20 digits, 807…); GLN (13 digits, 76…);
// ZSR numbers (letter + 6 digits); VIN-like frame numbers.
const CANTONS = 'AG|AI|AR|BE|BL|BS|FR|GE|GL|GR|JU|LU|NE|NW|OW|SG|SH|SO|SZ|TG|TI|UR|VD|VS|ZG|ZH|FL';
const OTHER_IDS: RegExp[] = [
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${CANTONS})[ \\t]?\\d{3,6}(?![\\p{L}\\p{N}'’.,])`, 'gu'),
  /(?<![\d])807\d{2}[ ]?\d{4}[ ]?\d{4}[ ]?\d{4}[ ]?\d{3}(?!\d)/g,
  /(?<![\d])76\d{11}(?!\d)/g,
  /(?<![\p{L}\p{N}])[A-Z]\d{6}(?![\p{L}\p{N}])/gu,
  /(?<![\p{L}\p{N}])(?=[A-HJ-NPR-Z0-9]*\d)(?=[A-HJ-NPR-Z0-9]*[A-HJ-NPR-Z])[A-HJ-NPR-Z0-9]{17}(?![\p{L}\p{N}])/gu,
];

export function detectIds(text: string): Entity[] {
  const out: Entity[] = [];
  CASE_REF.lastIndex = 0;
  for (const m of text.matchAll(CASE_REF)) {
    const code = stripCode(m[1]);
    if ((code.match(/\d/g) ?? []).length < 3) continue;
    const start = m.index! + m[0].lastIndexOf(m[1]);
    out.push(e(text, start, start + code.length, 'CASE_REF'));
  }
  const isCase = (s: number, en: number) => out.some((c) => c.type === 'CASE_REF' && s < c.end && c.start < en);
  for (const re of COURT_REFS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) out.push(e(text, m.index!, m.index! + m[0].length, 'ID_NUMBER', 0.9));
  }
  PLURAL_NOS.lastIndex = 0;
  for (const m of text.matchAll(PLURAL_NOS)) {
    for (const n of m[0].matchAll(/\d{2,6}(?:\/\d{2,4})?/g)) out.push(e(text, m.index! + n.index!, m.index! + n.index! + n[0].length, 'ID_NUMBER', 0.9));
  }
  for (const re of OTHER_IDS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      // "BE 2025" / "AG 1000"-like year or postcode-looking matches are too ambiguous.
      if (/^(?:[A-Z]{2})[ \t]?(?:19|20)\d{2}$/.test(m[0]) || /^[A-Z]{2}[ \t]?\d{4}$/.test(m[0])) continue;
      out.push(e(text, m.index!, m.index! + m[0].length, 'ID_NUMBER', 0.85));
    }
  }
  LABELLED_ID.lastIndex = 0;
  for (const m of text.matchAll(LABELLED_ID)) {
    const code = stripCode(m[1]);
    if ((code.match(/\d/g) ?? []).length < 3 || /^(?:19|20)\d{2}$/.test(code)) continue; // too short, or just a year
    if (/^[-+]?\d[\d' ]*[.,]\d{1,2}$/.test(code)) continue; // an amount after a label: "Insurance 1057.76" in a ledger
    if (/^756[.\s]?\d{4}/.test(code) || /^[A-Z]{2}\d{2}[\s]?[A-Z0-9]{4}/.test(code)) continue; // AHV / IBAN have their own rules
    const start = m.index! + m[0].lastIndexOf(m[1]);
    if (isCase(start, start + code.length)) continue;
    out.push(e(text, start, start + code.length, 'ID_NUMBER'));
  }
  CODE_ID.lastIndex = 0;
  for (const m of text.matchAll(CODE_ID)) {
    if (CODE_STOP.test(m[0])) continue;
    out.push(e(text, m.index!, m.index! + m[0].length, 'ID_NUMBER', 0.85));
  }
  return out;
}

// ---------------- people & organisations ----------------

const NAME_WORD = "[\\p{L}][\\p{L}'’-]+";
const NOT_NAMES = new Set(
  (
    'team all everyone zusammen tous toutes tutti everybody folks support kundendienst service customer kunde client cliente bot agent admin ' +
    'parent parents colleague colleagues customers clients member members user users patient patients applicant applicants valued friend friends ' +
    'neighbour neighbours eltern kollege kollegin kollegen kunden mitglieder nutzer patientin parents collègue collègues clients membres genitori colleghi ' +
    'herr frau mr mrs ms dr prof monsieur madame signor signora sir madam liebe lieber dear hi hello hallo bonjour salut ciao ' +
    'and und et e or oder from aus von de da di at in bei with mit i ich je io the der die das le la il les une un a an my mein ma mon mio ' +
    'thanks danke merci grazie regards grüsse grüße gruss gruß cordialement saluti best kind sincerely yours responsable rh hr manager ceo ' +
    'confidential vertraulich confidentiel riservato'
  ).split(' '),
);

const trimName = (words: string[]) => {
  const keep: string[] = [];
  for (const w of words) {
    if (NOT_NAMES.has(w.toLowerCase().replace(/[.,]$/, ''))) break;
    keep.push(w);
  }
  return keep;
};

function pushName(out: Entity[], text: string, start: number, raw: string, score = 0.9) {
  const words = trimName(raw.trim().split(/\s+/)).slice(0, 4);
  if (!words.length) return;
  const value = words.join(' ').replace(/[.,;:]+$/, '');
  if (value.length < 2 || /\d/.test(value)) return;
  out.push(e(text, start, start + value.length, 'PERSON', score));
}

// "hi, this is steven murphy", "hallo, hier ist eduard burri", "c'est julie", "sono marco rossi"
// Only right after a greeting, at a line start or after a chat speaker — not "It's super easy", "This is to notify you".
const INTRO = new RegExp(
  `(?:(?:^|\\n)[ \\t]*|(?:hi|hello|hey|hallo|hoi|grüezi|bonjour|salut|ciao|buongiorno|buonasera)[,!]?[ \\t]+|:[ \\t]*)(?:this is|it's|it is|here is|hier ist|hier spricht|ici|c'est|moi c'est|je suis|sono|qui è|qui parla)[ \\t]+(${NAME_WORD}(?:[ \\t]${NAME_WORD}){0,2})(?=[ \\t]*(?:[,.!?:;)]|\\n|$|here|hier|ici|qui|from|von|de|da))`,
  'giu',
);
// "Hi Steven," "Hallo janine," "Dear Ms Meier," "Liebe Frau Huber," "Bonjour Claire," "Ciao Luca,"
const GREETING = new RegExp(
  `(?:^|\\n|[:>)][ \\t])[ \\t]*(?:Hi|Hello|Hey|Hallo|Hoi|Grüezi|Liebe|Lieber|Dear|Bonjour|Salut|Coucou|Ciao|Caro|Cara|Gentile|Buongiorno|Sehr geehrte|Sehr geehrter)\\s+(?:(?:Frau|Herr|Ms\\.?|Mr\\.?|Mrs\\.?|Dr\\.?|Madame|Monsieur|Signora|Signor)\\s+)?(${NAME_WORD}(?:[ \\t]${NAME_WORD})?)\\s*[,!]`,
  'gu',
);
// "Danke, Eduard!" "Thanks Mia," "Merci, Julie." "Grazie Luca!"
const THANKS = new RegExp(`(?<![\\p{L}])(?:Danke|Merci|Thanks|Thank you|Grazie|Vielen Dank|Merci beaucoup|Grazie mille)[ \\t]?,?[ \\t](\\p{Lu}[\\p{Ll}'’-]+)[ \\t]?[!,.]`, 'gu');
// Name alone on the line after a sign-off.
const SIGNOFF = new RegExp(
  `(?:^|\\n)\\s*(?:Viele Grüsse|Viele Grüße|Liebe Grüsse|Liebe Grüße|Freundliche Grüsse|Freundliche Grüße|Mit freundlichen Grüssen|Mit freundlichen Grüßen|Beste Grüsse|Beste Grüße|Herzliche Grüsse|Gruss|Gruß|Grüsse|LG|MfG|Best regards|Kind regards|Warm regards|Regards|Best|Cheers|Thanks|Thank you|Many thanks|Cordialement|Bien cordialement|Meilleures salutations|Salutations|Bien à vous|À bientôt|Merci|Cordiali saluti|Distinti saluti|Saluti|Un saluto|Grazie)\\s*[,!.]?[ \\t]*\\n[ \\t]*(${NAME_WORD}(?:[ \\t]${NAME_WORD}){0,2})[ \\t]*(?=\\n|$)`,
  'giu',
);
// Email headers: "From: Steven Murphy <…>", "An: Janine Hafner <…>", "De : Irina Gähwiler <…>"
const HEADER = new RegExp(`(?:^|\\n)\\s*(?:From|To|Cc|Bcc|Von|An|Kopie|De|À|A|Da|Absender|Empfänger|Expéditeur|Destinataire|Mittente|Destinatario)[ \\t]?:[ \\t]*(${NAME_WORD}(?:[ \\t]${NAME_WORD}){0,3})\\s*<`, 'gu');
// Labelled name fields, incl. ALL CAPS and "SURNAME, Firstname"
const NAME_FIELD = new RegExp(
  `(?:^|\\n|\\|)\\s*(?:Name|Nom|Nome|Vorname|Nachname|Prénom|Cognome|Patient|Patientin|Patient\\(e\\)|PATIENT|PATIENTE|Paziente|Employee|Mitarbeiter|Mitarbeiterin|Collaborateur|Collaboratrice|Mieter|Mieter/in|Mieterin|Locataire|Inquilino|Vermieter|Bailleur|Bailleresse|Locatore|Kunde|Kundin|Client|Cliente|Customer|Antragsteller|Antragstellerin|Requérant|Richiedente|Versicherte|Versicherter|Assuré|Assurée|Assicurato|Schüler|Schülerin|Élève|Allievo|Allieva|Kind|Enfant|Bambino|Arzt|Ärztin|Médecin|Medico|Zeuge|Témoin|Testimone|Beschuldigte|Beschuldigter|Prévenu|Imputato|Contact|Kontakt|Contatto|Unterzeichnet|Signé|Firmato|Vorgesetzte|Vorgesetzte/r|Supérieur|Supérieur\\(e\\)|Superiore)[ \\t]?:[ \\t]*((?:${NAME_WORD},?[ \\t]?){1,4})`,
  'gu',
);
// "BOURCARD, Zoey" · "RIVIÈRE, Claude"
const INVERTED = /(?<![\p{L}])(\p{Lu}[\p{Lu}'’-]{1,}),\s(\p{Lu}[\p{Ll}'’-]+)(?![\p{L}])/gu;
// Accounting exports name the account holder in ALL CAPS, alone in a cell or line: "MOELLER, OLGA", "BOTHA, JA",
// "LINAKER, S-L MISS", "SUBRAMONY, LOGAN & MAGGIE", "LOTTER, NJ(SOLD)". Only whole cells/lines, so a capitalised
// heading in running text ("NOTE, PLEASE READ THE …") is not taken for a name.
const CAPS_WORD = "\\p{Lu}[\\p{Lu}'’.-]*";
const CAPS_INVERTED = new RegExp(
  `(?<=^|[\\t\\n|]|[ \\t]-[ \\t])[ \\t]*(\\p{Lu}[\\p{Lu}'’-]+(?:[ \\t]\\p{Lu}[\\p{Lu}'’-]+){0,2},[ \\t]?${CAPS_WORD}(?:[ \\t](?:&[ \\t])?${CAPS_WORD}){0,4})[ \\t]*(?=#|\\(|[\\t\\n|]|$)`,
  'gmu',
);
// Customer/debtor ledgers: "MOE001-D1 - MOELLER, OLGA", "HEL001-D4 - HELEN BLYTH VAN NIEKERK", "CLA001-D26 - CLAASSEN
// PROPERTY HOLDINGS (SOLD)". The account code is found by detectIds; the rest of the cell is the holder's name.
const ACCOUNT_LINE = /(?<=^|[\t\n|])[ \t]*[A-Z]{2,5}\d{2,6}(?:-[A-Z0-9]{1,6})?[ \t]+[-–][ \t]+([^\t\n|]{2,90}?)[ \t]*(?=[\t\n|]|$)/gmu;
const HOLDER_TAIL = /(?:[ \t]*#)?[ \t]*\((?:SOLD|sold|Sold|closed|CLOSED)\)$|[ \t]*#$|(?:[ \t]+(?:MR|MRS|MS|MISS|DR|PROF|ADV))+$/;
const HOLDER_ORG = /\b(?:HOLDINGS?|PROPERT(?:Y|IES)|PTY|LTD|CC|TRUST|INVESTMENTS?|ESTATES?|GmbH|AG|SA|Inc|LLC|Ltd|Trust|Holdings)\b/;
const CAPS_NOTE_WORDS = new Set(
  'A AN THE OF TO FOR AND OR NOT NO IS ARE WAS WERE BE BEEN WILL WOULD HAS HAVE HAD PAID PAYMENT THANK THANKS YOU PLEASE SEE NOTE NOTED NOMINATED ATTENDING ATTENIDNG ATTEND REMINDER MEETING AGM SENT RECEIVED CALLED CALL EMAIL BALANCE INVOICE TOTAL'.split(' '),
);
const HONORIFIC_TAIL = /(?:[ \t]+(?:MR|MRS|MS|MISS|DR|PROF|ADV))+$/;

/** Name of an account holder without the ledger's "(SOLD)", "#" and honorific suffixes. */
function holderName(raw: string): string {
  let v = raw.trim();
  for (let prev = ''; prev !== v; ) {
    prev = v;
    v = v.replace(HOLDER_TAIL, '').trim();
  }
  return v;
}

function detectAccountHolders(text: string, out: Entity[]) {
  ACCOUNT_LINE.lastIndex = 0;
  for (const m of text.matchAll(ACCOUNT_LINE)) {
    const v = holderName(m[1]);
    const words = v.split(/[\s,&]+/).filter(Boolean);
    // Names only: letters (no amounts, dates or descriptions like "Water (2026-03-31 …)"), at most 8 words.
    if (!words.length || words.length > 8 || /\d/.test(v) || !/\p{Lu}/u.test(v)) continue;
    if (!words.every((w) => /^\p{Lu}/u.test(w) || /^(?:van|von|de|der|du|le|la|da|di|del|den|ter|ten)$/i.test(w))) continue;
    const start = m.index! + m[0].lastIndexOf(m[1]);
    out.push(e(text, start, start + v.length, HOLDER_ORG.test(v) ? 'ORG' : 'PERSON', 0.95));
  }
  CAPS_INVERTED.lastIndex = 0;
  for (const m of text.matchAll(CAPS_INVERTED)) {
    const v = m[1].replace(HONORIFIC_TAIL, '');
    const [surname] = v.split(',');
    if (FLOOR_WORD.test(surname) || /\d/.test(v)) continue;
    // Notes in capitals are not names: "NOT ATTENDING, NOMINATED A PROXY", "PAID, THANK YOU".
    if (v.split(/[\s,&]+/).some((w) => CAPS_NOTE_WORDS.has(w))) continue;
    const start = m.index! + m[0].indexOf(m[1]);
    out.push(e(text, start, start + v.length, HOLDER_ORG.test(v) ? 'ORG' : 'PERSON', 0.9));
  }
}

// Vehicle registrations near a vehicle word: "registration EC 321-654", "Toyota Fortuner, EC 456-789",
// "Kennzeichen ZH 123456", "CA 123-456", "ND 12345", Gauteng "YZ 14 NH GP". Spaces only: a tab is a cell border.
const PLATE = /(?<![\p{L}\p{N}])[A-Z]{1,3} ?\d{2,6}(?:[ -]\d{2,4})?(?: [A-Z]{1,3}){0,2}(?![\p{L}\p{N}]|-\d)/gu;
const VEHICLE_CONTEXT = /(?:vehicle|registration|reg\.|number plate|licen[cs]e plate|plate|car\b|bakkie|Toyota|Suzuki|Volkswagen|VW|BMW|Mercedes|Ford|Nissan|Hyundai|Kia|Honda|Mazda|Renault|Fahrzeug|Kennzeichen|Auto|véhicule|plaque|immatriculation|veicolo|targa)/i;

function detectPlates(text: string, out: Entity[]) {
  PLATE.lastIndex = 0;
  for (const m of text.matchAll(PLATE)) {
    const v = m[0];
    if (!/\d/.test(v) || !/[A-Z]/.test(v) || /^(?:ISO|EN|DIN|IEC|RFC|CVE|ART|Rule|Unit|Page|No|Nr)\b/i.test(v)) continue;
    // A plate is letters + digits with a separator or province code; plain "INV01437" codes are left to detectIds.
    if (!/[ -]/.test(v)) continue;
    const before = text.slice(Math.max(0, m.index! - 60), m.index!);
    if (!VEHICLE_CONTEXT.test(before)) continue;
    out.push(e(text, m.index!, m.index! + v.length, 'ID_NUMBER', 0.9));
  }
}
/** Floor markers in German addresses: "3. OG", "EG", "DG". */
export const FLOOR_WORD = /^(?:OG|EG|UG|DG|KG|OBERGESCHOSS|ERDGESCHOSS|DACHGESCHOSS)$/;
/** Street names, also abbreviated: "Marktstr", "Bahnhofstrasse", "Rosenweg". */
export const STREET_WORD = /(?:str|straße|strasse|gasse|weg|platz|allee|ring|damm|ufer|chaussee)\.?$/i;
// "M. Rossi", "J.-P. Favre", "A. B. Keller"
const INITIALS = /(?<![\p{L}.])(?:\p{Lu}\.(?:-?\p{Lu}\.)?[ \t]?){1,2}\p{Lu}[\p{Ll}'’-]{2,}(?:-\p{Lu}[\p{Ll}'’-]+)?(?![\p{L}])/gu;
// Honorific + name: "Herrn Kowalczyk", "Mme Rochat", "sig.ra Bernasconi", "avv. Pedrazzini", "RA Dr. Meier"
const HONORIFIC_NAME = new RegExp(
  `(?<![\\p{L}])(?:Herrn?|Frau|Hr\\.|Fr\\.|Mr\\.?|Mrs\\.?|Ms\\.?|Mme\\.?|Mlle|Monsieur|Madame|Signora|Signor|Sig\\.ra|Sig\\.|sig\\.ra|sig\\.|Dott\\.(?:ssa)?|dott\\.(?:ssa)?|avv\\.|Avv\\.|RA|Me|Maître|lic\\. iur\\.)[ \\t]+(?:(?:Dr\\.|Prof\\.|med\\.|dott\\.)[ \\t]+)*(\\p{Lu}[\\p{Ll}'’-]+(?:[ \\t-]\\p{Lu}[\\p{Ll}'’-]+)?)`,
  'gu',
);
// Letter address block: the salutation on its own line, the name on the next: "Herrn\nJonas Albrecht-Werner".
const ADDRESS_BLOCK_NAME = new RegExp(`(?:^|\\n)[ \\t]*(?:Herrn?|Frau|Monsieur|Madame|Signora|Signor|Mr\\.?|Mrs\\.?|Ms\\.?)[ \\t]*\\n[ \\t]*(?:(?:Dr\\.|Prof\\.)[ \\t]+)*(${NAME_WORD}(?:[ \\t]${NAME_WORD}){0,2})[ \\t]*(?=\\n|$)`, 'gu');
// "Familie Meier", "famille Favre", "Famiglia Bernasconi", "the Smith family"
const FAMILY = /(?<![\p{L}])(?:Familie|Fam\.|famille|Famille|famiglia|Famiglia)[ \t]+(\p{Lu}[\p{Ll}'’-]+(?:-\p{Lu}[\p{Ll}'’-]+)?)/gu;
// Chat speakers: "[09:09] Odie (Support):" "Sandra (Support):"
const SPEAKER = /(?:^|\n)[ \t]*(?:\[\d{1,2}:\d{2}\][ \t]*)?(\p{Lu}[\p{Ll}'’-]+(?:[ \t]\p{Lu}[\p{Ll}'’-]+)?)\s\((?:Support|Kundendienst|Service|Agent|Bot|Team|Assistenza)\)\s?:/gu;

const ORG_HEAD = String.raw`(?:Versicherung|Versicherungen|Krankenkasse|Krankenversicherung|Assurance|Assurances|Assicurazione|Assicurazioni|Cassa malati|Caisse maladie|Bank|Banque|Banca|Privatbank|Kantonalbank|Banca cantonale|Banque cantonale|Gymnasium|Kantonsschule|Primarschule|Sekundarschule|Lycée|Collège|Liceo|Scuola media|Klinik|Clinique|Clinic|Spital|Spitäler|Hôpital|Hospital|Ospedale|Clinica|Praxis|Gruppenpraxis|Arztpraxis|Cabinet|Cabinet médical|Studio medico|Kanzlei|Anwaltskanzlei|Étude|Studio legale|Fiduciaire|Treuhand|Fiduciaria|Schule|École|Scuola|Kita|Crèche|Asilo|Pflegeheim|EMS|Casa anziani|Apotheke|Pharmacie|Farmacia)`;
// A company name: 1–5 capitalised words ("Ubuntu Glass & Aluminium"), with its legal form when one follows.
const COMPANY_NAME = String.raw`\p{Lu}[\p{L}'’.-]*(?:(?:[ ](?:&|and)[ ]|[ ])\p{Lu}[\p{L}'’.-]*){0,4}(?:[ ](?:\(Pty\)[ ]Ltd\.?|Pty[ ]Ltd\.?|\(Pty\)|CC|NPC|Inc\.?|Ltd\.?|Limited))?`;
const ORG_RES = [
  // "Klinik Bethanien", "Clinique La Colline", "Clinica Sant'Anna", "Praxis Dr. Huber"
  new RegExp(`${NB}${ORG_HEAD}[ ](?:(?:La|Le|Les|des|du|de|di|am|im|zum|zur|St\\.|Sankt|San|Santa|Dr\\.)[ ])?\\p{Lu}[\\p{L}'’-]+(?:[ ]\\p{Lu}[\\p{L}'’-]+)?`, 'gu'),
  // "Lindenhof Clinic", "Hirslanden Klinik", "Helvetia Versicherungen", "Zuger Kantonalbank"
  new RegExp(`${NB}\\p{Lu}[\\p{L}'’-]+[ ](?:Clinic|Hospital|Klinik|Spital|Praxis|Fiduciaire|Treuhand|Versicherung|Versicherungen|Assurances?|Assicurazioni|Insurance|Bank|Kantonalbank|Privatbank|Apotheke|Pharmacy|Pharmacie|Farmacia|School|Schule|Gymnasium)${NA}`, 'gu'),
  // Company by legal form: "Favre Immobilier SA", "Limmat Consulting GmbH", "Seeland Property AG", "Jura Services Sàrl"
  // "Brunner & Keller Treuhand AG", "Meier und Partner GmbH": partners joined by &/und/and/et belong to the name.
  new RegExp(`${NB}(?:\\p{Lu}[\\p{L}&'’.-]*(?:[ ](?:&|\\+|und|and|et|e)[ ]|[ ])){1,4}(?:AG|GmbH|SA|Sàrl|SARL|Sagl|SAGL|Ltd\\.?|LLC|Inc\\.|KG|S\\.A\\.|S\\.p\\.A\\.|Genossenschaft|Stiftung|Fondation|Fondazione)${NA}`, 'gu'),
  // South African / English legal forms: "Blue Crane Painters CC", "Sandstone Property Partners (Pty) Ltd",
  // "Smith Ndlovu Attorneys", "Ubuntu Housing NPC", "Mabuza Family Trust", "SMITH NDLOVU INC."
  new RegExp(`${NB}(?:\\p{Lu}[\\p{L}&'’.-]*(?:[ ](?:&|and)[ ]|[ ])){1,5}(?:\\(Pty\\)[ ]Ltd\\.?|Pty[ ]Ltd\\.?|\\(Pty\\)|\\(RF\\)[ ]NPC|CC|NPC|Inc\\.?|INC\\.?|Incorporated|Attorneys|ATTORNEYS|Limited|Ltd\\.?|LTD\\.?|Trust|TRUST)${NA}`, 'gu'),
  // Companies by context, also without a legal form: the name right before its registration or VAT number
  // ("Blue Crane Painters · Reg 2014/130186/23"), or after "represented by", "c/o", "on behalf of", "trading as".
  new RegExp(`${NB}${COMPANY_NAME}(?=[ ]*[·,|–-]?[ ]*(?:Reg(?:istration)?\\.?(?:[ ]No\\.?|[ ]number)?|VAT(?:[ ]No\\.?)?|CK|CIPC)[ \\t:]*(?:No\\.?[ ]*)?\\d)`, 'gu'),
  new RegExp(`(?<=(?:represented[ ]by|c\\/o|on[ ]behalf[ ]of|trading[ ]as|t\\/a|managing[ ]agents?:?)[ ]+)${COMPANY_NAME}`, 'gu'),
];
const GENERIC_ORG_WORDS = new Set(
  (
    'security team account accounts statement statements details transfer transfers policy policies department service services support card cards ' +
    'holder holders branch manager officer staff office data information app portal login online customer customers critical illness life health ' +
    'car home travel private public national central investment retail commercial primary secondary high language business international global ' +
    'general medical dental mental emergency children community local regional state federal city municipal new old main ' +
    'united kingdom states republic european swiss world'
  ).split(' '),
);
const ORG_LEAD_STOP = /^(?:(?:Die|Der|Das|Den|Dem|Des|Le|La|Les|The|A|An|Un|Une|Il|Lo|Bei|Von|Vom|Zur|Zum|Chez|At|For|Für|Bailleresse|Bailleur|Vermieter|Arbeitgeber|Employer|Employeur|Dear|To|From|By|Per|Re|Attention|Attn|Landlord|Lessor|Agent|Supplier|Contractor|Messrs)\s)+/;

// Streets without a recognisable suffix are still addresses when a Swiss/German postcode follows:
// "Spalenberg 57, 4051 Basel", "Im Lot 3\n8610 Uster", "Via Nassa 5, 6900 Lugano"
const STREET_BEFORE_POSTCODE = /(?<![\p{L}\p{N}])\p{Lu}[\p{L}.'’-]+(?:[ ][\p{L}.'’-]+){0,3}[ ]\d{1,4}[a-z]?(?=,?[ ]*(?:\n[ \t]*)?(?:CH-|D-|DE-|A-)?\d{4,5}[ ]\p{Lu})/gu;

export function detectAddresses(text: string): Entity[] {
  STREET_BEFORE_POSTCODE.lastIndex = 0;
  return [...text.matchAll(STREET_BEFORE_POSTCODE)].map((m) => {
    // Drop a leading label/name part separated by ":" or "|" is not possible inside the match; trim leading stop words.
    let s = m.index!;
    let v = m[0];
    const lead = /^(?:Adresse|Address|Indirizzo|Wohnhaft|Domicile|Domicilio|Anschrift)[ \t]/.exec(v);
    if (lead) {
      s += lead[0].length;
      v = v.slice(lead[0].length);
    }
    return e(text, s, s + v.length, 'ADDRESS', 0.9);
  });
}

// Sectional-title buildings and complexes ("The Willows", "Disa Villas") have no shape of their own; they are found
// by what stands around them and typed ADDRESS (where someone lives). Every other mention of the same name is
// then caught when the document is cleaned (known values are repeated, also in capitals: "THE WILLOWS").
const BUILDING_NAME = "(?:The[ ]|THE[ ])?\\p{Lu}[\\p{L}'’-]+(?:[ ]\\p{Lu}[\\p{L}'’-]+){0,3}";
const COMPLEX_WORD = 'Villas|Gardens|Heights|Manor|Mews|Lodge|Mansions|Towers|Estate|Village|Ridge|Terraces|Flats|Apartments|Residences';
const BUILDING_RES: RegExp[] = [
  // "The Willows Body Corporate", "THE WILLOWS BODY CORPORATE", "Disa Villas Homeowners Association"
  new RegExp(`${NB}(${BUILDING_NAME})(?=[ ](?:Body[ ]Corporate|BODY[ ]CORPORATE|Homeowners'?[ ]Association|HOA|Sectional[ ]Title[ ]Scheme)${NA})`, 'gu'),
  // "Sectional Title Scheme The Willows", "scheme known as Disa Villas", "SS The Willows", "complex Disa Villas"
  new RegExp(`(?:Sectional[ ]Title[ ]Scheme|[Ss]cheme(?:[ ]known[ ]as)?|[Cc]omplex(?:[ ]known[ ]as)?|(?<![\\p{L}])SS)[ \\t:]+(${BUILDING_NAME})${NA}`, 'gu'),
  // "Unit 18, The Willows", "Unit 7 Disa Villas", "Flat 3, Kudu Court", "Door 12, Sea Breeze"
  new RegExp(`(?<![\\p{L}])(?:Unit|UNIT|Flat|FLAT|Door|Section|Apartment|Apt\\.?)[ ]\\d{1,4}[A-Za-z]?,?[ ]+(${BUILDING_NAME})${NA}`, 'gu'),
  // A complex word at the end: "Disa Villas", "Protea Gardens", "Seaview Heights", "Kudu Mews"
  new RegExp(`${NB}((?:The[ ])?\\p{Lu}[\\p{L}'’-]+(?:[ ]\\p{Lu}[\\p{L}'’-]+)?[ ](?:${COMPLEX_WORD}|${COMPLEX_WORD.toUpperCase()}))${NA}`, 'gu'),
];
/** Words before a complex word that make it a description, not a name: "Real Estate", "Insolvent Estate". */
const NOT_BUILDING = /^(?:Real|Insolvent|Deceased|Late|Global|Olympic|Student|Retirement|Holiday|Industrial|Business|Office|Wine|Game|Housing|Property|Council|Estate|Unit|Section|Body|Street|Road|Drive|Avenue|Lane|Close|Crescent|Way)$/i;

export function detectBuildings(text: string): Entity[] {
  const out: Entity[] = [];
  for (const re of BUILDING_RES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      let v = m[1];
      let s = m.index! + m[0].indexOf(v);
      // A leading label or salutation is not part of the name: "Re The Willows", "Owner Disa Villas".
      const words = v.split(/[ \t]+/);
      const first = words[0].replace(/^(?:The|THE)$/, '') ? words[0] : words[1] ?? '';
      if (!first || NOT_BUILDING.test(first) || GENERIC_ORG_WORDS.has(first.toLowerCase())) continue;
      if (/^(?:Re|Dear|To|From|Attention|Attn|Owner|Tenant|Resident)$/i.test(words[0]) && words.length > 1) {
        s += v.indexOf(words[1]);
        v = v.slice(v.indexOf(words[1]));
      }
      out.push(e(text, s, s + v.length, 'ADDRESS', 0.9));
    }
  }
  return out;
}

// Tables (spreadsheets, Word tables): the header row says what a column holds. "Owner", "Resident" or "Emergency
// contact" columns hold people even where the name model misses them (no sentence around a cell), "Postal address"
// a whole address, "ID number" an identifier. Header cells must match exactly, so data rows rarely qualify.
const COLUMN_TYPES: [RegExp, EntityType][] = [
  [/^(?:owners?|residents?|tenants?|occupants?|lessee|lessor|applicants?|debtors?|members?|trustees?|directors?|landlord|guarantor|surety|(?:full |owner |tenant |resident |contact |debtor )?names?|contact(?: person| name)?|emergency contact|next of kin|account holder|account name|mieter(?:in)?|eigentümer(?:in)?|vermieter(?:in)?|kontaktperson|vorname|nachname)$/i, 'PERSON'],
  [/^(?:suppliers?|contractors?|vendors?|company|service provider|managing agent|employer|lieferant|firma|arbeitgeber)$/i, 'ORG'],
  [/^(?:marital status|civil status|relationship status|familienstand|zivilstand|[ée]tat civil|situation familiale|stato civile)$/i, 'MARITAL_STATUS'],
  [/^(?:occupation|profession|job title|job|position|designation|beruf|berufsbezeichnung|t[äa]tigkeit|funktion|m[ée]tier|fonction|professione|occupazione|mansione)$/i, 'OCCUPATION'],
  [/^(?:(?:postal|physical|street|home|residential|billing|forwarding|previous) address|address|adresse|anschrift|postanschrift|wohnadresse)$/i, 'ADDRESS'],
  [/^(?:id(?: number| no\.?)?|identity number|sa id(?: number)?|passport(?: no\.?| number)?|account(?: no\.?| number)?|reg(?:istration)?\.? ?no\.?|registration number|registration|company reg(?:istration)?\.? no\.?|vat no\.?|tax number|kontonummer|steuernummer)$/i, 'ID_NUMBER'],
];
const EMPTY_CELL = /^(?:vacant|n\/?a|none|nil|tbc|tba|unknown|-+|—|–|\?)$/i;

const columnType = (label: string) => COLUMN_TYPES.find(([re]) => re.test(label.trim().replace(/:$/, '')))?.[1];

export function detectByColumn(text: string): Entity[] {
  const out: Entity[] = [];
  const cell = (s: number, raw: string, type: EntityType) => {
    const v = raw.trim();
    const ok =
      v.length >= 2 && v.length <= 120 && !EMPTY_CELL.test(v) && !v.includes('@') && !columnType(v) &&
      (type === 'ID_NUMBER' ? /\d/.test(v) : type === 'ADDRESS' ? /\p{L}/u.test(v) : /\p{L}/u.test(v) && !/\d/.test(v));
    if (!ok) return;
    const at = s + raw.indexOf(v);
    out.push(e(text, at, at + v.length, type === 'PERSON' && HOLDER_ORG.test(v) ? 'ORG' : type, 0.9));
  };
  let colTypes: (EntityType | undefined)[] | null = null;
  let prevTabbed = false;
  for (let pos = 0; pos <= text.length; ) {
    let end = text.indexOf('\n', pos);
    if (end < 0) end = text.length;
    const tab = text.indexOf('\t', pos);
    const tabbed = tab >= 0 && tab < end;
    if (!tabbed) colTypes = null;
    else {
      const cells: [number, string][] = [];
      for (let cs = pos; cs <= end; ) {
        let ce = text.indexOf('\t', cs);
        if (ce < 0 || ce > end) ce = end;
        cells.push([cs, text.slice(cs, ce)]);
        cs = ce + 1;
      }
      // Key/value table ("Tenant | Xolani Mabuza", "ID number | 8001015009087"): every row starts with a label. A
      // two-column header ("Owner | Amount") is told apart by its next row, which starts with data, not a label.
      const nextEnd = text.indexOf('\n', end + 1);
      const next = end < text.length ? text.slice(end + 1, nextEnd < 0 ? text.length : nextEnd) : '';
      const kv = cells.length === 2 && !colTypes && (prevTabbed || !next.includes('\t') || !!columnType(next.slice(0, next.indexOf('\t'))));
      const label = kv ? columnType(cells[0][1]) : undefined;
      if (label) {
        // Key/value table: "Tenant | Xolani Mabuza", "ID number | 8001015009087".
        cell(cells[1][0], cells[1][1], label);
        colTypes = null;
      } else if (!prevTabbed || !colTypes) {
        // First row of a table: read the column types from its header cells.
        const types = cells.map(([, h]) => columnType(h));
        colTypes = types.filter(Boolean).length && !prevTabbed ? types : null;
      } else cells.forEach(([s, raw], col) => colTypes![col] && cell(s, raw, colTypes![col]!));
    }
    prevTabbed = tabbed;
    pos = end + 1;
  }
  return out;
}

export function detectPeopleAndOrgs(text: string): Entity[] {
  const out: Entity[] = [];
  INITIALS.lastIndex = 0;
  for (const m of text.matchAll(INITIALS)) out.push(e(text, m.index!, m.index! + m[0].length, 'PERSON', 0.85));
  for (const re of [INTRO, GREETING, THANKS, SIGNOFF, HEADER, SPEAKER, HONORIFIC_NAME, ADDRESS_BLOCK_NAME, FAMILY]) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) pushName(out, text, m.index! + m[0].lastIndexOf(m[1]), m[1]);
  }
  NAME_FIELD.lastIndex = 0;
  for (const m of text.matchAll(NAME_FIELD)) {
    let raw = m[1].replace(/[,\s]+$/, '');
    // A comma only belongs to the name in "SURNAME, Firstname"; "GLOVER JAZMIN, DOB …" ends at the comma.
    const comma = raw.indexOf(',');
    if (comma > 0 && /\s/.test(raw.slice(0, comma))) raw = raw.slice(0, comma);
    else if (comma > 0) raw = raw.slice(0, comma + 1) + raw.slice(comma + 1).split(',')[0];
    // Only names: every word capitalised (or ALL CAPS) — "Name: Zoey Bourcard", "PATIENT: GLOVER JAZMIN"
    if (!raw.split(/[\s,]+/).every((w) => /^\p{Lu}/u.test(w))) continue;
    const start = m.index! + m[0].lastIndexOf(m[1]);
    const words = trimName(raw.split(/\s+/));
    if (!words.length) continue;
    const value = words.join(' ').replace(/[,]+$/, '');
    out.push(e(text, start, start + value.length, 'PERSON', 0.9));
  }
  INVERTED.lastIndex = 0;
  for (const m of text.matchAll(INVERTED)) {
    // "3. OG, Marktstr. 59" is a floor and a street, not "SURNAME, Firstname".
    if (FLOOR_WORD.test(m[1]) || STREET_WORD.test(m[2]) || /^\.?[ \t]*\d/.test(text.slice(m.index! + m[0].length))) continue;
    out.push(e(text, m.index!, m.index! + m[0].length, 'PERSON', 0.9));
  }
  detectAccountHolders(text, out);
  detectPlates(text, out);
  for (const re of ORG_RES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      let s = m.index!;
      let v = m[0];
      const lead = ORG_LEAD_STOP.exec(v);
      if (lead) {
        s += lead[0].length;
        v = v.slice(lead[0].length);
      }
      if (v.split(/\s+/).length < 2) continue;
      // "Critical Illness Insurance", "Bank Security Team": the name part must not be a generic word.
      if (v.split(/\s+/).some((w) => GENERIC_ORG_WORDS.has(w.toLowerCase()))) continue;
      // Public banks and bodies ("Standard Bank", "Capitec"): the same list that filters the models.
      if (isPublicTerm(v)) continue;
      out.push(e(text, s, s + v.length, 'ORG', 0.9));
    }
  }
  return out;
}

// ---------------------------------------------------------------- catalog (Rules sheet)

const S = 'structured.ts';
const many = (id: string, group: RuleInfo['group'], type: string, items: [string, string[], RegExp][], conditions?: string): RuleInfo[] =>
  items.map(([definition, examples, re], i) => ({ id: `${id}-${i + 1}`, group, type, file: S, definition, examples, re, conditions }));

const COLUMN_EXAMPLES: Partial<Record<EntityType, string[]>> = {
  PERSON: ['Owner', 'Resident', 'Emergency contact', 'Account holder', 'Mieter'],
  ORG: ['Supplier', 'Contractor', 'Managing agent', 'Arbeitgeber'],
  ADDRESS: ['Postal address', 'Address', 'Anschrift'],
  ID_NUMBER: ['ID number', 'Account no', 'Reg. No.', 'VAT No.', 'Registration'],
  MARITAL_STATUS: ['Marital status', 'Zivilstand', 'État civil'],
  OCCUPATION: ['Occupation', 'Position', 'Beruf', 'Job title'],
};

export const STRUCTURED_CATALOG: RuleInfo[] = [
  // dates
  ...many('date', 'detect', 'DATE', [
    ['Day + month name (+ year), DE/FR/IT/EN', ['20 mars 2026', '1er août 2025', '24th September 2026', '3. März', 'il 3 marzo'], DATE_RES[0]],
    ['Month name + day (+ year), EN', ['September 24th, 2026', 'July 11, 1974', 'March 3rd'], DATE_RES[1]],
    ['Day.month.2-digit year', ['05.01.26', '27/10/93'], DATE_RES[2]],
    ['US month/day/year', ['01/16/2026'], DATE_RES[3]],
    ['Year/month/day', ['2026/03/01'], DATE_RES[4]],
    ['US short month/day/2-digit year', ['3/14/26'], DATE_RES[5]],
    ['Month/year period (CVs, contracts)', ['03/2019', '3.2019'], DATE_RES[6]],
    ['Month name + year', ['März 2019', 'mars 2019', 'marzo 2019', 'January 2026'], DATE_RES[7]],
  ]),
  { id: 'year-context', group: 'detect', type: 'DATE', file: S, definition: 'A bare year that is a date about someone: born in, since, until, from …', examples: ['born in 1974', 'seit 2019', 'depuis 2015'], re: YEAR_CONTEXT },
  { id: 'year-range', group: 'detect', type: 'DATE', file: S, definition: 'Year ranges; only the years are masked', examples: ['between 1982 and 1984', 'zwischen 1982 und 1984', '1982–1984'], re: YEAR_RANGE },
  // identifiers
  { id: 'labelled-id-2', group: 'detect', type: 'ID_NUMBER', file: S, definition: `Code after one of ${ID_LABELS.length} labels (invoice, customer, patient, policy, account, passport, vehicle … in DE/FR/IT/EN)`, examples: ['Invoice no. 2025-1088', 'Kundennummer: 705077', 'N° patient 834126', 'Matricule: 64666'], conditions: 'At least 3 digits; not a bare year; AHV and IBAN have their own rules', re: LABELLED_ID },
  { id: 'code-id', group: 'detect', type: 'ID_NUMBER', file: S, definition: 'Code-shaped token without a label: 1–3 letters + 4 or more digits', examples: ['W585016', 'T-35852', 'BL-87198', 'AB-48213-X'], conditions: 'Not a standard or unit (see code-stop)', re: CODE_ID },
  { id: 'code-stop', group: 'exclude', type: 'ID_NUMBER', file: S, definition: 'Standards and technical codes that look like IDs', examples: ['ISO-27001', 'COVID-19', 'USB3000'], re: CODE_STOP },
  { id: 'case-ref', group: 'detect', type: 'CASE_REF', file: S, definition: 'Case or file reference (Aktenzeichen) after its label', examples: ['Az. 12 O 345/24', 'Aktenzeichen: VN-2026-00412', 'Case No. 2024/118', 'Unser Zeichen 4711/26-ks'], conditions: 'At least 3 digits', re: CASE_REF },
  ...many('court-ref', 'detect', 'ID_NUMBER', [
    ['Swiss Federal Court number', ['4A_123/2020', '6B_1234/2019'], COURT_REFS[0]],
    ['Cantonal court/procedure number with a court word within 40 characters', ['2024.123 Urteil vom 3. Mai'], COURT_REFS[1]],
  ]),
  { id: 'plural-nos', group: 'detect', type: 'ID_NUMBER', file: S, definition: 'Several application numbers after nos./Nrn.; each number is masked', examples: ['nos. 511 and 513', 'Nrn. 3201/19, 3202/19'], re: PLURAL_NOS },
  ...many('swiss-id', 'detect', 'ID_NUMBER', [
    ['Swiss vehicle plate: canton + 3–6 digits', ['ZH 123456', 'TI 98765'], OTHER_IDS[0]],
    ['Swiss health insurance card number (20 digits, 807…)', ['80756 0123 4567 8901 234'], OTHER_IDS[1]],
    ['GLN (13 digits, 76…)', ['7601000123456'], OTHER_IDS[2]],
    ['ZSR number: letter + 6 digits', ['Z123456'], OTHER_IDS[3]],
    ['Vehicle identification number (17 characters)', ['WVWZZZ1JZXW000001'], OTHER_IDS[4]],
  ], '"BE 2025"-like year or postcode shapes are skipped'),
  { id: 'vehicle-plate', group: 'detect', type: 'ID_NUMBER', file: S, definition: 'Vehicle plate near a vehicle word (registration, Toyota, Kennzeichen …), incl. Gauteng plates', examples: ['EC 321-654', 'CA 123-456', 'YZ 14 NH GP', 'ND 12345'], conditions: 'A vehicle word within 60 characters before; letters + digits with a separator; spaces only', re: PLATE },
  { id: 'vehicle-context', group: 'detect', type: 'ID_NUMBER', file: S, definition: 'Vehicle words that make a plate-shaped code a plate', examples: ['registration', 'Toyota', 'Kennzeichen', 'bakkie'], re: VEHICLE_CONTEXT },
  // people
  { id: 'chat-intro', group: 'detect', type: 'PERSON', file: S, definition: 'Name after "this is / hier ist / c\'est / sono", only after a greeting, at line start or after a speaker', examples: ['hi, this is steven murphy', 'hallo, hier ist eduard burri'], re: INTRO },
  { id: 'greeting', group: 'detect', type: 'PERSON', file: S, definition: 'Name after a greeting, followed by , or !', examples: ['Hi Steven,', 'Dear Ms Meier,', 'Liebe Frau Huber,', 'Bonjour Claire,'], re: GREETING },
  { id: 'thanks', group: 'detect', type: 'PERSON', file: S, definition: 'Name after thanks', examples: ['Danke, Eduard!', 'Thanks Mia,', 'Grazie Luca!'], re: THANKS },
  { id: 'sign-off', group: 'detect', type: 'PERSON', file: S, definition: 'Name alone on the line after a sign-off', examples: ['Kind regards\nAnna Meier', 'Freundliche Grüsse\nPeter Muster'], re: SIGNOFF },
  { id: 'mail-header', group: 'detect', type: 'PERSON', file: S, definition: 'Name in an e-mail header before <address>', examples: ['From: Steven Murphy <s@x.com>', 'An: Janine Hafner <j@y.ch>'], re: HEADER },
  { id: 'name-field', group: 'detect', type: 'PERSON', file: S, definition: 'Name after a label such as Name:, Mieter:, Patient:, Client:, Kontakt: (DE/FR/IT/EN)', examples: ['Name: Zoey Bourcard', 'PATIENT: GLOVER JAZMIN', 'Mieter: Thomas Lorenz'], conditions: 'Every word capitalised or ALL CAPS', re: NAME_FIELD },
  { id: 'inverted-name', group: 'detect', type: 'PERSON', file: S, definition: 'SURNAME, Firstname', examples: ['BOURCARD, Zoey', 'RIVIÈRE, Claude'], conditions: 'Not a floor ("3. OG") or a street', re: INVERTED },
  { id: 'caps-holder', group: 'detect', type: 'PERSON', file: S, definition: 'Account holder in capitals, alone in a cell or line (ledgers)', examples: ['MOELLER, OLGA', 'LINAKER, S-L MISS'], conditions: 'Whole cell/line only; notes in capitals are skipped; holding/trust words make it an ORG', re: CAPS_INVERTED },
  { id: 'ledger-holder', group: 'detect', type: 'PERSON', file: S, definition: 'Name after an account code in a ledger cell', examples: ['MOE001-D1 - MOELLER, OLGA', 'HEL001-D4 - HELEN BLYTH VAN NIEKERK'], re: ACCOUNT_LINE },
  { id: 'holder-org', group: 'detect', type: 'ORG', file: S, definition: 'Words that make an account holder an organisation', examples: ['CLAASSEN PROPERTY HOLDINGS', 'Mabuza Family Trust'], re: HOLDER_ORG },
  { id: 'initials', group: 'detect', type: 'PERSON', file: S, definition: 'Initials + surname', examples: ['M. Rossi', 'J.-P. Favre', 'A. B. Keller'], re: INITIALS },
  { id: 'honorific', group: 'detect', type: 'PERSON', file: S, definition: 'Honorific + name', examples: ['Herrn Kowalczyk', 'Mme Rochat', 'avv. Pedrazzini', 'RA Dr. Meier'], re: HONORIFIC_NAME },
  { id: 'address-block-name', group: 'detect', type: 'PERSON', file: S, definition: 'Name on the line after a salutation alone on its line (letter address block)', examples: ['Herrn\nJonas Albrecht-Werner'], re: ADDRESS_BLOCK_NAME },
  { id: 'family', group: 'detect', type: 'PERSON', file: S, definition: 'Family name after Familie / famille / famiglia', examples: ['Familie Meier', 'famille Favre', 'Famiglia Bernasconi'], re: FAMILY },
  { id: 'chat-speaker', group: 'detect', type: 'PERSON', file: S, definition: 'Chat speaker before (Support):', examples: ['[09:09] Odie (Support):', 'Sandra (Support):'], re: SPEAKER },
  // organisations
  ...many('org', 'detect', 'ORG', [
    ['Institution word + name (clinic, practice, bank, insurer, school …)', ['Klinik Bethanien', 'Clinique La Colline', 'Praxis Dr. Huber'], ORG_RES[0]],
    ['Name + institution word', ['Lindenhof Clinic', 'Helvetia Versicherungen', 'Zuger Kantonalbank'], ORG_RES[1]],
    ['Company by Swiss/German/EU legal form (AG, GmbH, SA, Sàrl, KG, Stiftung …)', ['Favre Immobilier SA', 'Limmat Consulting GmbH', 'Brunner & Keller Treuhand AG'], ORG_RES[2]],
    ['Company by South African/English legal form (CC, (Pty) Ltd, Attorneys, NPC, Trust, Inc.)', ['Blue Crane Painters CC', 'Sandstone Property Partners (Pty) Ltd', 'Smith Ndlovu Attorneys', 'Mabuza Family Trust'], ORG_RES[3]],
    ['Company name right before its registration or VAT number', ['Blue Crane Painters · Reg 2014/130186/23', 'Ubuntu Glass & Aluminium · VAT 4135619404'], ORG_RES[4]],
    ['Company name after represented by / c/o / on behalf of / trading as / managing agent', ['represented by Indlovu Rentals', 'c/o Indlovu Rentals (Pty) Ltd'], ORG_RES[5]],
  ], 'At least 2 words; no generic word (see generic-org-words); not a public term; leading Dear/To/Re/Landlord … removed'),
  { id: 'generic-org-words', group: 'exclude', type: 'ORG', file: S, definition: 'Generic words that make an organisation match a description, not a name', examples: [], words: [...GENERIC_ORG_WORDS] },
  { id: 'org-lead-stop', group: 'exclude', type: 'ORG', file: S, definition: 'Leading words removed from a company match', examples: ['The ', 'Dear ', 'Landlord '], re: ORG_LEAD_STOP },
  // addresses and buildings
  { id: 'street-before-postcode', group: 'detect', type: 'ADDRESS', file: S, definition: 'Street without a known suffix, followed by a CH/DE/AT postcode', examples: ['Spalenberg 57, 4051 Basel', 'Im Lot 3\n8610 Uster', 'Via Nassa 5, 6900 Lugano'], re: STREET_BEFORE_POSTCODE },
  ...many('building', 'detect', 'ADDRESS', [
    ['Building name before Body Corporate / HOA / Homeowners Association / Sectional Title Scheme', ['The Willows Body Corporate', 'THE WILLOWS BODY CORPORATE', 'Disa Villas Homeowners Association'], BUILDING_RES[0]],
    ['Building name after Sectional Title Scheme / scheme (known as) / complex / SS', ['Sectional Title Scheme The Willows', 'scheme known as Disa Villas', 'SS The Willows'], BUILDING_RES[1]],
    ['Building name after Unit / Flat / Door / Section / Apartment + number', ['Unit 18, The Willows', 'Flat 3, Kudu Court'], BUILDING_RES[2]],
    ['Name ending in a complex word (Villas, Gardens, Heights, Manor, Mews, Lodge, Estate …)', ['Disa Villas', 'Protea Gardens', 'Seaview Heights'], BUILDING_RES[3]],
  ], 'First word not a description (see not-building)'),
  { id: 'not-building', group: 'exclude', type: 'ADDRESS', file: S, definition: 'First words that make a complex word a description, not a building', examples: ['Real', 'Retirement', 'Industrial'], re: NOT_BUILDING },
  // tables
  ...COLUMN_TYPES.map(([re, type], i): RuleInfo => ({ id: `column-${type.toLowerCase().replace(/_/g, '-')}`, group: 'table', type, file: S, definition: `Header or key cell whose column/row holds ${type}`, examples: COLUMN_EXAMPLES[type] ?? [], conditions: 'Header cell must match exactly; cells need letters (ID: a digit), no @; empty markers and label cells skipped', re })),
  { id: 'empty-cell', group: 'exclude', type: 'any', file: S, definition: 'Cell contents that mean "no value"', examples: ['Vacant', 'n/a', 'TBC', '-'], re: EMPTY_CELL },
];
