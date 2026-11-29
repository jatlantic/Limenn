// Placeholders split over several text nodes ("[DATE-" | "1]"), as a streaming chat page writes them.
import { PLACEHOLDER_RE } from '../pii/vault';

/**
 * Given the texts of consecutive nodes, move every placeholder that crosses a node border whole into the node where
 * it starts. Returns the new texts, or null when nothing crosses. O(total length + placeholders · log nodes).
 */
export function joinSplitValues(values: readonly string[]): string[] | null {
  if (values.length < 2) return null;
  const full = values.join('');
  if (!full.includes('[')) return null;
  const starts: number[] = [];
  let pos = 0;
  for (const v of values) {
    starts.push(pos);
    pos += v.length;
  }
  const nodeAt = (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const crossing = [...full.matchAll(new RegExp(PLACEHOLDER_RE.source, 'g'))].filter((m) => nodeAt(m.index!) !== nodeAt(m.index! + m[0].length - 1));
  if (!crossing.length) return null;
  const out = [...values];
  for (const m of crossing.reverse()) {
    const a = nodeAt(m.index!);
    const b = nodeAt(m.index! + m[0].length - 1);
    out[a] = out[a].slice(0, m.index! - starts[a]) + m[0];
    for (let i = a + 1; i < b; i++) out[i] = '';
    out[b] = out[b].slice(m.index! + m[0].length - starts[b]);
  }
  return out;
}
