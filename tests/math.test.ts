// Formulas in answers: captured from the site as LaTeX, drawn by KaTeX, real values put back safely.
// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { captureTree, renderTree, splitMath, treeHtml, treePlain } from '../src/shared/answer-format';
import { drawMath, mathToHtml, restoreTex } from '../src/shared/math';
import { Vault } from '../src/pii/vault';

/** What ChatGPT and Claude put in the page for a formula (KaTeX: MathML with the source, plus the drawn version). */
const katexHtml = (tex: string, display = false) => {
  const inner = `<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">x x</span></span>`;
  return display ? `<span class="katex-display">${inner}</span>` : inner;
};

describe('formulas', () => {
  it('captures inline and display formulas from the site as their LaTeX source', () => {
    const root = document.createElement('div');
    root.innerHTML = `<p>Position ${katexHtml('P = \\sum e^{-2p} / n')} per mention.</p>${katexHtml('S = \\min(0.7P + 0.3F, 1)', true)}`;
    const tree = captureTree(root);
    expect(tree).toEqual([
      { t: 'p', c: ['Position ', { t: 'math', c: ['P = \\sum e^{-2p} / n'] }, ' per mention.'] },
      { t: 'mathd', c: ['S = \\min(0.7P + 0.3F, 1)'] },
    ]);
    expect(treePlain(tree)).toContain('\\(P = \\sum e^{-2p} / n\\)');
    expect(treePlain(tree)).toContain('\\[S = \\min(0.7P + 0.3F, 1)\\]');
  });

  it('finds formulas written as text, but leaves prices alone', () => {
    expect(splitMath('Cost $5 and $10, area \\(\\pi r^2\\) and $$E = mc^2$$.')).toEqual([
      'Cost $5 and $10, area ',
      { tex: '\\pi r^2', display: false },
      ' and ',
      { tex: 'E = mc^2', display: true },
      '.',
    ]);
    expect(splitMath('no math here')).toEqual(['no math here']);
  });

  it('draws formulas (not their source) and puts real values back as escaped text', () => {
    const vault = new Vault();
    const ph = vault.placeholderFor('PERSON', 'Anna_Meier & {Co}');
    const tex = `${ph} = \\frac{a}{b}`;
    expect(restoreTex(tex, vault)).toBe('\\text{Anna\\_Meier \\& \\{Co\\}} = \\frac{a}{b}');
    const box = document.createElement('div');
    drawMath(tex, true, box, vault);
    expect(box.querySelector('.katex-display')).not.toBeNull();
    expect(box.querySelector('.katex-error')).toBeNull();
    expect(box.textContent?.replace(/\u00a0/g, ' ')).toContain('Anna_Meier & {Co}');
  });

  it('refuses commands that could act on the page', () => {
    const html = mathToHtml('\\href{javascript:alert(1)}{x} + \\url{https://x.y}', false);
    expect(html).not.toContain('href="javascript');
    expect(html).not.toContain('<a ');
  });

  it('renders and copies a captured tree with formulas', () => {
    const tree = [{ t: 'p' as const, c: ['a ', { t: 'math' as const, c: ['x^2'] }] }];
    const box = document.createElement('div');
    renderTree(tree, box, (s, into) => into.appendChild(document.createTextNode(s)), (tex, d, into) => drawMath(tex, d, into));
    expect(box.querySelector('.katex')).not.toBeNull();
    expect(treeHtml(tree)).toBe('<p>a \\(x^2\\)</p>');
  });
});
