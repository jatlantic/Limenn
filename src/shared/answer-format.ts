// The structure of an AI answer (paragraphs, lists, headings, tables, code), captured from the chat site's own rendered
// answer and rebuilt in the workspace. Only text leaves are kept and the rebuild uses createElement/textContent, so no
// HTML from the site is ever injected. Leaves hold the text as the AI wrote it (placeholders), like Turn.raw.

export type Tag = 'p' | 'ul' | 'ol' | 'li' | 'h1' | 'h2' | 'h3' | 'pre' | 'code' | 'strong' | 'em' | 'blockquote' | 'table' | 'tr' | 'th' | 'td' | 'br' | 'hr';
export type ANode = string | { t: Tag; c: ANode[] };

const TAGS = new Set<string>(['p', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'pre', 'code', 'strong', 'em', 'blockquote', 'table', 'tr', 'th', 'td', 'br', 'hr']);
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

/** Rebuild a captured tree under `parent`. `text` renders one text leaf (e.g. placeholders → highlighted real values). */
export function renderTree(nodes: ANode[], parent: Node, text: (s: string, into: Node) => void) {
  const doc = parent.ownerDocument ?? document;
  for (const n of nodes) {
    if (typeof n === 'string') {
      text(n, parent);
      continue;
    }
    // The tree comes from a chat page: build only the known tags, keep the text of anything else.
    if (!n || !TAGS.has(n.t) || !Array.isArray(n.c)) {
      if (n && Array.isArray(n.c)) renderTree(n.c, parent, text);
      continue;
    }
    const el = doc.createElement(n.t);
    renderTree(n.c, el, text);
    parent.appendChild(el);
  }
}

/** All leaf text in order (to compare trees cheaply). */
export const treeText = (nodes: ANode[]): string => nodes.map((n) => (typeof n === 'string' ? n : treeText(n.c))).join('');
