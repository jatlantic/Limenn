import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { restoreFileName, restoreOfficeFile, restoreXml } from '../src/office/restore';
import { Vault } from '../src/pii/vault';

const vault = new Vault();
vault.placeholderFor('PERSON', 'Anna Müller');
vault.placeholderFor('ORG', 'Smith & Jones <Pty>');
vault.placeholderFor('ID_NUMBER', 'Unit 12');
const lookup = (id: string) => vault.lookup(id);

describe('restoreXml', () => {
  it('restores a placeholder inside one Word run and escapes XML', () => {
    const r = restoreXml('<w:p><w:r><w:t>Dear [PERSON-1-FIRST], from [ORG-1]</w:t></w:r></w:p>', lookup);
    expect(r.xml).toBe('<w:p><w:r><w:t>Dear Anna, from Smith &amp; Jones &lt;Pty&gt;</w:t></w:r></w:p>');
    expect(r.restored).toBe(2);
  });
  it('rejoins a placeholder split over runs with different formatting', () => {
    const xml = '<w:p><w:r><w:t>To [PER</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>SON-</w:t></w:r><w:r><w:t>1] now</w:t></w:r></w:p>';
    const r = restoreXml(xml, lookup);
    expect(r.xml).toBe('<w:p><w:r><w:t>To Anna Müller</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t></w:t></w:r><w:r><w:t xml:space="preserve"> now</w:t></w:r></w:p>');
  });
  it('restores Excel shared strings and sheet names (attributes)', () => {
    expect(restoreXml('<sst><si><t>[PERSON-1]</t></si><si><r><t>[ID-</t></r><r><t>NUMBER-1]</t></r></si></sst>', lookup).xml).toBe(
      '<sst><si><t>Anna Müller</t></si><si><r><t>Unit 12</t></r><r><t></t></r></si></sst>',
    );
    expect(restoreXml('<sheet name="[ORG-1]" sheetId="1"/>', lookup).xml).toBe('<sheet name="Smith &amp; Jones &lt;Pty&gt;" sheetId="1"/>');
  });
  it('restores PowerPoint/chart text and reports unknown placeholders', () => {
    const r = restoreXml('<a:p><a:r><a:t>[PERSON-1] and [PERSON-9]</a:t></a:r></a:p>', lookup);
    expect(r.xml).toBe('<a:p><a:r><a:t>Anna Müller and [PERSON-9]</a:t></a:r></a:p>');
    expect(r.unknown).toEqual(['[PERSON-9]']);
  });
  it('leaves documents without placeholders unchanged', () => {
    const xml = '<w:p><w:r><w:t>Rule 2.3 [Insert date]</w:t></w:r></w:p>';
    expect(restoreXml(xml, lookup).xml).toBe(xml);
  });
});

describe('restoreOfficeFile', () => {
  it('restores every part of a .docx and its file name', async () => {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types/>');
    zip.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>Notice to [PERSON-1]</w:t></w:r></w:p></w:body></w:document>');
    zip.file('word/footer1.xml', '<w:ftr><w:p><w:r><w:t>[ORG-1] | draft</w:t></w:r></w:p></w:ftr>');
    zip.file('docProps/core.xml', '<cp:coreProperties><dc:title>Notice [ID-NUMBER-1]</dc:title></cp:coreProperties>');
    const r = await restoreOfficeFile('Notice_[ID-NUMBER-1].docx', await zip.generateAsync({ type: 'uint8array' }), lookup);
    expect(r.name).toBe('Notice_Unit 12 (limenn).docx');
    expect(r.restored).toBe(3);
    const out = await JSZip.loadAsync(r.bytes);
    expect(await out.file('word/document.xml')!.async('string')).toContain('Notice to Anna Müller');
    expect(await out.file('word/footer1.xml')!.async('string')).toContain('Smith &amp; Jones &lt;Pty&gt; | draft');
    expect(await out.file('docProps/core.xml')!.async('string')).toContain('Notice Unit 12');
  });
  it('refuses files that are not Office documents', async () => {
    await expect(restoreOfficeFile('a.pdf', new Uint8Array(), lookup)).rejects.toThrow(/only Word/);
  });
  it('keeps file names valid', () => {
    vault.placeholderFor('PERSON', 'A/B Test');
    expect(restoreFileName('[PERSON-2].xlsx', lookup)).toBe('A-B Test.xlsx');
  });
});

describe('Excel repairs', () => {
  it('drops a selection pane the sheet view does not have, keeps a real one', async () => {
    const { repairXlsxPart } = await import('../src/office/restore');
    const broken = '<sheetViews><sheetView showGridLines="0" workbookViewId="0"><selection pane="bottomLeft" activeCell="A1" sqref="A1"/></sheetView></sheetViews>';
    expect(repairXlsxPart('xl/worksheets/sheet1.xml', broken)).toBe('<sheetViews><sheetView showGridLines="0" workbookViewId="0"><selection activeCell="A1" sqref="A1"/></sheetView></sheetViews>');
    const ok = '<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>';
    expect(repairXlsxPart('xl/worksheets/sheet1.xml', ok)).toBe(ok);
    expect(repairXlsxPart('xl/workbook.xml', '<sheet name="KALINKA GARDENS Home Owners Association: Summary" sheetId="1"/>')).toBe('<sheet name="KALINKA GARDENS Home Owners Ass" sheetId="1"/>');
  });
});
