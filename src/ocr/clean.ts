/** Undo typical OCR artefacts: hyphenated line breaks, stray spaces before punctuation, runs of blank lines. */
export function cleanOcr(text: string): string {
  return text
    .replace(/(\p{Ll})-\n(\p{Ll})/gu, '$1$2')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
