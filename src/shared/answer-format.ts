// The structure of an AI answer (paragraphs, lists, headings, tables, code), captured from the chat site's own rendered
// answer and rebuilt in the workspace. Only text leaves are kept and the rebuild uses createElement/textContent, so no
// HTML from the site is ever injected. Leaves hold the text as the AI wrote it (placeholders), like Turn.raw.
// Formulas are kept as their LaTeX source (`math` inline, `mathd` on their own line) and drawn by the workspace.

export type Tag = 'p' | 'ul' | 'ol' | 'li' | 'h1' | 'h2' | 'h3' | 'pre' | 'code' | 'strong' | 'em' | 'blockquote' | 'table' | 'tr' | 'th' | 'td' | 'br' | 'hr' | 'math' | 'mathd';
export type ANode = string | { t: Tag; c: ANode[] };

const TAGS = new Set<string>(['p', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'pre', 'code', 'strong', 'em', 'blockquote', 'table', 'tr', 'th', 'td', 'br', 'hr']);
const isMathTag = (t: string): t is 'math' | 'mathd' => t === 'math' || t === 'mathd';

/**
 * A formula as the site drew it (KaTeX in ChatGPT and Claude, MathJax, MathML): its LaTeX source, or null when the
 * element is not a formula or carries no source.
 */
export function formulaOf(e: Element): { tex: string; display: boolean } | null {
  const name = e.tagName.toLowerCase();
  const cls = e.classList;
  if (!cls.contains('katex') && !cls.contains('katex-display') && name !== 'mjx-container' && name !== 'math') return null;
  const tex = e.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim();
  if (!tex) return null;
  const display = cls.contains('katex-display') || !!e.closest('.katex-display') || e.getAttribute('display') === 'true' || e.getAttribute('display') === 'block' || e.querySelector('math')?.getAttribute('display') === 'block';
  return { tex, display };
}

/** Formulas written as text: $$…$$ and \[…\] on their own, \(…\) inline. A single $ is left alone (prices). */
const TEXT_MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g;
export type Piece = string | { tex: string; display: boolean };
export function splitMath(s: string): Piece[] {
  const out: Piece[] = [];
  let pos = 0;
  for (const m of s.matchAll(TEXT_MATH)) {
    if (m.index! > pos) out.push(s.slice(pos, m.index));
    out.push({ tex: (m[1] ?? m[2] ?? m[3]).trim(), display: m[3] === undefined });
    pos = m.index! + m[0].length;
  }
  if (pos < s.length) out.push(s.slice(pos));
  return out;
}
const KEEP: Record<string, Tag> = {
  p: 'p', ul: 'ul', ol: 'ol', li: 'li', h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h3', h5: 'h3', h6: 'h3', pre: 'pre', code: 'code',
  strong: 'strong', b: 'strong', em: 'em', i: 'em', blockquote: 'blockquote', table: 'table', tr: 'tr', th: 'th', td: 'td', br: 'br', hr: 'hr',
};
/** Site chrome inside an answer (copy buttons, icons, hidden helpers): not part of the text. */
const SKIP = new Set(['button', 'svg', 'style', 'script', 'noscript', 'template', 'select', 'input', 'textarea', 'img', 'canvas']);
/** Containers where whitespace between children is only formatting. */
const STRUCTURAL = new Set<Tag>(['ul', 'ol', 'table', 'tr', 'blockquote']);

/** Walk a rendered answer into a small tree. `leaf` turns page text into stored text (e.g. back into placeholders). */
export function captureTree(root: Element, leaf: (s: string) => string = (s) => s): ANode[] {
  const walk = (el: Element, parentTag?: Tag): ANode[] => {
    const out: ANode[] = [];
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        const v = n.nodeValue ?? '';
        if (parentTag && STRUCTURAL.has(parentTag) && !v.trim()) continue;
        if (v) out.push(leaf(v));
        continue;
      }
      if (n.nodeType !== 1) continue;
      const e = n as Element;
      const name = e.tagName.toLowerCase();
      if (SKIP.has(name) || e.getAttribute('aria-hidden') === 'true') continue;
      const f = formulaOf(e);
      if (f) {
        out.push({ t: f.display ? 'mathd' : 'math', c: [leaf(f.tex)] });
        continue;
      }
      const tag = KEEP[name];
      if (tag === 'pre') out.push({ t: 'pre', c: [leaf((e as HTMLElement).innerText ?? e.textContent ?? '')] });
      else if (tag === 'br' || tag === 'hr') out.push({ t: tag, c: [] });
      else if (tag) out.push({ t: tag, c: walk(e, tag) });
      else out.push(...walk(e, parentTag)); // thead/tbody/div/span…: keep only what is inside
    }
    return out;
  };
  return walk(root);
}

/** Draws one formula (LaTeX source as the AI wrote it) into `into`. */
export type MathRenderer = (tex: string, display: boolean, into: Node) => void;

/**
 * Rebuild a captured tree under `parent`. `text` renders one text leaf (e.g. placeholders → highlighted real values),
 * `math` one formula; without it a formula shows as its source.
 */
export function renderTree(nodes: ANode[], parent: Node, text: (s: string, into: Node) => void, math?: MathRenderer) {
  const doc = parent.ownerDocument ?? document;
  for (const n of nodes) {
    if (typeof n === 'string') {
      text(n, parent);
      continue;
    }
    if (n && isMathTag(n.t) && Array.isArray(n.c)) {
      const tex = treeText(n.c);
      if (math) math(tex, n.t === 'mathd', parent);
      else parent.appendChild(Object.assign(doc.createElement('code'), { textContent: tex }));
      continue;
    }
    // The tree comes from a chat page: build only the known tags, keep the text of anything else.
    if (!n || !TAGS.has(n.t) || !Array.isArray(n.c)) {
      if (n && Array.isArray(n.c)) renderTree(n.c, parent, text);
      continue;
    }
    const el = doc.createElement(n.t);
    renderTree(n.c, el, text, math);
    parent.appendChild(el);
  }
}

/**
 * Plain text of a tree, formulas as LaTeX between \\( \\) or \\[ \\] (the text of a rendered formula is unreadable:
 * the site draws each symbol twice, for the eye and for screen readers).
 */
export function treePlain(nodes: ANode[]): string {
  const BLOCK = new Set<Tag>(['p', 'li', 'h1', 'h2', 'h3', 'pre', 'blockquote', 'tr', 'table', 'ul', 'ol']);
  let out = '';
  for (const n of nodes) {
    if (typeof n === 'string') out += n;
    else if (!n || !Array.isArray(n.c)) continue;
    else if (n.t === 'mathd') out += `\n\\[${treeText(n.c)}\\]\n`;
    else if (n.t === 'math') out += `\\(${treeText(n.c)}\\)`;
    else if (n.t === 'br') out += '\n';
    else if (n.t === 'td' || n.t === 'th') out += `${treePlain(n.c)}\t`;
    else out += BLOCK.has(n.t) ? `${treePlain(n.c).replace(/\n+$/, '')}\n${n.t === 'p' || n.t === 'pre' ? '\n' : ''}` : treePlain(n.c);
  }
  return out;
}

/** All leaf text in order (to compare trees cheaply). */
export const treeText = (nodes: ANode[]): string => nodes.map((n) => (typeof n === 'string' ? n : treeText(n.c))).join('');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Inline styles: Word, Outlook and PowerPoint ignore style sheets on paste, but keep these. */
const STYLE: Partial<Record<Tag, string>> = {
  table: ' border="1" cellpadding="4" style="border-collapse:collapse"',
  th: ' style="text-align:left"',
  pre: ' style="font-family:Menlo,Consolas,monospace"',
  code: ' style="font-family:Menlo,Consolas,monospace"',
};

/**
 * A captured tree as an HTML fragment for the clipboard, so a paste into Word, Outlook or PowerPoint keeps headings,
 * lists, tables and bold (requirement 3.3). Only known tags are written and every leaf is escaped.
 * `leaf` turns stored text into the text to paste (e.g. placeholders → real values).
 */
export function treeHtml(nodes: ANode[], leaf: (s: string) => string = (s) => s, mathHtml?: (tex: string, display: boolean) => string): string {
  let out = '';
  for (const n of nodes) {
    if (typeof n === 'string') out += esc(leaf(n));
    else if (!n || !Array.isArray(n.c)) continue;
    else if (isMathTag(n.t)) {
      // `mathHtml` gets the source as stored (placeholders) and puts real values back itself, TeX-escaped.
      const tex = treeText(n.c);
      out += mathHtml ? mathHtml(tex, n.t === 'mathd') : esc(n.t === 'mathd' ? `\\[${leaf(tex)}\\]` : `\\(${leaf(tex)}\\)`);
    }
    else if (!TAGS.has(n.t)) out += treeHtml(n.c, leaf, mathHtml);
    else if (n.t === 'br' || n.t === 'hr') out += `<${n.t}>`;
    else out += `<${n.t}${STYLE[n.t] ?? ''}>${treeHtml(n.c, leaf, mathHtml)}</${n.t}>`;
  }
  return out;
}

/** Plain text as HTML paragraphs (answers without a captured structure). */
export const textHtml = (text: string) =>
  text
    .split(/\n{2,}/)
    .filter((p) => p.trim())
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
