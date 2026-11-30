# limenn: rules for working in this repo

## UI consistency

- **The limenn bar (`src/content/overlay.*`) and the workspace composer (`workspace.html`, `src/workspace/*`) must look and behave the same.** Same icons, labels, button styles and order for the same action: paperclip icon for attach, `Send →` button, `Protect` switch.
- Shared parts live in one place. Use them, don't copy them:
  - icons: `src/shared/icons.ts`
  - attach icon, Send button and switches: `src/shared/controls.css` (inlined into the bar's shadow root, linked in `workspace.html`)
- A change to one composer is not done until the other matches. Check both with a screenshot.
- Use standard symbols for standard actions (paperclip = attach) rather than text buttons. Every control needs a `title` and an `aria-label`.
- Don't add a control whose purpose isn't obvious. If a feature can work without a button (e.g. a file the AI made is restored automatically when attached or dropped), drop the button.
