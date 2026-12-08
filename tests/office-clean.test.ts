import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { cleanOfficeFile, cleanValues, cleanXml, indexes, otherText, StillContainsData, stripAuthors, ValueIndex, verifyClean } from '../src/office/clean';
import { restoreOfficeFile } from '../src/office/restore';
import { Vault } from '../src/pii/vault';

const vault = new Vault();
const ph = (type: Parameters<Vault['placeholderFor']>[0], v: string) => ({ text: v, placeholder: vault.placeholderFor(type, v) });
const ENTITIES = [ph('PERSON', 'Anna Müller'), ph('EMAIL', 'anna@firm.ch'), ph('ADDRESS', 'Bahnhofstrasse 12\n8001 Zürich'), ph('POSTAL_CODE', '8001')];
const values = cleanValues(ENTITIES);

/** A small but real Word file: split runs, header, comment with author, alt text, mail link, thumbnail, properties. */
async function wordFile() {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<Types><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/core.xml" ContentType="c"/><Override PartName="/docProps/custom.xml" ContentType="x"/></Types>');
  z.file('_rels/.rels', '<Relationships><Relationship Id="rId1" Target="word/document.xml"/><Relationship Id="rId2" Target="docProps/thumbnail.jpeg"/><Relationship Id="rId3" Target="docProps/custom.xml"/></Relationships>');
  z.file(
    'word/document.xml',
    '<w:document><w:body>' +
      '<w:p><w:r><w:t>Dear An</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>na Mül</w:t></w:r><w:r><w:t>ler, please confirm.</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Bahnhofstrasse 12</w:t></w:r></w:p><w:p><w:r><w:t>8001 Zürich</w:t></w:r></w:p>' +
      '<w:tbl><w:tblGrid><w:gridCol w:w="8001"/></w:tblGrid></w:tbl>' +
      '<wp:docPr id="1" name="Picture 1" descr="Photo of Anna Müller"/>' +
      '<w:ins w:id="5" w:author="Anna Müller" w:initials="AM"><w:r><w:t>new</w:t></w:r></w:ins>' +
      '</w:body></w:document>',
  );
  z.file('word/_rels/document.xml.rels', '<Relationships><Relationship Id="rId9" Type="hyperlink" Target="mailto:anna@firm.ch" TargetMode="External"/></Relationships>');
  z.file('word/header1.xml', '<w:hdr><w:p><w:r><w:t>Anna Müller · confidential</w:t></w:r></w:p></w:hdr>');
  z.file('word/comments.xml', '<w:comments><w:comment w:id="0" w:author="Peter Kurz" w:initials="PK"><w:p><w:r><w:t>Check</w:t></w:r></w:p></w:comment></w:comments>');
  z.file('docProps/core.xml', '<cp:coreProperties><dc:title>Letter to Anna Müller</dc:title><dc:creator>Peter Kurz</dc:creator><cp:lastModifiedBy>Peter Kurz</cp:lastModifiedBy></cp:coreProperties>');
  z.file('docProps/app.xml', '<Properties><Company>Kurz Treuhand</Company></Properties>');
  z.file('docProps/custom.xml', '<Properties><property name="MSIP_Label"><vt:lpwstr>Confidential</vt:lpwstr></property></Properties>');
  z.file('docProps/thumbnail.jpeg', new Uint8Array([1, 2, 3]));
  z.file('word/media/image1.png', new Uint8Array([4, 5]));
  return z.generateAsync({ type: 'uint8array' });
}

const text = async (bytes: Uint8Array, path: string) => (await JSZip.loadAsync(bytes)).file(path)?.async('string');

describe('same-format cleaning', () => {
  it('replaces values split over runs, keeps the formatting runs', () => {
    const r = cleanXml('<w:p><w:r><w:t>Dear An</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>na Mül</w:t></w:r><w:r><w:t>ler, hi</w:t></w:r></w:p>', values);
    expect(r.xml).toBe(`<w:p><w:r><w:t>Dear ${ENTITIES[0].placeholder}</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t></w:t></w:r><w:r><w:t>, hi</w:t></w:r></w:p>`);
    expect(r.replaced).toBe(1);
  });

  it('cleans every part, strips authors and the thumbnail, keeps structure numbers', async () => {
    const r = await cleanOfficeFile(await wordFile(), values);
    const doc = (await text(r.bytes, 'word/document.xml'))!;
    expect(doc).not.toMatch(/Anna|Müller|Bahnhofstrasse|Zürich/);
    expect(doc).toContain('w:w="8001"'); // a table width, not a postal code
    expect(doc).toContain('w:author="Author"');
    expect(await text(r.bytes, 'word/header1.xml')).toContain(ENTITIES[0].placeholder);
    expect(await text(r.bytes, 'word/_rels/document.xml.rels')).toContain(`mailto:${ENTITIES[1].placeholder}`);
    expect(await text(r.bytes, 'word/comments.xml')).not.toContain('Peter');
    expect(await text(r.bytes, 'docProps/core.xml')).not.toMatch(/Peter|Anna/);
    expect(await text(r.bytes, 'docProps/app.xml')).not.toContain('Kurz');
    const z = await JSZip.loadAsync(r.bytes);
    expect(z.file('docProps/thumbnail.jpeg')).toBeNull();
    expect(z.file('docProps/custom.xml')).toBeNull();
    expect(await text(r.bytes, '_rels/.rels')).not.toMatch(/thumbnail|custom/);
    expect(await text(r.bytes, '[Content_Types].xml')).not.toContain('custom.xml');
    expect(r.warnings.join(' ')).toMatch(/1 picture is sent as it is/);
  });

  it('round trip: the AI edits the cleaned copy, restore puts the real values back (3.2)', async () => {
    const cleaned = await cleanOfficeFile(await wordFile(), values);
    const back = await restoreOfficeFile('letter.docx', cleaned.bytes, (id) => vault.lookup(id));
    const doc = (await text(back.bytes, 'word/document.xml'))!;
    expect(doc).toContain('Anna Müller');
    expect(doc).toContain('Bahnhofstrasse 12');
  });

  it('finds text the extractor never reads: alt text, links, properties, charts, embedded workbooks', async () => {
    const z = await JSZip.loadAsync(await wordFile());
    const inner = new JSZip();
    inner.file('xl/sharedStrings.xml', '<sst><si><t>Beat Huber</t></si></sst>');
    z.file('word/embeddings/Microsoft_Excel_Worksheet.xlsx', await inner.generateAsync({ type: 'uint8array' }));
    z.file('word/charts/chart1.xml', '<c:chart><c:pt idx="0"><c:v>Carla Rossi</c:v></c:pt></c:chart>');
    const t = await otherText(await z.generateAsync({ type: 'uint8array' }));
    for (const s of ['Photo of Anna Müller', 'mailto:anna@firm.ch', 'Letter to Anna Müller', 'Carla Rossi', 'Beat Huber']) expect(t).toContain(s);
  });

  it('cleans embedded workbooks and chart caches', async () => {
    const z = await JSZip.loadAsync(await wordFile());
    const inner = new JSZip();
    inner.file('xl/sharedStrings.xml', '<sst><si><t>Anna Müller</t></si></sst>');
    z.file('word/embeddings/Microsoft_Excel_Worksheet.xlsx', await inner.generateAsync({ type: 'uint8array' }));
    z.file('word/charts/chart1.xml', '<c:chart><c:tx><c:v>Anna Müller</c:v></c:tx><c:numCache><c:pt idx="0"><c:v>8001.5</c:v></c:pt></c:numCache></c:chart>');
    const r = await cleanOfficeFile(await z.generateAsync({ type: 'uint8array' }), values);
    const chart = (await text(r.bytes, 'word/charts/chart1.xml'))!;
    expect(chart).toContain(ENTITIES[0].placeholder);
    expect(chart).toContain('<c:numCache><c:pt idx="0"><c:v>8001.5</c:v></c:pt></c:numCache>');
    const emb = await JSZip.loadAsync((await (await JSZip.loadAsync(r.bytes)).file('word/embeddings/Microsoft_Excel_Worksheet.xlsx')!.async('uint8array')));
    expect(await emb.file('xl/sharedStrings.xml')!.async('string')).not.toContain('Anna');
  });

  it('refuses a copy that still contains a value', async () => {
    const z = new JSZip();
    z.file('word/document.xml', '<w:document><w:p><w:r><w:t>Anna Müller</w:t></w:r></w:p></w:document>');
    await expect(verifyClean(z, values)).rejects.toBeInstanceOf(StillContainsData);
    // Split over runs of one paragraph ("An" | "na Müller").
    const y = new JSZip();
    y.file('x.xml', '<w:p><w:r><w:t>An</w:t></w:r><w:r><w:t>na Müller</w:t></w:r></w:p>');
    await expect(verifyClean(y, values)).rejects.toBeInstanceOf(StillContainsData);
  });

  it('Excel: number and date cells equal to a value become text cells; other numbers stay numbers', () => {
    const v = cleanValues([{ text: '079 123 45 67', placeholder: '[PHONE-1]' }, { text: '1984-03-12', placeholder: '[DATE-1]' }, { text: '8001', placeholder: '[POSTAL_CODE-1]' }]);
    const sheet =
      '<sheetData><row><c r="A1"><v>791234567</v></c><c r="B1" s="1"><v>30753</v></c><c r="C1"><v>8001.5</v></c><c r="D1" t="s"><v>3</v></c><c r="E1"><f>"8001 Zürich"&amp;A1</f><v>0</v></c></row></sheetData>';
    const ix = { ...indexes(v), dateStyles: [false, true] };
    const out = cleanXml(sheet, ix, 'xl/worksheets/sheet1.xml').xml;
    expect(out).toContain('<c r="A1" t="inlineStr"><is><t>[PHONE-1]</t></is></c>');
    expect(out).toContain('<c r="B1" s="1" t="inlineStr"><is><t>[DATE-1]</t></is></c>');
    expect(out).toContain('<c r="C1"><v>8001.5</v></c>');
    expect(out).toContain('<c r="D1" t="s"><v>3</v></c>');
    expect(out).toContain('<f>"[POSTAL_CODE-1] Zürich"&amp;A1</f>');
  });

  it('finds values in linear time, whatever their number', () => {
    const many = cleanValues(Array.from({ length: 5000 }, (_, i) => ({ text: `Person${i} Name`, placeholder: `[PERSON-${i}]` })));
    const ix = new ValueIndex(many);
    const big = 'Some text with Person4999 Name and more. '.repeat(50_000);
    const t = performance.now();
    expect(ix.find(big).length).toBe(50_000);
    expect(performance.now() - t).toBeLessThan(3000);
    expect(new ValueIndex(cleanValues([{ text: 'Anna', placeholder: 'P' }])).find('Annabelle, anna, ANNA.').map((h) => h.start)).toEqual([11, 17]);
    expect(new ValueIndex(cleanValues([{ text: '+41 79 123 45 67', placeholder: 'P' }])).find('call +41 79 123 45 67.').length).toBe(1);
  });

  it('neutral authors in Excel and PowerPoint', () => {
    expect(stripAuthors('xl/comments1.xml', '<authors><author>Peter Kurz</author></authors>')).toBe('<authors><author>Author</author></authors>');
    expect(stripAuthors('ppt/commentAuthors.xml', '<p:cmAuthor id="1" name="Peter Kurz" initials="PK"/>')).toBe('<p:cmAuthor id="1" name="Author" initials="A"/>');
  });
});
