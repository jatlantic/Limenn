// Formulas in AI answers, drawn with KaTeX bundled in the app (fonts included, nothing fetched). The source comes
// from the chat site as LaTeX with placeholders; real values go back in as \text{…}, escaped, so a name can never
// change the formula. trust:false keeps out \href, \url and other commands that could act on the page.
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { PLACEHOLDER_RE, placeholderId, type Vault } from '../pii/vault';

const OPTIONS = { throwOnError: false, trust: false, strict: 'ignore', maxSize: 50, maxExpand: 500 } as const;

/** LaTeX-escapes plain text for \text{…}. */
const texEscape = (s: string) =>
  s.replace(/[\\{}$&#^_%~]/g, (c) => ({ '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' })[c] ?? `\\${c}`);

/** Placeholders in a formula → their real values (as text), when the vault knows them. */
export function restoreTex(tex: string, vault?: Pick<Vault, 'lookup'>): string {
  if (!vault) return tex;
  return tex.replace(new RegExp(PLACEHOLDER_RE.source, 'g'), (m, id) => {
    const real = vault.lookup(placeholderId(id))?.value;
    return real ? `\\text{${texEscape(real)}}` : m;
  });
}

/** One formula as HTML (KaTeX escapes everything it writes). */
export const mathToHtml = (tex: string, display: boolean, vault?: Pick<Vault, 'lookup'>) =>
  katex.renderToString(restoreTex(tex, vault), { ...OPTIONS, displayMode: display, output: 'htmlAndMathml' });

/** For the clipboard: MathML, which Word and Outlook turn into editable equations. */
export const mathToMathml = (tex: string, display: boolean) => katex.renderToString(tex, { ...OPTIONS, displayMode: display, output: 'mathml' });

/** Draws a formula into a node (the workspace's structured answers). The source is in the tooltip. */
export function drawMath(tex: string, display: boolean, into: Node, vault?: Pick<Vault, 'lookup'>) {
  const doc = into.ownerDocument ?? document;
  const box = doc.createElement(display ? 'div' : 'span');
  box.className = display ? 'math display' : 'math';
  box.title = tex;
  // KaTeX's own escaped markup (no trusted commands); renderToString also works where render() refuses (quirks mode).
  box.innerHTML = mathToHtml(tex, display, vault);
  into.appendChild(box);
}
