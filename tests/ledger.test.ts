import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { extractText } from '../src/docvault/extract';
import { detect, keepTypesFor, redact } from '../src/pii/pipeline';
import { mergeEntities } from '../src/pii/merge';
import { detectRegex } from '../src/pii/regex';
import { DEFAULT_SETTINGS } from '../src/pii/types';
import { Vault } from '../src/pii/vault';

// Synthetic data shaped like a property-management export (customer ledger, trial balance, complaint letter).
const settings = { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false };
// After merging, as the pipeline does (overlapping raw hits are resolved there).
const found = (t: string) => mergeEntities(detectRegex(t)).map((e) => [e.type, e.text]);

describe('account holders in ledgers', () => {
  it('takes the rest of a "CODE - NAME" cell as the holder, without (SOLD), # and honorifics', () => {
    const t = 'ABC001-D1 - MUSTER, ANNA\nDEF002-D4 - HANNA LEA VAN DER BERG\nGHI003-D7 - WALKER, KEN MR(SOLD)\nJKL004-D9 - ACME PROPERTY HOLDINGS (SOLD)\nMNO005-D2 - SMITH, JP #(SOLD)';
    const r = found(t);
    expect(r).toContainEqual(['PERSON', 'MUSTER, ANNA']);
    expect(r).toContainEqual(['PERSON', 'HANNA LEA VAN DER BERG']);
    expect(r).toContainEqual(['PERSON', 'WALKER, KEN']);
    expect(r).toContainEqual(['ORG', 'ACME PROPERTY HOLDINGS']);
    expect(r).toContainEqual(['PERSON', 'SMITH, JP']);
  });
  it('finds ALL-CAPS "SURNAME, FIRST" alone in a cell', () => {
    const r = found('2026-07-01\tTESTER, SALLY & MAGGIE\t800.00\nLINDER, S-L MISS\t12.00');
    expect(r).toContainEqual(['PERSON', 'TESTER, SALLY & MAGGIE']);
    expect(r).toContainEqual(['PERSON', 'LINDER, S-L']);
  });
  it('leaves capitalised headings in running text alone', () => {
    const r = found('NOTE, PLEASE READ the attached rules before the meeting.');
    expect(r.filter(([type]) => type === 'PERSON')).toEqual([]);
  });
  it('does not take a ledger description for a name', () => {
    const r = found('ABC001-D1 - Water (2026-03-31 to 2026-04-30)');
    expect(r.filter(([type]) => type === 'PERSON')).toEqual([]);
  });
});

describe('references and vehicles', () => {
  it('keeps a slash payment reference together instead of a phone number + postcode', () => {
    const r = found('FIRST NATIONAL BANK: 5551234\t1234/XYZ/009988 1234/XYZ/00998\tPayment - Thank you');
    expect(r).toContainEqual(['ID_NUMBER', '1234/XYZ/009988']);
    expect(r.filter(([type]) => type === 'PHONE' || type === 'POSTAL_CODE')).toEqual([]);
  });
  it('does not join a code and the next spreadsheet cell into a postcode', () => {
    expect(found('00186\tPayment').filter(([type]) => type === 'POSTAL_CODE')).toEqual([]);
    expect(found('Marktgasse 5, 3011 Bern')).toContainEqual(['POSTAL_CODE', '3011 Bern']);
  });
  it('finds vehicle registrations near a vehicle word', () => {
    const r = found('My vehicle is a silver Suzuki Swift, registration EC 321-654.\nA dark Toyota Fortuner, CA 456-789, was parked there.');
    expect(r).toContainEqual(['VEHICLE_PLATE', 'EC 321-654']);
    expect(r).toContainEqual(['VEHICLE_PLATE', 'CA 456-789']);
    expect(found('See Rule 2.3 and section AB 12-34 of the rules.').filter(([, v]) => v === 'AB 12-34')).toEqual([]);
  });
});

describe('spreadsheets keep their dates', () => {
  it('keeps dates in spreadsheets, not in letters or sheets with birth dates', () => {
    expect(keepTypesFor('ledger.xlsx', 'Date\tAmount')).toEqual(['DATE']);
    expect(keepTypesFor('letter.pdf', 'Date\tAmount')).toBeUndefined();
    expect(keepTypesFor('staff.xlsx', 'Name\tDate of birth')).toBeUndefined();
  });
  it('redacts names but not posting dates in a ledger', async () => {
    const text = 'ABC001-D1 - MUSTER, ANNA\nDate\tSource\tDebit\tCredit\n2026-07-01\tInvoice INV01437\t82.88\t\n2026-07-23\tPayment\t\t800.00';
    const vault = new Vault();
    const r = await redact(text, { settings, vault, keepTypes: keepTypesFor('ledger.xlsx', text) });
    expect(r.clean).toContain('2026-07-01');
    expect(r.clean).toContain('2026-07-23');
    expect(r.clean).not.toContain('MUSTER');
    expect(vault.restore(r.clean)).toBe(text);
  });
});

/** A minimal .xlsx with a date style (numFmtId 14) and a gap between cells. */
async function sheet(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="Ledger" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/styles.xml', '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>');
  zip.file('xl/sharedStrings.xml', '<sst><si><t>Date</t></si><si><t>Debit</t></si><si><t>Credit</t></si><si><t>Balance b/f</t></si></sst>');
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c><c r="D1" t="s"><v>2</v></c></row>' +
      '<row r="2"><c r="A2" s="1"><v>46204</v></c><c r="B2" t="s"><v>3</v></c><c r="D2"><v>2575.29</v></c></row>' +
      '<row r="3"><c r="A3" t="inlineStr"><is><t>note</t></is></c><c r="C3"><v>10</v></c></row>' +
      '</sheetData></worksheet>',
  );
  return zip.generateAsync({ type: 'uint8array' });
}

describe('xlsx text', () => {
  it('keeps column positions and writes date serials as dates', async () => {
    const { text } = await extractText('ledger.xlsx', await sheet(), { pdfjs: null });
    expect(text).toBe('--- Sheet Ledger ---\nDate\t\tDebit\tCredit\n2026-07-01\tBalance b/f\t\t2575.29\nnote\t\t10');
  });
});

describe('spreadsheets read once per distinct cell', () => {
  it('collapses cells that differ only in numbers', async () => {
    const { distinctCells } = await import('../src/pii/pipeline');
    const t = '--- Sheet A ---\nWater (2026-03-31) - Usage: 2.8\t82.88\nWater (2026-04-30) - Usage: 3.3\t97.68\nMUSTER, ANNA\t1\nMUSTER, ANNA\t2';
    expect(distinctCells(t)).toBe('Water (2026-03-31) - Usage: 2.8\nMUSTER, ANNA');
  });
  it('places a model hit at every occurrence in the sheet', async () => {
    const text = 'Owner\tAmount\nZoey Brandt\t10\nZoey Brandt\t20';
    const ner = async (t: string) => {
      const i = t.indexOf('Zoey Brandt');
      return i < 0 ? [] : [{ entity: 'B-PER', score: 0.99, word: 'Zoey' }, { entity: 'I-PER', score: 0.99, word: 'Brandt' }];
    };
    const r = await redact(text, { settings: { ...DEFAULT_SETTINGS, enableJev: false }, vault: new Vault(), ner, tabular: true });
    expect(r.clean).toBe('Owner\tAmount\n[PERSON-1]\t10\n[PERSON-1]\t20');
  });
});

describe('capital notes are not names', () => {
  it('ignores ALL-CAPS notes with a comma', () => {
    const r = found('2026-10-06\tPhonecall\tPhonecall: AGM REMINDER - NOT ATTENDING, NOMINATED A PROXY\t\t0.0');
    expect(r.filter(([type]) => type === 'PERSON')).toEqual([]);
  });
});

describe('tables (POPIA registers)', () => {
  it('never runs a number into the next cell or row', () => {
    const r = found('Unit\tResident\tVehicle\tRegistration\tRemote no.\tCell\n52\tKagiso Zungu\tToyota Corolla\tYZ 14 NH GP\t31430\t084-299-3175\n1\tLwazi Mabuza');
    for (const [, text] of r) expect(text).not.toMatch(/[\t\n]/);
    expect(r).toContainEqual(['PHONE', '084-299-3175']);
    expect(r).toContainEqual(['VEHICLE_PLATE', 'YZ 14 NH GP']);
  });
  it('masks cells under person, address and ID headers, and key/value rows', () => {
    const r = found('Unit\tOwner\tID number\tPostal address\tBank\n18\tRADEBE, LWAZI\t8001015009087\tPO Box 12, George, 6530\tStandard Bank\n19\tVacant\t\t\t');
    expect(r).toContainEqual(['PERSON', 'RADEBE, LWAZI']);
    expect(r).toContainEqual(['ADDRESS', 'PO Box 12, George, 6530']);
    expect(r.some(([, t]) => t === 'Vacant' || t === 'Bank')).toBe(false);
    const kv = found('Landlord\tIndlovu Rentals CC\nTenant\tXolani Mabuza\nRegistration number\t2016/495765/07');
    expect(kv).toContainEqual(['ORG', 'Indlovu Rentals CC']);
    expect(kv).toContainEqual(['PERSON', 'Xolani Mabuza']);
    expect(kv).toContainEqual(['ID_NUMBER', '2016/495765/07']);
    expect(kv.some(([, t]) => t === 'Tenant')).toBe(false);
  });
});

describe('buildings, companies and full addresses (POPIA)', () => {
  const rulesOnly = { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false };
  const clean = async (t: string) => (await redact(t, { settings: rulesOnly, vault: new Vault() })).clean;
  const full = async (t: string) => (await detect(t, { settings: rulesOnly })).entities.map((e) => [e.type, e.text]);
  it('takes town and postcode into the address, also over line breaks', async () => {
    expect(await full('Mrs B Mabuza\n57 Kingfisher Drive, Knysna, 6571')).toContainEqual(['ADDRESS', '57 Kingfisher Drive, Knysna, 6571']);
    expect(await full('Owner: 194 Kudu Street\nPinetown\n3610\nAccount 12')).toContainEqual(['ADDRESS', '194 Kudu Street\nPinetown\n3610']);
  });
  it('finds complexes by context and joins them to the street', async () => {
    const r = await full('The premises are Unit 9, The Willows, 16 Kudu Street, Gqeberha, 6001.');
    expect(r).toContainEqual(['ADDRESS', 'The Willows, 16 Kudu Street, Gqeberha, 6001']);
    expect(found('DISA VILLAS BODY CORPORATE')).toContainEqual(['ADDRESS', 'DISA VILLAS']);
    expect(found('Levies for Protea Gardens are due.')).toContainEqual(['ADDRESS', 'Protea Gardens']);
    expect(found('She works in Real Estate.').some(([t]) => t === 'ADDRESS')).toBe(false);
  });
  it('finds companies by legal form and by context, and links the short name', async () => {
    const r = found('Sandstone Property Partners (Pty) Ltd and Smith Ndlovu Attorneys\nBlue Crane Painters · Reg 2014/130186/23\nrepresented by Indlovu Rentals, and');
    for (const v of ['Sandstone Property Partners (Pty) Ltd', 'Smith Ndlovu Attorneys', 'Blue Crane Painters', 'Indlovu Rentals']) expect(r).toContainEqual(['ORG', v]);
    expect(await clean('Indlovu Rentals CC manages the scheme. Pay Indlovu Rentals by EFT.')).toBe('[ORG-1] manages the scheme. Pay [ORG-1-SHORT] by EFT.');
  });
  it('repeats a building name found once, in any casing', async () => {
    expect(await clean('The Willows Body Corporate\nLevy statement for THE WILLOWS, unit 4')).toBe('[ADDRESS-1] Body Corporate\nLevy statement for [ADDRESS-1], unit 4');
  });
});

describe('marital status and occupation (own types)', () => {
  it('finds them in forms, tables and statements', () => {
    const f = found('Date of birth 01/04/1953\nMarital status Single\nEmployer Savanna Foods (Pty) Ltd\nPosition Teacher\nGross income R 37 196.00');
    expect(f).toContainEqual(['MARITAL_STATUS', 'Single']);
    expect(f).toContainEqual(['OCCUPATION', 'Teacher']);
    const t = found('Zivilstand\tgeschieden\nNationalität\tSchweiz\nBeruf\tPflegefachfrau HF');
    expect(t).toContainEqual(['MARITAL_STATUS', 'geschieden']);
    expect(t).toContainEqual(['OCCUPATION', 'Pflegefachfrau HF']);
    expect(found('Der Mieter Kaiser ist Lehrer und hält eine Katze.')).toContainEqual(['OCCUPATION', 'Lehrer']);
    expect(found('She works as an electrician at a mine and is divorced.')).toEqual(expect.arrayContaining([['OCCUPATION', 'electrician'], ['MARITAL_STATUS', 'divorced']]));
  });
  it('leaves ordinary uses of the words alone', () => {
    const t = 'Pay in a single payment. The position of the meter is shown. The job card is attached. Teachers and nurses welcome.';
    expect(found(t).filter(([type]) => type === 'MARITAL_STATUS' || type === 'OCCUPATION')).toEqual([]);
  });
  it('gets its own placeholders', async () => {
    const r = await redact('Marital status Married\nPosition Nurse', { settings: { ...DEFAULT_SETTINGS, enableNer: false, enableJev: false }, vault: new Vault() });
    expect(r.clean).toBe('Marital status [MARITAL-STATUS-1]\nPosition [OCCUPATION-1]');
  });
});
