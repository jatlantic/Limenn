import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { restorePdf, restoreText, textToPdf } from '../src/office/restore-pdf';
import { Vault } from '../src/pii/vault';

describe('PDF made by the AI → simple copy with real values', () => {
  const v = new Vault();
  v.placeholderFor('PERSON', 'Anna Müller');
  v.placeholderFor('IBAN', 'CH93 0076 2011 6238 5295 7');
  const lookup = (id: string) => v.lookup(id);

  it('fills in known placeholders and reports unknown ones', () => {
    const r = restoreText('Dear [PERSON-1], pay to [IBAN-1]. [PERSON-9] stays.', lookup);
    expect(r.text).toBe('Dear Anna Müller, pay to CH93 0076 2011 6238 5295 7. [PERSON-9] stays.');
    expect(r.restored).toBe(2);
    expect(r.unknown).toEqual(['[PERSON-9]']);
  });

  it('paints the real values over the original PDF', async () => {
    const ai = await textToPdf('--- Page 1 ---\nDear [PERSON-1],\nplease pay to [IBAN-1].\n--- Page 2 ---\nKind regards', 'letter');
    const r = await restorePdf('[PERSON-1] letter.pdf', ai, lookup, pdfjs);
    expect(r.name).toBe('Anna Müller letter (limenn).pdf');
    expect(r.simple).toBeUndefined();
    expect(r.restored).toBe(2);
    const doc = await pdfjs.getDocument({ data: r.bytes, verbosity: 0 }).promise;
    expect(doc.numPages).toBe(2);
    const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ');
    expect(text).toContain('Anna Müller');
    expect(text).toContain('CH93 0076 2011 6238 5295 7');
    // Painted over, not removed: the covered placeholder stays in the text layer underneath (it is what the AI had).
  });

  it('handles a placeholder split across text pieces, bold text, the title, and a long value in a narrow cell', async () => {
    const pdf = await PDFDocument.create();
    pdf.setTitle('Memo for [PERSON-1]');
    const page = pdf.addPage([400, 200]);
    const reg = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    page.drawText('To [PERSON-', { x: 20, y: 150, size: 10, font: reg });
    page.drawText('1], thanks', { x: 20 + reg.widthOfTextAtSize('To [PERSON-', 10), y: 150, size: 10, font: reg });
    page.drawText('[IBAN-1]', { x: 20, y: 120, size: 10, font: bold });
    page.drawText('next cell', { x: 80, y: 120, size: 10, font: reg });
    const r = await restorePdf('memo.pdf', await pdf.save(), lookup, pdfjs);
    expect(r.restored).toBe(2);
    expect(r.unknown).toEqual([]);
    const out = await PDFDocument.load(r.bytes);
    expect(out.getTitle()).toBe('Memo for Anna Müller');
    const doc = await pdfjs.getDocument({ data: r.bytes, verbosity: 0 }).promise;
    const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ');
    expect(text).toContain('To Anna Müller, thanks');
    expect(text).toContain('CH93 0076 2011 6238 5295 7');
  });
});
