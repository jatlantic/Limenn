// Terms the NER model likes to tag as ORG/PERSON/LOCATION but that are not personal data: software and
// products, big platforms and public institutions in general use. Only suppresses model detections (ner/jev),
// never regex or manual ones, so "my employer Microsoft Schweiz GmbH" is still caught by the legal-form rule.
const TERMS = [
  // software, platforms, devices
  'Microsoft Teams', 'Teams', 'Zoom', 'Slack', 'WhatsApp', 'Signal', 'Threema', 'Telegram', 'Skype', 'Webex', 'Google Meet', 'Outlook', 'Gmail', 'Excel',
  'Word', 'PowerPoint', 'OneDrive', 'SharePoint', 'Google Drive', 'Dropbox', 'iCloud', 'LinkedIn', 'Instagram', 'Facebook', 'TikTok', 'YouTube', 'X',
  'Twitter', 'SAP', 'SAP SuccessFactors', 'SuccessFactors', 'Salesforce', 'Workday', 'Abacus', 'Bexio', 'Jira', 'Confluence', 'Notion', 'Trello', 'Asana',
  'GitHub', 'GitLab', 'Windows', 'macOS', 'iOS', 'Android', 'iPhone', 'iPad', 'MacBook', 'MacBook Air', 'MacBook Pro', 'AirPods', 'Apple Watch', 'Galaxy',
  'ThinkPad', 'Surface', 'Kindle', 'PlayStation', 'Xbox', 'Nintendo Switch', 'Sonos', 'Logitech', 'Dell', 'Lenovo', 'HP', 'Samsung', 'Apple', 'Google',
  'Microsoft', 'Amazon', 'Netflix', 'Spotify', 'TWINT', 'Twint', 'PayPal', 'Revolut', 'Venmo', 'Zelle', 'Cash App', 'Wise', 'Stripe', 'Klarna', 'Apple Pay', 'Google Pay', 'Visa', 'Mastercard', 'SwissPass', 'Postfinance App', 'Claude',
  'ChatGPT', 'Copilot', 'Gemini', 'OpenAI', 'Anthropic', 'Perplexity', 'Mistral', 'DeepL', 'Grok', 'xAI',
  // countries and continents on their own say nothing about a person (cities and addresses stay protected)
  'Schweiz', 'Switzerland', 'Suisse', 'Svizzera', 'Svizra', 'Deutschland', 'Germany', 'Allemagne', 'Germania', 'Frankreich', 'France', 'Francia',
  'Italien', 'Italy', 'Italie', 'Italia', 'Österreich', 'Austria', 'Autriche', 'Liechtenstein', 'Europa', 'Europe', 'USA', 'United States',
  'Vereinigte Staaten', 'États-Unis', 'Stati Uniti', 'UK', 'United Kingdom', 'Grossbritannien', 'Großbritannien', 'Royaume-Uni', 'Regno Unito',
  'England', 'Spanien', 'Spain', 'Espagne', 'Spagna', 'Portugal', 'Niederlande', 'Netherlands', 'Pays-Bas', 'Paesi Bassi', 'Belgien', 'Belgium',
  'Belgique', 'Belgio', 'China', 'Chine', 'Cina', 'Japan', 'Japon', 'Giappone', 'Indien', 'India', 'Inde', 'Russland', 'Russia', 'Russie', 'Ukraine',
  'Ucraina', 'Kanada', 'Canada', 'Brasilien', 'Brazil', 'Brésil', 'Brasile', 'Asien', 'Asia', 'Asie', 'Afrika', 'Africa', 'Afrique', 'Amerika', 'America', 'Amérique',
  // public institutions in general use (CH + EU)
  'SUVA', 'Suva', 'AHV', 'IV', 'AVS', 'AI', 'EO', 'ALV', 'RAV', 'ORP', 'URC', 'SECO', 'BAG', 'OFSP', 'UFSP', 'ESTV', 'AFC', 'SEM', 'EDÖB', 'PFPDT', 'IFPDT',
  'FINMA', 'SNB', 'BNS', 'Swissmedic', 'Bundesgericht', 'Bundesverwaltungsgericht', 'Bundesstrafgericht', 'Tribunal fédéral', 'Tribunale federale',
  'Federal Supreme Court', 'Federal Court', 'Bundesrat', 'Conseil fédéral', 'Consiglio federale', 'Nationalrat', 'Ständerat', 'Parlament', 'Bundesamt',
  'Steueramt', 'Kantonales Steueramt', 'Betreibungsamt', 'Office des poursuites', 'Ufficio esecuzioni', 'Zivilstandsamt', 'Einwohnerkontrolle',
  'Migrationsamt', 'Strassenverkehrsamt', 'Polizei', 'Kantonspolizei', 'Police cantonale', 'Polizia cantonale', 'Stadtpolizei', 'KESB', 'APEA', 'ARP',
  'Schweizerische Post', 'Die Post', 'La Poste', 'La Posta', 'SBB', 'CFF', 'FFS', 'Swisscom', 'Salt', 'Sunrise', 'PostFinance', 'UBS', 'Credit Suisse',
  'Raiffeisen', 'ZKB', 'EU', 'European Union', 'Europäische Union', 'Union européenne', 'WHO', 'UNO', 'UN', 'OECD', 'ICD-10', 'DSGVO', 'GDPR', 'RGPD',
  'nDSG', 'DSG', 'LPD', 'OR', 'ZGB', 'CO', 'CC',
  // South Africa (property management, banking): laws and public bodies
  'CCMA', 'Labour Court', 'Labour Appeal Court', 'Western Cape High Court', 'Western Cape Division', 'Gauteng High Court', 'KwaZulu-Natal High Court',
  'Supreme Court of Appeal', 'Constitutional Court', 'Rental Housing Tribunal', 'Department of Employment and Labour', 'Department of Labour', 'UIF',
  'Master of the High Court', 'Deeds Office', 'NPA', 'Legal Practice Council', 'LRA', 'BCEA', 'EEA',
  'POPIA', 'POPI Act', 'PAIA', 'CSOS', 'STSMA', 'Sectional Titles Act', 'Body Corporate', 'Buffalo City Municipality', 'SARS', 'FNB', 'First National Bank', 'ABSA', 'ABSA BANK', 'Standard Bank', 'Nedbank', 'Capitec',
  // accounting terms the NER model takes for organisations in ledgers
  'Levies', 'Levy', 'Special Levy', 'Reserve Fund', 'Reserve Fund Levies', 'Balance b/f', 'Trial Balance', 'General Ledger', 'Water Recovered', 'Electricity Recovered',
  // roles and bodies in sectional-title schemes (South Africa)
  'Scheme', 'Trustees', 'Trustee', 'Caretaker', 'Managing Agent', 'Body Corporate', 'Conduct Rules', 'Security Desk', 'Portfolio Manager',
];

const PUBLIC = new Set(TERMS.map((t) => t.toLowerCase()));

/** "Hauptstadt der Schweiz", "capital of France", "nord de l'Italie": a description of a public place. */
const GEO_PHRASE =
  /^(?:(?:die|der|the|la|le|il|l')\s?)?(?:hauptstadt|landeshauptstadt|norden|süden|osten|westen|nordosten|südwesten|capital|north|south|east|west|capitale|nord|sud|est|ouest|centro|centre|center)\s+(?:der|des|von|vom|of|of the|de la|de l'|de|du|des|della|dell'|di|del)\s*(.+)$/i;

/**
 * Everyday nouns the models sometimes tag as a name, organisation or e-mail ("email", "Zelle exports", "Water Recovery
 * Review"). Kept to words that are not also common first or last names. A model hit made only of these words, public
 * terms and connectors is not personal data.
 */
const GENERIC = new Set(
  (
    'email e-mail mail emails message messages letter letters export exports import imports record records report reports review reviews summary ' +
    'statement statements invoice invoices receipt receipts budget budgets account accounts ledger ledgers balance balances payment payments transfer ' +
    'transfers transaction transactions document documents file files folder attachment attachments spreadsheet sheet table chart data recovery ' +
    'water electricity gas power insurance tax taxes levy levies fund funds reserve expense expenses income revenue cost costs fee fees rent deposit ' +
    'meeting minutes agenda notice contract contracts agreement policy update status analysis overview draft memo plan action actions item items ' +
    'owner owners tenant tenants unit units property properties committee board team department office management finance accounting'
  ).split(' '),
);
const CONNECTOR = new Set(['and', 'or', 'of', 'the', 'for', 'to', '&', '-', '–', 'und', 'der', 'die', 'das', 'de', 'la', 'le', 'des', 'du']);

/** "email", "Zelle exports", "Water Recovery Review": only everyday words, public terms and connectors. */
export function isGenericPhrase(s: string): boolean {
  const words = s.trim().toLowerCase().split(/\s+/).map((w) => w.replace(/^[("'“‘]+|[)"'”’.,;:!?]+$/g, '')).filter(Boolean);
  if (!words.length || !words.some((w) => GENERIC.has(w))) return false;
  return words.every((w) => GENERIC.has(w) || CONNECTOR.has(w) || PUBLIC.has(w));
}

/**
 * Courts, prosecutors and conciliation authorities, with their place: public bodies, not personal data, and the
 * assistant needs them to answer ("Arbeitsgericht Zürich", "Staatsanwaltschaft Winterthur/Unterland", "Labour Court
 * Johannesburg"). Only the body's own name: a firm called "Court Holdings Ltd" doesn't match.
 */
const PLACE = String.raw`(?:[ \t]+(?:des\s+Kantons|du\s+canton\s+de|of|in|de|du|di|der|des|für|d')?[ \t]*[\p{Lu}][\p{L}'-]*(?:\/[\p{Lu}][\p{L}'-]*)?){0,4}`;
const BODIES = [
      String.raw`(?:Kantonales\s+|Eidgenössisches\s+)?(?:Arbeits|Bezirks|Ober|Kantons|Handels|Miet|Verwaltungs|Sozialversicherungs|Straf|Zivil|Jugend|Amts|Land|Oberlandes|Familien|Versicherungs|Steuerrekurs|Zwangsmassnahmen|Kreis|Regional|Appellations)?gericht`,
      String.raw`(?:Ober|Jugend|Bundes)?(?:staats)?anwaltschaft|Staatsanwaltschaft|Friedensrichteramt|Schlichtungsbehörde|Schlichtungsstelle`,
      String.raw`(?:Labour|High|District|Magistrate'?s'?|Supreme|Regional|Constitutional|Small\s+Claims|Employment|County|Crown|Family)\s+Court|Court\s+of\s+Appeal|Employment\s+Tribunal|National\s+Prosecuting\s+Authority`,
      String.raw`Tribunal(?:\s+(?:cantonal|civil|pénal|administratif|d'arrondissement|des\s+prud'hommes|de\s+première\s+instance))?|Ministère\s+public|Cour\s+de\s+justice|Pretura|Procura\s+pubblica|Tribunale(?:\s+d'appello)?`,
].join('|');
const AUTHORITY = new RegExp(String.raw`^(?:(?:das|der|die|the|le|la|il)\s+)?(?:${BODIES})${PLACE}$`, 'u');
const AUTHORITY_IN_TEXT = new RegExp(String.raw`(?<![\p{L}])(?:${BODIES})${PLACE}`, 'gu');

/** Where courts and prosecutors are named in a text: a place the model finds inside one stays readable. */
export function authoritySpans(text: string): [number, number][] {
  return [...text.matchAll(AUTHORITY_IN_TEXT)].map((m) => [m.index!, m.index! + m[0].length]);
}

/** Is this detected span a known public term (exact, ignoring case and trailing punctuation)? */
export const isPublicTerm = (s: string): boolean => {
  const t = s.trim().replace(/[.,;:!?)]+$/, '');
  if (PUBLIC.has(t.toLowerCase()) || AUTHORITY.test(t)) return true;
  const geo = t.match(GEO_PHRASE);
  return !!geo && PUBLIC.has(geo[1].trim().toLowerCase());
};

/** A span that starts with a product/platform name followed only by model/version tokens: "MacBook Air 13", "Sonos Era 100". */
export function isProductLike(s: string): boolean {
  const words = s.trim().split(/\s+/);
  for (let n = Math.min(3, words.length); n >= 1; n--) {
    if (!PUBLIC.has(words.slice(0, n).join(' ').toLowerCase())) continue;
    return words.slice(n).every((w) => /^(?:[A-Z]{1,4}|\d+[A-Za-z]{0,3}|Pro|Max|Mini|Air|Plus|Ultra|Era|Master|Series|Edition|Business|Online)$/.test(w));
  }
  return false;
}

// ---------------------------------------------------------------- catalog (Rules sheet)

export const PUBLIC_TERMS_CATALOG: import('./types').RuleInfo[] = [
  { id: 'public-terms', group: 'exclude', type: 'PERSON/ORG/LOCATION', file: 'public-terms.ts', definition: 'Public names that stay readable: software and platforms, countries, public bodies (CH, EU, ZA), SA banks, laws, scheme roles', examples: [], conditions: 'Filters model hits and organisation rules; regex identifiers are never filtered', words: TERMS },
  { id: 'authority', group: 'exclude', type: 'ORG', file: 'public-terms.ts', definition: 'Courts, prosecutors and conciliation authorities with their place stay readable', examples: ['Arbeitsgericht Zürich', 'Staatsanwaltschaft Winterthur/Unterland', 'Labour Court Johannesburg'], re: AUTHORITY },
  { id: 'geo-phrase', group: 'exclude', type: 'LOCATION', file: 'public-terms.ts', definition: 'A description of a public place ("capital of …", "Hauptstadt der …")', examples: ['Hauptstadt der Schweiz', 'capital of France'], re: GEO_PHRASE },
];
