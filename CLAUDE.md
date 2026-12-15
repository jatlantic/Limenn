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

## Detection

- Test documents (`fixtures/`), the testing agent (`test-agent/`) and the personas (`testing/`) are local only, never in git. A test that needs a fixture skips without it (`tests/fixtures.ts`).
- A detection miss is fixed by cause and class, not by one more specific rule; add the example to `training/misses.jsonl`.

## Design system

- **On/off settings are switches** (Astryx `Switch`), saved at once; checkboxes only select items.
- **Icons only on items, never on headings.** Sections that sit side by side use the same component and spacing.
- **At most five text styles on a page:** title, section title, mono eyebrow, body, supporting text. No ad-hoc sizes.
- **Bulk controls sit next to what they control** (e.g. the "all" switch above the column of switches).
- **Warnings: one short sentence and a count, never a long list.** Say what happens ("sent unchanged").
- **Every set of switches has a default** to go back to in one click.
- Brand values live only in `design/tokens.json`; run `npm run tokens` after changing it (add `-- --astryx` to update the Astryx theme). Never hard-code a brand colour or font elsewhere.
- New or rebuilt pages use React + Astryx with the limenn theme (`src/themes/limenn`); keep the chat-site bar in plain TypeScript (it runs inside other sites).
- Astryx and React are pinned to exact versions; after a bump run `npx astryx upgrade --from <old> --apply`.

<!-- ASTRYX:START -->
Astryx v0.7.17 · 174 components
CLI: run every command as `npx astryx <cmd>` (shown below as `astryx ...`).

SETUP (once, in app entry e.g. main.tsx) — without these, components render unstyled:
  import "@astryxdesign/core/reset.css";
  import "@astryxdesign/core/astryx.css";

WORKFLOW — start every page from a template, never from scratch:
1. `astryx build "<idea>"` — names the template to scaffold from and the parts it lacks.
2. `astryx template <name> <path>` — scaffold it; keep its frame, gap and padding; replace the content.
3. `astryx component <Name>` to read props before using one; `astryx template <Block>` prints a block example to read for a part it lacks. Astryx names differ from other libraries: buttons, badges, tokens and tabs take their text in `label` (Text, Heading and Link take children), booleans start with `is` or `has` (`isOpen`, `isDisabled`), and every input takes `value` and `onChange`.
Changing an existing page? Keep it: skip step 2 and add components inside its sections; read a block example when it helps.
Before you deliver a build, run `astryx doctor --built <dir>`; don't deliver it if it fails.

RULES:
- No <div> — components handle all layout and spacing.
- Read `astryx docs layout` before changing a template's frame.
- Dense data = rows (Table, List/Item), not Card-wrapped lists. Badge = counts only.
- Style with component props first, then tokens (var(--color-*|--spacing-*|--radius-*)). No raw hex/px. No StyleX/Tailwind compiler here — don't use xstyle/utility classes directly. Some templates use StyleX and need a compiler plugin; see `astryx docs styling-overview`.
- THEMES: palettes and custom colors go through the theme, never :root overrides; so does a denser or roomier app (`editor set <name> spacing tight`), never gap and padding changes page by page. A change to one kind of part (the sidebar, its selected item, the gaps in a form) is a theme change too, not props on one page: `editor how "<ask>"` names the `set … --on <part>` line. No app yet: `astryx experimental theme preview app <dir>` makes a starter app that shows the theme. To make or change a theme (colors, fonts, corners, spacing, a look from a picture), prefer the experimental theme editor over hand-written theme files: `astryx experimental theme editor new <name> --like neutral`, then `editor set <name> <thing> <value>` or `editor how "<what you want>"`; wire it with `astryx theme add <name>`; after each change look at it with `astryx experimental theme editor show <name> --png` (takes pictures of real components) and open the PNGs it writes; a theme change is not done until you have looked at the pictures. In code, extend an imported theme to customize it; `theme eject <slug>` only forks source. See `astryx docs theme`.
- SELF-CHECK: re-read the file; replace any raw <div>/<span>, imported .css/@apply, or hardcoded #hex/px with the component or a token.

`astryx help` lists every command. Key ones beyond the workflow:
  search "<query>"   find any component / hook / doc / template
  discover <words>   integrations you could add
  docs <topic>       getting-started, principles, tokens, theme … (`astryx docs` lists all)
  docs cli           commands and API reference
  docs authoring     build an integration package, and every field it holds
  upgrade --from <old version> --apply   run after a dependency bump
To remove this block, run `astryx init --remove-agents`, which removes it from the agent files at the project root and in the folder you run it in; from any other file it leaves, delete everything from ASTRYX:START to ASTRYX:END.
<!-- ASTRYX:END -->
