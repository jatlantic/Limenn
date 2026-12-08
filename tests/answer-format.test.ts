// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { captureTree, renderTree, treeText } from '../src/shared/answer-format';

describe('answer structure', () => {
  it('builds only known tags from a tree a chat page sent', () => {
    const box = document.createElement('div');
    const bad = [{ t: 'script', c: ['alert(1)'] }, { t: 'img', c: [] }, { t: 'p', c: 'x' }, null, { t: 'ul', c: [{ t: 'li', c: ['ok'] }] }] as never;
    renderTree(bad, box, (s, into) => into.appendChild(document.createTextNode(s)));
    expect(box.innerHTML).toBe('alert(1)<ul><li>ok</li></ul>');
  });

  it('keeps lists, headings, tables and code, drops site buttons, rebuilds without injecting HTML', () => {
    const src = document.createElement('div');
    src.innerHTML = '<h2>Plan</h2><p>Write to <strong>Lukas</strong>:</p><ul><li>one</li><li>two &lt;img src=x onerror=alert(1)&gt;</li></ul><table><tbody><tr><th>Name</th></tr><tr><td>[PERSON-1]</td></tr></tbody></table><pre><code>x = 1</code></pre><button>Copy</button>';
    const tree = captureTree(src, (s) => s.replace('Lukas', '[PERSON-1]'));
    expect(treeText(tree)).toBe('PlanWrite to [PERSON-1]:onetwo <img src=x onerror=alert(1)>Name[PERSON-1]x = 1');
    const out = document.createElement('div');
    renderTree(tree, out, (s, into) => into.appendChild(document.createTextNode(s)));
    expect(out.querySelectorAll('li').length).toBe(2);
    expect(out.querySelector('h2')?.textContent).toBe('Plan');
    expect(out.querySelector('td')?.textContent).toBe('[PERSON-1]');
    expect(out.querySelector('img')).toBeNull();
    expect(out.querySelector('button')).toBeNull();
  });
});

describe('formatted copy (3.3)', () => {
  it('writes known tags with inline table styles and escapes every leaf', async () => {
    const { treeHtml, textHtml } = await import('../src/shared/answer-format');
    const tree = [
      { t: 'h2' as const, c: ['Summary'] },
      { t: 'ul' as const, c: [{ t: 'li' as const, c: [{ t: 'strong' as const, c: ['[PERSON-1]'] }, ' owes <R200>'] }] },
      { t: 'table' as const, c: [{ t: 'tr' as const, c: [{ t: 'th' as const, c: ['Unit'] }, { t: 'td' as const, c: ['A & B'] }] }] },
      { t: 'script' as never, c: ['alert(1)'] },
    ];
    const html = treeHtml(tree, (s) => s.replace('[PERSON-1]', 'Anna <Botha>'));
    expect(html).toBe(
      '<h2>Summary</h2><ul><li><strong>Anna &lt;Botha&gt;</strong> owes &lt;R200&gt;</li></ul>' +
        '<table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th style="text-align:left">Unit</th><td>A &amp; B</td></tr></table>alert(1)',
    );
    expect(textHtml('a\nb\n\n<c>')).toBe('<p>a<br>b</p><p>&lt;c&gt;</p>');
  });
});
