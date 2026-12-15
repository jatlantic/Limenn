import { PREAMBLE } from '../pii/pipeline';
import type { JobState } from './jobs';
import type { OutgoingFile } from './messages';
import { MIME } from '../office/mime';

/**
 * What actually goes into the chat's composer: preamble + cleaned prompt, cleaned files as .txt attachments.
 * With `inline`, the cleaned documents are written into the message instead (when the site refuses uploads,
 * e.g. ChatGPT without an account).
 */
export function composeMessage(job: JobState, opts: { inline?: boolean } = {}): { text: string; files: OutgoingFile[] } {
  const prompt = job.items.find((i) => i.kind === 'prompt');
  // A file name often is the person's name ("Lohnausweis_Muster Hans.pdf") and never goes through the detectors, so
  // protected documents leave under a neutral name; the real names stay in the workspace on this computer.
  const files: OutgoingFile[] = job.items
    .filter((i) => i.kind === 'file' && i.clean)
    .map((i, n) =>
      // A cleaned copy of the same Word/Excel/PowerPoint file when there is one; else the cleaned text.
      !job.unprotected && i.cleanFile && MIME[i.cleanFile.ext]
        ? { name: `document-${n + 1}.redacted.${i.cleanFile.ext}`, content: i.clean, mime: MIME[i.cleanFile.ext], b64: i.cleanFile.b64 }
        : { name: job.unprotected ? i.name.replace(/\.[^.]+$/, '') + '.txt' : `document-${n + 1}.redacted.txt`, content: i.clean, mime: 'text/plain' },
    );
  // Without protection there are no placeholders to explain.
  const preamble = job.unprotected ? '' : `${PREAMBLE}\n\n`;
  if (opts.inline && files.length) {
    const docs = files.map((f) => `<document name="${f.name.replace(/\.redacted\.\w+$/, '')}">\n${f.content}\n</document>`).join('\n\n');
    const body = (job.context ?? '') + (prompt?.clean || 'Please review the document(s) below.');
    return { text: `${preamble}${body}\n\n${docs}`, files: [] };
  }
  const body = (job.context ?? '') + (prompt?.clean || 'Please review the attached document(s).');
  return { text: `${preamble}${body}`, files };
}

export const protectedCount = (job: JobState) => job.items.reduce((a, i) => a + i.entities.length, 0);
