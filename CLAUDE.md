# limenn: rules for working in this repo

## UI consistency

- **The limenn bar (`src/content/overlay.*`) and the workspace composer (`workspace.html`, `src/workspace/*`) must look and behave the same.** Same icons, labels, button styles and order for the same action: paperclip icon for attach, `Send safely →` button, the Off · Protect · Protect + review switch (Protect, in the middle, is the default).
- Shared parts live in one place. Use them, don't copy them:
  - icons: `src/shared/icons.ts`
  - attach icon, Send button and switches: `src/shared/controls.css` (inlined into the bar's shadow root, linked in `workspace.html`)
  - the 3-position protection switch (Off · Protect · Protect + review) and the Send label: `src/shared/mode.ts`
  - files the AI made (Outputs, Rehydrate): `src/content/outputs.ts`, used by the bar and, through the chat tab, by the workspace
  - AI answers with structure (lists, headings, tables): `src/shared/answer-format.ts` (text leaves only, never site HTML)
- A change to one composer is not done until the other matches. Check both with a screenshot.
- Use standard symbols for standard actions (paperclip = attach) rather than text buttons. Every control needs a `title` and an `aria-label`.
- Keep status text short: one line for what limenn did, one for what the AI is doing. No extra details links.
- Don't add a control whose purpose isn't obvious. If a feature can work without a button (e.g. a file the AI made is restored automatically when attached or dropped), drop the button.
