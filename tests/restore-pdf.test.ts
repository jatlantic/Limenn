import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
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

  it('round-trips through a real PDF', async () => {
    const ai = await textToPdf('--- Page 1 ---\nDear [PERSON-1],\nplease pay to [IBAN-1].\n--- Page 2 ---\nKind regards', 'letter');
    const r = await restorePdf('[PERSON-1] letter.pdf', ai, lookup, pdfjs);
    expect(r.name).toBe('Anna Müller letter (limenn copy).pdf');
    expect(r.restored).toBe(2);
    const doc = await pdfjs.getDocument({ data: r.bytes, verbosity: 0 }).promise;
    expect(doc.numPages).toBe(2);
    const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ');
    expect(text).toContain('Anna Müller');
    expect(text).toContain('CH93 0076 2011 6238 5295 7');
    expect(text).not.toContain('[PERSON-1]');
  });
});
