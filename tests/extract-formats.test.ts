import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { hasFixture } from './fixtures';
import { emlText, extractText, htmlText, rtfText } from '../src/docvault/extract';
import { composeMessage } from '../src/shared/compose';
import type { JobState } from '../src/shared/jobs';

const enc = (s: string) => new TextEncoder().encode(s);

describe('document formats', () => {
  it('reads RTF with escapes and drops the font table', () => {
    const t = rtfText("{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 Sehr geehrte Frau M\\'fcller,\\par IBAN CH93 0076 2011 6238 5295 7\\par Gr\\u252?sse}");
    expect(t).toBe('Sehr geehrte Frau Müller,\nIBAN CH93 0076 2011 6238 5295 7\nGrüsse');
  });
  it('reads HTML without scripts and styles', () => {
    expect(htmlText('<style>p{}</style><p>Anna&nbsp;Meier</p><script>x()</script><div>Zürich</div>')).toBe('Anna Meier\nZürich');
  });
  it('reads e-mails: decoded headers, quoted-printable body, attachment names', () => {
    const eml = [
      'From: =?UTF-8?Q?J=C3=BCrg_Keller?= <juerg@keller.ch>', 'To: anna@meier.ch', 'Subject: Vertrag', 'Content-Type: multipart/mixed; boundary="b1"', '',
      '--b1', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', 'Gr=C3=BCezi Anna, anbei der Vertrag.', '',
      '--b1', 'Content-Type: application/pdf; name="vertrag.pdf"', 'Content-Disposition: attachment; filename="vertrag.pdf"', '', 'JVBERi0=', '--b1--',
    ].join('\r\n');
    const t = emlText(eml);
    expect(t).toContain('From: Jürg Keller <juerg@keller.ch>');
    expect(t).toContain('Grüezi Anna, anbei der Vertrag.');
    expect(t).toContain('[attachments: vertrag.pdf]');
  });
  it('reads Excel sheets and PowerPoint slides', async () => {
    const x = new JSZip();
    x.file('xl/workbook.xml', '<workbook><sheets><sheet name="Lohn" sheetId="1"/></sheets></workbook>');
    x.file('xl/sharedStrings.xml', '<sst><si><t>Name</t></si><si><t>Anna Meier</t></si></sst>');
    x.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>7450</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>');
    const xl = await extractText('lohn.xlsx', await x.generateAsync({ type: 'uint8array' }), { pdfjs: null });
    expect(xl.text).toBe('--- Sheet Lohn ---\nName\t7450\nAnna Meier');
    const p = new JSZip();
    p.file('ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>Zweite</a:t></a:r></a:p></p:sld>');
    p.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>Mandant: </a:t></a:r><a:r><a:t>Anna Meier</a:t></a:r></a:p></p:sld>');
    const pp = await extractText('deck.pptx', await p.generateAsync({ type: 'uint8array' }), { pdfjs: null });
    expect(pp.text).toBe('--- Slide 1 ---\nMandant: Anna Meier\n\n--- Slide 2 ---\nZweite');
  });
  it('reads Word: headers, footers, line breaks, table rows, text boxes once, no tab-stop definitions', async () => {
    const w = (body: string) => `<w:document><w:body>${body}</w:body></w:document>`;
    const z = new JSZip();
    z.file('word/document.xml', w(
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Herr Thomas Lorenz</w:t><w:br/></w:r><w:r><w:t>Bahnhofstraße 59</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t xml:space="preserve">Konto </w:t></w:r><w:r><w:tab/><w:t>DE87 &amp; Co</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Monat</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Offen</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Juni</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1.340,00</w:t></w:r></w:p><w:p><w:r><w:t>EUR</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '<w:p><w:r><w:t>Vor</w:t></w:r><w:r><mc:AlternateContent><mc:Choice><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></mc:Choice>' +
      '<mc:Fallback><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t>nach</w:t></w:r></w:p>',
    ));
    z.file('word/header1.xml', '<w:hdr><w:p><w:r><w:t>Seidel Immobilien GmbH</w:t></w:r></w:p></w:hdr>');
    z.file('word/header2.xml', '<w:hdr><w:p><w:r><w:t>Seidel Immobilien GmbH</w:t></w:r></w:p></w:hdr>');
    z.file('word/footer1.xml', '<w:ftr><w:p><w:r><w:t>Ref LS97768</w:t></w:r></w:p></w:ftr>');
    const { text } = await extractText('brief.docx', await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), { pdfjs: null });
    expect(text).toBe([
      '--- Header ---\nSeidel Immobilien GmbH',
      'Herr Thomas Lorenz\nBahnhofstraße 59',
      'Konto \tDE87 & Co',
      'Monat\tOffen\nJuni\t1.340,00 EUR',
      'Box',
      'Vornach',
      '--- Footer ---\nRef LS97768',
    ].join('\n\n'));
  });
  it('orders Excel sheets by the workbook, not by part name, and reads inline and rich strings', async () => {
    const x = new JSZip();
    x.file('xl/workbook.xml', '<workbook><sheets><sheet name="Erste" sheetId="1" r:id="rId2"/><sheet name="Zweite" sheetId="2" r:id="rId1"/></sheets></workbook>');
    x.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>');
    x.file('xl/sharedStrings.xml', '<sst><si><r><t>Anna </t></r><r><t>Meier</t></r><rPh><t>X</t></rPh></si><si/><si><t>A&amp;B</t></si></sst>');
    x.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c></row></sheetData></worksheet>');
    x.file('xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"/><row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2" t="inlineStr"><is><t>Zug</t></is></c><c r="D2" t="s"><v>1</v></c></row></sheetData></worksheet>');
    const { text } = await extractText('l.xlsx', await x.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), { pdfjs: null });
    expect(text).toBe('--- Sheet Erste ---\nAnna Meier\t\tZug\n\n--- Sheet Zweite ---\nA&B');
  });
  it('explains that images need OCR when none is available', async () => {
    await expect(extractText('scan.png', enc('x'), { pdfjs: null })).rejects.toThrow(/OCR/);
  });
});

describe('composeMessage', () => {
  const job = { items: [
    { kind: 'prompt', clean: 'Fasse zusammen.' },
    { kind: 'file', name: 'brief.pdf', clean: 'Sehr geehrte [PERSON-1]' },
  ] } as unknown as JobState;
  it('attaches cleaned documents as files by default', () => {
    const m = composeMessage(job);
    expect(m.files.map((f) => f.name)).toEqual(['document-1.redacted.txt']);
    expect(m.text).not.toContain('[PERSON-1]');
  });
  it('writes them into the message when uploads are refused', () => {
    const m = composeMessage(job, { inline: true });
    expect(m.files).toEqual([]);
    expect(m.text).toContain('<document name="document-1">\nSehr geehrte [PERSON-1]\n</document>');
  });
});

describe('public places', () => {
  it('keeps countries and descriptions of them readable, but not cities or addresses', async () => {
    const { isPublicTerm } = await import('../src/pii/public-terms');
    for (const t of ['Schweiz', 'Hauptstadt der Schweiz', 'capital of France', "nord de l'Italie"]) expect(isPublicTerm(t)).toBe(true);
    for (const t of ['Zürich', 'Seestrasse 4', 'Hauptstadt der Kanton Zug']) expect(isPublicTerm(t)).toBe(false);
  });
});

describe('placeholders split by a streaming page', () => {
  it('moves each split placeholder whole into the node where it starts', async () => {
    const { joinSplitValues } = await import('../src/content/split');
    expect(joinSplitValues(['Month\t[DATE-', '1]\tR 1 577.00'])).toEqual(['Month\t[DATE-1]', '\tR 1 577.00']);
    expect(joinSplitValues(['[', 'PERSON', '-5', '] owes'])).toEqual(['[PERSON-5]', '', '', ' owes']);
    expect(joinSplitValues(['a [ORG-2] b [PER', 'SON-1-FIRST] c'])).toEqual(['a [ORG-2] b [PERSON-1-FIRST]', ' c']);
    expect(joinSplitValues(['nothing [here]', ' to do'])).toBeNull();
    expect(joinSplitValues(['[DATE-1]', ' whole'])).toBeNull();
  });
  it('does not take a duration for a date', async () => {
    const { isDateLike } = await import('../src/pii/pipeline');
    for (const s of ['14-day deadline', '14-day', '30 days', '3 Monate', 'within 7 days', '10 jours']) expect(isDateLike(s)).toBe(false);
    for (const s of ['24.04.2026', 'January 2026', '3 March', '2026-03-01', 'May 2026', 'today']) expect(isDateLike(s)).toBe(true);
  });
});

describe('PDFs that cannot be read say why', () => {
  it('password, damaged, other', async () => {
    const { pdfProblem } = await import('../src/docvault/extract');
    expect(pdfProblem('a.pdf', { name: 'PasswordException', message: 'No password given' })).toBe('a.pdf is password-protected. Save a copy without the password and add that.');
    expect(pdfProblem('a.pdf', { name: 'InvalidPDFException', message: 'Invalid PDF structure.' })).toContain('damaged');
    expect(pdfProblem('a.pdf', { message: 'boom' })).toBe('a.pdf could not be read (boom).');
  });
  it.skipIf(!hasFixture('sample_contract.pdf'))('a cut-off PDF fails with that reason', async () => {
    const { readFileSync } = await import('node:fs');
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const whole = new Uint8Array(readFileSync('fixtures/sample_contract.pdf'));
    await expect(extractText('cut.pdf', whole.slice(0, 3000), { pdfjs })).rejects.toThrow('damaged');
  });
});
