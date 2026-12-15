import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hasFixture } from './fixtures';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { decodePDFRawStream, PDFDocument, PDFRawStream, StandardFonts } from 'pdf-lib';
import { restorePdf, restoreText, textToPdf } from '../src/office/restore-pdf';
import { Vault } from '../src/pii/vault';

describe('PDF made by the AI → the same PDF with real values', () => {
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

  it('writes the real values into the original PDF', async () => {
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
    expect(text).not.toMatch(/\[[A-Z]+-\d/); // taken out, not covered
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

  interface Run { str: string; x: number; y: number; w: number; font: string }
  const runs = async (bytes: Uint8Array, p = 1): Promise<Run[]> => {
    const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
    return (await (await doc.getPage(p)).getTextContent()).items.flatMap((i) => ('str' in i && i.str.trim() ? [{ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width, font: i.fontName }] : []));
  };
  /** Every stream of the file, unpacked: nothing may be left anywhere, not only in the visible text. */
  const everything = async (bytes: Uint8Array) => {
    const pdf = await PDFDocument.load(bytes);
    let out = '';
    for (const [, o] of pdf.context.enumerateIndirectObjects()) {
      out += o.toString();
      if (o instanceof PDFRawStream) {
        try {
          out += new TextDecoder('latin1').decode(decodePDFRawStream(o).decode());
        } catch {}
      }
    }
    return out;
  };

  it.skipIf(!hasFixture('ai-report.pdf'))('keeps the font, the place and the right edge, and leaves no placeholder in the file', async () => {
    // Made with reportlab, like the PDFs ChatGPT makes: embedded Verdana with only the letters used (no ü), a table.
    const ai = new Uint8Array(readFileSync('fixtures/ai-report.pdf'));
    const w = new Vault();
    for (const [t, x] of [['PERSON', 'Anna Müller'], ['PERSON', 'Jean-Pierre Vuilleumier'], ['ORG', 'Alpenblick Treuhand AG'], ['EMAIL', 'anna.mueller@example.ch'], ['EMAIL', 'jp@example.ch'], ['IBAN', 'CH93 0076 2011 6238 5295 7'], ['IBAN', 'CH56 0483 5012 3456 7800 9'], ['ADDRESS', 'Musterstrasse 12, 8001 Zürich'], ['PHONE', '+41 79 123 45 67']] as const) w.placeholderFor(t, x);
    const before = await runs(ai);
    const r = await restorePdf('report.pdf', ai, (id) => w.lookup(id), pdfjs);
    expect(r.restored).toBe(19);
    expect(await everything(r.bytes)).not.toMatch(/(PERSON|EMAIL|IBAN|ORG|ADDRESS|PHONE)-\d/);
    const after = await runs(r.bytes);
    const text = after.map((i) => i.str).join('').replace(/\s+/g, '');
    for (const v of ['AnnaMüller', 'Jean-PierreVuilleumier,wholivesatMusterstrasse12,8001Zürich', 'CH9300762011623852957']) expect(text).toContain(v);
    // The right-aligned date line and name still end at the same edge.
    const edge = Math.max(...before.filter((i) => i.str.includes('December')).map((i) => i.x + i.w));
    const dateY = before.find((i) => i.str.includes('December'))!.y;
    const name = after.filter((i) => i.y < dateY - 5 && i.y > dateY - 20);
    expect(Math.max(...name.map((i) => i.x + i.w))).toBeCloseTo(edge, 0);
    // Text that held no placeholder didn't move.
    const total = (l: Run[]) => l.find((i) => i.str.includes('1,250.00'))!;
    expect(total(after).x).toBeCloseTo(total(before).x, 1);
  });

  it('wraps a paragraph again, also when a placeholder was broken over two lines', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const lines = ['This letter confirms what was agreed last week with our customer [PERSON-', '1] about the new contract, which starts in January and runs for one year.', 'It ends on its own.'];
    lines.forEach((l, i) => page.drawText(l, { x: 60, y: 700 - 15 * i, size: 11, font }));
    page.drawText('Not part of it', { x: 60, y: 600, size: 11, font });
    const r = await restorePdf('a.pdf', await pdf.save(), lookup, pdfjs);
    expect(r.restored).toBe(1);
    const after = await runs(r.bytes);
    expect(after.map((i) => i.str).join(' ').replace(/\s+/g, ' ')).toContain('our customer Anna Müller about the new contract');
    expect(Math.max(...after.map((i) => i.x + i.w))).toBeLessThan(595 - 18);
    expect(after.find((i) => i.str.startsWith('Not'))!.y).toBeCloseTo(600);
  });

  it('tells paragraphs apart by their spacing and wraps each one', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    // Wrapped at 430 points, as any program would.
    const para = [''];
    for (const word of 'Paragraph for [PERSON-1] and [PERSON-1], to be paid to [IBAN-1] or [IBAN-1] in January. The text goes on with ordinary words that fill the whole line up to its end and then it stops.'.split(' ')) {
      const longer = `${para.at(-1)} ${word}`.trim();
      if (font.widthOfTextAtSize(longer, 10) <= 430) para[para.length - 1] = longer;
      else para.push(word);
    }
    for (const top of [700, 646]) para.forEach((t, i) => page.drawText(t, { x: 60, y: top - 12 * i, size: 10, font }));
    const r = await restorePdf('a.pdf', await pdf.save(), lookup, pdfjs);
    const size = (await pdfjs.getDocument({ data: r.bytes.slice(), verbosity: 0 }).promise.then(async (d) => (await (await d.getPage(1)).getTextContent()).items)).flatMap((i) => ('str' in i && i.str.trim() ? [i.transform[0]] : []));
    expect(Math.min(...size)).toBeGreaterThan(9.4); // wrapped, not squeezed into the old line
  });

  it('keeps list entries and table rows apart', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595, 842]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const put = (t: string, x: number, y: number) => page.drawText(t, { x, y, size: 11, font });
    ['First point about [PERSON-1] and nothing else', 'Second point'].forEach((t, i) => {
      put('•', 80, 700 - 15 * i);
      put(t, 96, 700 - 15 * i);
    });
    [['Name', 'Account'], ['[PERSON-1]', '[IBAN-1]'], ['Total', 'none']].forEach((row, i) => row.forEach((t, k) => put(t, 60 + 200 * k, 500 - 15 * i)));
    const r = await restorePdf('a.pdf', await pdf.save(), lookup, pdfjs);
    const after = await runs(r.bytes);
    const line = (y: number) => after.filter((i) => Math.abs(i.y - y) < 1).sort((a, b) => a.x - b.x).map((i) => i.str.trim()).join(' ');
    expect(line(700)).toBe('• First point about Anna Müller and nothing else');
    expect(line(685)).toBe('• Second point');
    expect(line(500)).toBe('Name Account');
    expect(line(485)).toBe('Anna Müller CH93 0076 2011 6238 5295 7');
    expect(line(470)).toBe('Total none');
  });

  it('leaves unknown placeholders and pages without any exactly as they were', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([400, 200]).drawText('Dear [PERSON-9]', { x: 20, y: 150, size: 10, font });
    const r = await restorePdf('a.pdf', await pdf.save(), lookup, pdfjs);
    expect([r.restored, r.unknown]).toEqual([0, ['[PERSON-9]']]);
    expect((await runs(r.bytes))[0].str).toBe('Dear [PERSON-9]');
  });
});
