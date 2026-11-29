# Detection rules

Every rule Limenn uses to find personal data before text leaves the device, by entity type. Rules marked **new** were
added for the South African (POPIA) property-management documents in November 2026.

The exact regular expression of every rule, with definition, examples and conditions, is in the **Rules** sheet of
`pii-data/bench/results/benchmark.xlsx` (also `results/popia/benchmark.xlsx`). It is generated from the code
(`src/pii/catalog.ts`; each module lists its own rules next to its patterns), so it never drifts:
`node pii-data/bench.mjs rules` refreshes it, and `tests/rules-catalog.test.ts` checks that every example matches its
pattern.

Code: `src/pii/` — `regex.ts` (generic patterns), `structured.ts` (context rules), `finance.ts`, `health.ts`,
`merge.ts` (joining and conflicts), `pipeline.ts` (order, models, repeats), `filters.ts` / `public-terms.ts`
(exclusions), `custom.ts` (user rules), `guard.ts` (leak check).

## How a text is processed

| Step | What happens | Where |
|---|---|---|
| 1. Rules | All patterns below run over the whole text | `detectRegex` |
| 2. Models | BERT (names, organisations, places) and, if enabled, GLiNER (all types); spreadsheets: each distinct cell once | `detect` |
| 3. Conflicts | Overlapping hits: user mark > rule > model; same source → longer span wins | `mergeEntities` |
| 4. Joining | Name parts, address parts, town + postcode, building + street become one value | `merge.ts` |
| 5. Placeholders | Each value gets `[TYPE-n]`; the same value always the same placeholder in one conversation | `vault.ts` |
| 6. Repeats | Every value found once is replaced everywhere else in the text | `propagate` |
| 7. Leak guard | The cleaned text is scanned once more; risky leftovers are shown before sending | `guard.ts` |

Two global constraints apply to all rules:

- **Cell and row borders are never crossed (new).** Spaces in patterns match spaces only, not tabs or line breaks
  (`sameLine`), because a tab separates table cells and a line break separates rows (Excel, Word tables). A hit that
  still spans a tab keeps one cell: the one with the most digits for numbers, the last one for names, companies
  and addresses (`withinCell`).
- **Speed (new).** Conflicts are resolved with a character map, O(text); repeats are found in one left-to-right pass
  with a hash lookup per value length, O(text × distinct lengths). 1 M characters of spreadsheet: detection 0.2 s,
  cleaning 0.1 s (was 2.3 s and 5.8 s).

## Person (`PERSON`)

| Rule | Examples | Conditions |
|---|---|---|
| Self-introduction | "my name is max mustermann", "je m'appelle …", "mi chiamo …" | Stops at function words; works in lowercase |
| Chat intro | "hi, this is steven murphy", "hier ist eduard burri", "c'est julie" | Only after a greeting, at line start or after a speaker |
| Greeting | "Hi Steven,", "Dear Ms Meier,", "Liebe Frau Huber,", "Bonjour Claire," | Name followed by `,` or `!` |
| Thanks | "Danke, Eduard!", "Thanks Mia," | One capitalised word |
| Sign-off | Name alone on the line after "Kind regards", "Freundliche Grüsse", "Cordiali saluti" … | — |
| E-mail header | "From: Steven Murphy <…>", "An: …", "De : …" | Name before `<` |
| Labelled field | "Name: …", "Mieter: …", "Patient: GLOVER JAZMIN", "Client: …", "Kontakt: …" (71 labels, DE/FR/IT/EN) | Every word capitalised or ALL CAPS |
| Inverted name | "BOURCARD, Zoey", "RIVIÈRE, Claude" | Not a floor ("3. OG") or street |
| Ledger holder | "MOELLER, OLGA", "LINAKER, S-L MISS", "MOE001-D1 - MOELLER, OLGA" | Whole cell/line only; notes in capitals ("PAID, THANK YOU") excluded; holding/trust words → `ORG` |
| Initials | "M. Rossi", "J.-P. Favre", "A. B. Keller" | — |
| Honorific | "Herrn Kowalczyk", "Mme Rochat", "avv. Pedrazzini", "RA Dr. Meier" | — |
| Letter address block | "Herrn⏎Jonas Albrecht-Werner" | Salutation on its own line |
| Family | "Familie Meier", "famille Favre", "Famiglia Bernasconi" | — |
| Chat speaker | "[09:09] Odie (Support):" | — |
| **Table column (new)** | Cells under *Owner, Resident, Tenant, Occupant, Applicant, Debtor, Member, Trustee, Director, Landlord, Guarantor, Name, Contact person, Emergency contact, Next of kin, Account holder, Mieter, Eigentümer, Vermieter, Kontaktperson, Vorname, Nachname* | Header cell must match exactly; cell has letters and no digits/@; "Vacant", "n/a", "TBC", "-" skipped; a cell that is itself a label is skipped; holding/trust words → `ORG` |
| **Key/value table (new)** | "Tenant ⇥ Xolani Mabuza", "Account holder ⇥ Indlovu Rentals" | Two-cell rows whose first cell is one of the labels above; a two-column header ("Owner ⇥ Amount") is recognised by its next row starting with data |
| Model | BERT / GLiNER hits | Pass the proper-noun gate (see Exclusions) |

Name parts: "Anna Meier" also registers "Anna" as `[PERSON-1-FIRST]` and "Meier" as `[PERSON-1-SURNAME]`; parts
that are everyday words ("Wolf", "Rose") are only repeated right after an honorific.

## Organisation (`ORG`)

| Rule | Examples | Conditions |
|---|---|---|
| Institution head + name | "Klinik Bethanien", "Clinique La Colline", "Praxis Dr. Huber" | ≥ 2 words, no generic word |
| Name + institution word | "Lindenhof Clinic", "Helvetia Versicherungen", "Zuger Kantonalbank" | ≥ 2 words, no generic word |
| Legal form (CH/DE/EU) | "Favre Immobilier SA", "Limmat Consulting GmbH", "Brunner & Keller Treuhand AG", "… Sàrl / Sagl / KG / Stiftung" | Up to 4 capitalised words; partners joined by &/und/and/et |
| **Legal form (ZA/UK, new)** | "Blue Crane Painters CC", "Sandstone Property Partners (Pty) Ltd", "Smith Ndlovu Attorneys", "Ubuntu Housing NPC", "Mabuza Family Trust", "SMITH NDLOVU INC." | Up to 5 capitalised words; leading "Dear/To/From/Re/Attn/Landlord/Messrs/…" dropped |
| **Before a registration number (new)** | "Blue Crane Painters · Reg 2014/130186/23", "Ubuntu Glass & Aluminium · VAT 4135…" | Name directly before Reg / Reg. No. / Registration number / VAT / CK / CIPC + digit |
| **After a company phrase (new)** | "represented by Indlovu Rentals", "c/o …", "on behalf of …", "trading as …", "t/a …", "managing agent …" | — |
| **Table column (new)** | Cells under *Supplier, Contractor, Vendor, Company, Service provider, Managing agent, Employer, Lieferant, Firma, Arbeitgeber* | As for person columns |
| **Short name (new)** | "Indlovu Rentals" after "Indlovu Rentals CC" was found → `[ORG-1-SHORT]` | Legal form removed, ≥ 2 words left; restored exactly as written |
| Model | BERT / GLiNER hits | Not a public term or product |

## Address and place (`ADDRESS`, `POSTAL_CODE`, `LOCATION`)

| Rule | Examples | Conditions |
|---|---|---|
| German compound street | "Bahnhofstrasse 12", "Rosenweg 3a" | Ends in strasse/str./gasse/weg/platz/allee/ring/rain/halde/graben + number |
| Street word + number | "Sankt Leonhard Strasse 5", "Lake Road 12" | — |
| Number first (EN/ZA) | "221B Baker Street", "16 Kudu Street", "138 Wag-n-Bietjie Lane" | Street/Road/Avenue/Lane/Drive/Boulevard |
| French/Italian | "Rue du Lac 4", "Via Cantonale 10" | — |
| Street before postcode | "Spalenberg 57, 4051 Basel", "Im Lot 3⏎8610 Uster" | CH/DE/AT postcode must follow |
| Postcode + place | "8001 Zürich", "CH-9000 St. Gallen" | Space only (not a tab) |
| **Town and postcode after the street (new)** | "57 Kingfisher Drive, Knysna, 6571", "194 Kudu Street⏎Pinetown⏎3610", "…, 4051 Basel" | 4-digit (ZA/CH) or 5-digit (DE) code; parts found inside are absorbed; never over a user mark |
| **Building + street (new)** | "The Willows, 16 Kudu Street, Gqeberha, 6001" | Building or town without digits (≤ 40 chars) directly before a street, joined by ", " or a line break |
| **Sectional-title building (new)** | "The Willows Body Corporate", "THE WILLOWS BODY CORPORATE", "Disa Villas Homeowners Association", "… HOA", "… Sectional Title Scheme" | Name before these words |
| **Scheme / complex (new)** | "Sectional Title Scheme The Willows", "scheme known as Disa Villas", "SS The Willows", "complex Disa Villas" | Name after these words |
| **Unit in a building (new)** | "Unit 18, The Willows", "Flat 3, Kudu Court", "Door 12, Sea Breeze", "Section 4 …" | Unit/Flat/Door/Section/Apartment + number |
| **Complex word (new)** | "Disa Villas", "Protea Gardens", "Seaview Heights", "Kudu Mews" (Villas, Gardens, Heights, Manor, Mews, Lodge, Mansions, Towers, Estate, Village, Ridge, Terraces, Flats, Apartments, Residences) | Not after "Real, Insolvent, Deceased, Retirement, Student, Holiday, Industrial, Business, Office, Housing, Property, Council, Street, Road …" ("Real Estate") |
| **Table column (new)** | Cells under *Address, Postal / Physical / Street / Home / Residential / Billing / Forwarding / Previous address, Adresse, Anschrift, Postanschrift, Wohnadresse* | Cell has letters |
| **Repeat in any casing (new)** | "THE WILLOWS" after "The Willows" was found | Addresses ≥ 4 characters |
| Floor in front | "3. OG, Marktstr. 59" | Joined into the address |
| Model | BERT / GLiNER `LOCATION` | Countries and continents alone are public (see Exclusions) |

## Identifiers (`ID_NUMBER`, `NATIONAL_ID`, `CASE_REF`)

| Rule | Examples | Conditions |
|---|---|---|
| Swiss AHV | "756.1234.5678.97" | EAN-13 check digit; with separators also without |
| US SSN | "123-45-6789" | — |
| **ZA company registration (new)** | "2016/495765/07", "1994/065980/07" | YYYY/NNNNNN/NN |
| Labelled ID | "Invoice no. 2025-1088", "Kundennummer: 705077", "N° patient 834126", "Policy No: AB-1234-XY" (98 labels) | ≥ 3 digits, not a bare year; AHV/IBAN excluded |
| Case reference | "Az. 12 O 345/24", "Aktenzeichen: VN-2026-00412", "Case No. 2024/118", "Réf. dossier: B-3391" | Own type `CASE_REF` |
| Court numbers | "4A_123/2020", "nos. 511 and 513", "application no. 32340/96" | — |
| Payment reference | "3201/KAL/001869" | — |
| Long digit run | 9–19 digits | Not an amount, phone or date |
| Codes | "D9QCBRN6LB", "BW95664TX", "ENG-NY-20230849", "W585016", "T-35852", UUIDs, 16+ char hex tokens | Standards (ISO, DIN, COVID …), BIC, ISIN, SWIFT codes excluded |
| Swiss plates, health card, GLN, ZSR, VIN | "ZH 123456", "807…" (20 digits), "76…" (13 digits), "A123456", 17-char frame numbers | "BE 2025"-like matches excluded |
| Vehicle plate near a vehicle word | "registration EC 321-654", "Toyota Fortuner, EC 456-789", "CA 123-456", **Gauteng "YZ 14 NH GP" (new)** | Vehicle word within 60 characters before; spaces only (new) |
| Labelled plate | "license plate K4R-278", "Kennzeichen ZH 123456" | — |
| **Table column (new)** | Cells under *ID number, Identity number, SA ID, Passport no., Account no./number, Reg. No., Registration (number), Company reg. no., VAT no., Tax number, Kontonummer, Steuernummer* | Cell has a digit |

## Contact and finance numbers

| Type | Rule | Examples | Conditions |
|---|---|---|---|
| `EMAIL` | Address with Unicode letters | "hadivià@aol.com" | — |
| `URL` | http(s) links, profiles, `www.` hosts | "linkedin.com/in/…", "www.anna-meier.ch" | Schema/standard hosts (w3.org, schemas.*, example.com …) excluded |
| `PHONE` | International and national | "+41 79 123 45 67", "+27 73 133 2396", "084-712-4898", "(555) 123-4567" | 9–15 digits; never into the next cell/row (new) |
| `IBAN` | Valid IBAN | "CH93 0076 2011 6238 5295 7" | Mod-97 check |
| `IBAN` | Labelled | "IBAN: DE12 3456 …" | Without the check |
| `CREDIT_CARD` | Luhn-valid 13–19 digits; card-shaped groups; number after a card label | "4532 1187 6548 3951" | — |
| `IP` | IPv4, IPv6, compressed IPv6 | "2001:db8::1" | — |

## Dates (`DATE`)

| Rule | Examples |
|---|---|
| Numeric | "05.01.2026", "2026-03-01", "01/16/2026", "3/14/26", "05.01.26" |
| Written | "20 mars 2026", "1er août 2025", "24th September 2026", "September 24th, 2026", "3. März" |
| Periods | "03/2019", "März 2019", "mars 2019" |
| Year in context | "born in 1974", "seit 2019", "depuis 2015", "between 1982 and 1984", "1982–1984" |

In spreadsheets dates are kept readable, unless the sheet contains birth or death dates (`keepTypesFor`).

## Money (`FINANCIAL`)

Default policy **none**: amounts stay readable so the AI can calculate (arrears, deposits, levies).

| Policy | What is masked |
|---|---|
| `none` (default) | No amounts |
| `context` | Amounts with a personal-finance word within 60 characters on the line (salary, rent, deposit, debt, balance, loan … 160 words in DE/FR/IT/EN) |
| `all` | Every amount; also automatic for bank statements, payslips and tax notices |

Amount shapes: "CHF 1'790.00", "€ 1.200,50", "108'000 Fr.", "50k", "3 Mio.". The South African rand ("R 6 969.00") is not a recognised currency yet.

## Health (`HEALTH`, special personal information)

| Rule | Examples |
|---|---|
| Labelled field | "Diagnose: …", "Current medication: …", "Allergies: …" (38 labels) |
| Trigger phrase | "leidet an …", "suffers from …", "diagnosed with …", "souffre de …", "allergic to …" (73 phrases) |
| Sick-leave note | "(on sick leave, generalised anxiety disorder)" |
| Lexicon | 324 conditions and 146 medications in DE/FR/IT/EN, with dose ("Sertralin 50 mg"); **new:** hospital stays, surgery, cancer treatment and disabilities ("wheelchair", "visually impaired", "hearing impaired", "disability") |
| Unknown drug + dose | "Quviviq 50 mg" |
| Medical word endings | -itis, -karzinom, -syndrom, -störung, -insuffizienz, -fraktur, -pathie … |

## Marital status (`MARITAL_STATUS`) and occupation (`OCCUPATION`) — new

Own types with their own placeholders (`[MARITAL-STATUS-1]`, `[OCCUPATION-1]`). Only where they are stated about
someone, so "a single payment" or "the position of the meter" stay readable. Code: `demographic.ts`.

| Rule | Examples | Conditions |
|---|---|---|
| Form field | "Marital status Single", "Zivilstand: ledig", "État civil : marié", "Position Teacher", "Beruf: Informatiker", "Job title Senior Engineer" | Label at the start of a line, then `:`, a tab or spaces; marital value from the word list below; occupation 1–5 words without digits |
| Table column / key column | Cells under *Marital status, Civil status, Familienstand, Zivilstand, État civil, Stato civile* and *Occupation, Profession, Job title, Position, Beruf, Tätigkeit, Funktion, Métier, Professione* | As for person columns (see Person) |
| Marital statement | "is divorced", "ist verheiratet", "est veuve", "recently married", "single mother", "alleinerziehend" | Verb or role before the word |
| Occupation statement | "works as an electrician", "employed as …", "arbeitet als …", "travaille comme …", "lavora come …" | Up to 3 words, cut before "at / in / for / bei / chez …" |
| Occupation after "is a" | "Der Mieter Kaiser ist Lehrer", "she is a nurse", "è infermiera" | Job from a list of 191 common jobs (EN/DE/FR/IT, with feminine forms) |

Marital words: single, married, divorced, widowed, separated, engaged, civil partnership, life partner, cohabiting ·
ledig, verheiratet, geschieden, verwitwet, getrennt (lebend), verlobt, eingetragene Partnerschaft · célibataire,
marié(e), divorcé(e), veuf/veuve, séparé(e), pacsé(e) · celibe, nubile, coniugato/a, sposato/a, divorziato/a,
vedovo/a, separato/a, unione domestica.

## Exclusions (what is not masked)

| Rule | Examples | Applies to |
|---|---|---|
| Public terms | Software and platforms (Teams, Excel, ChatGPT), countries, public bodies (SUVA, FINMA, SARS, CSOS), SA banks (Standard Bank, Nedbank, Capitec, FNB, ABSA), laws (POPIA, PAIA, STSMA), scheme roles (Trustees, Managing Agent, Body Corporate) | Model hits and **organisation rules (new)** |
| Products | "MacBook Air 13", "Sonos Era 100" | Model hits only |
| Proper-noun gate | Roles and pronouns ("the applicant", "die Beschwerdeführerin", "she"), "Ministry of …", ALL-CAPS phrases with articles or verbs | Model hits only |
| Number types need a digit | "customer account" labelled as an ID | Model hits only |
| **Durations are not dates (new)** | "14-day deadline", "30 days", "3 Monate", "dans 10 jours" | Model `DATE` hits need a year, a day/month number pair or a month name with a number |
| Allow list | User's "send unchanged" values | All hits |
| Generic organisation words | "Critical Illness Insurance", "Bank Security Team" | Organisation rules |

## User rules (`custom.ts`)

Words or shapes the user always protects (`#` digit, `A` letter, `*` up to 2 characters inside a word), stored on
the device. They win over every other detection.

## Leak guard (`guard.ts`)

After cleaning, before sending: known real values still present (any casing), e-mail addresses, long numbers,
amounts, health terms, lowercase self-introductions. High risks stop auto-send; low ones (amounts, long numbers) are
only shown.

## Known gaps (POPIA benchmark, November 2026)

| Gap | Count | Status |
|---|---|---|
| Debt and income amounts | 228 | Policy decision: kept readable by default |
| Health / disability phrases | 12 of 19 | Terms are caught; longer phrases ("uses a wheelchair") only partly |
| A town on its own ("George") | 1 | — |
| Rand amounts ("R 6 969.00") not recognised as money | — | Matters only with policy `context` / `all` |

Benchmark: `BENCH_RESULTS=popia node pii-data/bench.mjs run rules,bert,full ZA` → `pii-data/bench/results/popia/`.
When adding or changing a rule: add or update its entry in the module's catalog (id, definition, examples), update
this file, run `npm test`, `node pii-data/run.mjs gaps` and `node pii-data/bench.mjs rules`.
