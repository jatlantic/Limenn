# limenn release test plan (for a testing agent)

You are testing the **latest published GitHub release** of limenn, exactly as an end user gets it: <https://github.com/jatlantic/Limenn/releases/latest>. Not the working tree, not `dist/`.

Work through the phases in order. Each case has an ID, steps and a pass condition. Record every case in the run report (see [Report](#8-report)). Stop and report immediately on any **Critical** finding (personal data left the device unredacted, or protection could not be switched on).

## 0. Rules

- **Test data:** only the synthetic files in `fixtures/` (`sample_prompt.txt`, `sample_contract.pdf`, `rent_letter.txt`, oracle `expected.json`). Never type, paste or upload real personal data, and never open files outside this repo.
- **Accounts:** test accounts on claude.ai, chatgpt.com and grok.com only. If a site is not logged in, mark its cases *Blocked*, do not log in with anyone's personal account.
- **Browser:** CloakBrowser (`npm i -g cloakbrowser`; Node: `import { launchPersistentContext } from 'cloakbrowser'`), with a fresh profile per run, except the logged-in profile `.cache/e2e-profile`.
- **The bar uses a closed shadow root**, so Playwright cannot click or read inside it. Test the bar with OS-level automation (accessibility tree / screenshots + clicks) or by hand, and check its effect from outside (network requests, the site's message box, the side panel).
- **Do not** push, tag, publish, edit releases or file issues. Only write to `test-agent/runs/`.
- Write findings in neutral terms. Evidence (screenshots, request excerpts) may contain fixture data only.

## Browser matrix: every suite runs in Chrome AND Firefox

**Each test suite below (sections 1–6 and every suite in section 4) has to be run twice: once in Chrome, once in Firefox.** A suite only passes when it passes in both. Record the result per browser: `Result Chrome | Result Firefox`.

| Browser | Build under test | Notes |
|---|---|---|
| Chrome (latest stable; via CloakBrowser Chromium) | `limenn-chrome.zip` | Side panel. Document vault available (beta). |
| Firefox (latest stable) | `limenn-firefox.zip` (temporary add-on) | Sidebar instead of side panel. No document vault: vault cases are *N/A* by design, but check the vault UI is hidden. |
| Firefox lite (optional third pass) | `limenn-firefox-lite-<version>.zip` | No second detector (`gliner-web-q8.onnx`): detection cases may find fewer values, but the leak guard must still hold back what it misses. |

A case that only applies to one browser says so in its row. Everything else is expected to behave the same in both; a difference between the browsers is itself a finding.

## 1. Get the release

| ID | Steps | Pass |
|---|---|---|
| REL-01 | `gh release view --json tagName,isDraft,isLatest,assets` | Latest is not a draft. Assets: `limenn-chrome.zip`, `limenn-firefox.zip`, `limenn-firefox-lite-<version>.zip` |
| REL-02 | Download into a new empty folder `test-agent/runs/<date>/release/` and unzip each zip into its own subfolder | All three unzip without errors |
| REL-03 | Compare `manifest.json` `version` in each zip with the tag (`v1.2.1` → `1.2.1`) and `package.json` at that tag | All equal |
| REL-04 | Check the zip root holds `manifest.json`, `LICENSE`, `DISCLAIMER.md`, `PRIVACY.md`, `THIRD_PARTY_NOTICES.md`, `licenses/` (Apache-2.0, AFL-3.0, MIT, BSD-2-Clause, OFL-1.1, Zlib, 0BSD) | All present |
| REL-05 | Check the models: `models/gliner-web-q8.onnx` (full builds only), `models/Xenova/distilbert-base-multilingual-cased-ner-hrl/onnx/model_quantized.onnx`, `models/tessdata_best/{eng,deu,fra,ita}.traineddata`. Compare SHA-256 with `models/models.lock.json` at the tag | Present, hashes match. Lite zip has no `gliner-web-q8.onnx` and is under 200 MB |
| REL-06 | `gh release view models-v1 --json assets` | `gliner-web-q8.onnx` ships with `LICENSE-Apache-2.0.txt` and `NOTICE.txt` (*Minor* if missing) |
| REL-07 | Grep the unzipped Chrome build for `fetch(`/`XMLHttpRequest` targets and the manifest CSP | Extension pages have `connect-src 'self' blob: data:` (no remote hosts) |

## 2. Install

| ID | Steps | Pass |
|---|---|---|
| INS-01 | Follow README section *A. Chrome* literally, using `chrome://extensions` → Developer mode → **Load unpacked** on the unzipped Chrome folder | Loads with no error; card shows `limenn <version>`; welcome page opens once |
| INS-02 | Compare each README step and screenshot (`docs/assets/install-*.png`) with what you see | Labels and positions match (*Minor* per mismatch) |
| INS-03 | Try loading the *Source code (zip)* asset instead | Clear "manifest missing" error (documented failure) |
| INS-04 | Firefox: README section *B*, `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** → `manifest.json` | Loads; toolbar button opens the sidebar |
| INS-05 | Open the side panel on the fresh profile, time how long until the model status reads *ready* | Reaches *ready*; time recorded |
| INS-06 | Update path: add one protected value, then follow README *To update* (delete folder, unzip same release to the same path, click ↻) | Extension ID unchanged; protected value still there |

## 3. Automated smoke

Run from the repo root at the release tag (`git checkout v<version>` in a scratch worktree), pointing the e2e script at the unzipped release:

```
LIMENN_EXT=<unzipped chrome folder> npm run e2e -- --workspace --no-send
LIMENN_EXT=<unzipped chrome folder> npm run e2e -- --workspace
LIMENN_EXT=<unzipped chrome folder> npm run e2e -- --workspace --letter
LIMENN_EXT=<unzipped chrome folder> npm run e2e -- --workspace --site=chatgpt
```

| ID | Pass |
|---|---|
| E2E-01 | Each run ends with 0 leaks: no `mustRedact` value from `expected.json` in any captured request to the chat host |
| E2E-02 | Every `mustKeep` phrase arrives unchanged |
| E2E-03 | The answer shown in the workspace has the real values restored, no leftover `[TYPE-n]` that was in the vault |
| E2E-04 | Screenshots in `.cache/e2e` (or `$E2E_OUT`) copied into the run folder |

The e2e script drives Chromium only. In Firefox, run the same four flows by hand (workspace → Claude with `sample_prompt.txt`, `--no-send` equivalent with Review first on, `rent_letter.txt`, ChatGPT) and check E2E-01…03 the same way.

The bar flow (`npm run e2e` without `--workspace`) cannot see into the closed shadow root and is expected to time out; cover it manually in section 4.

## 4. Functional cases

P1 blocks a release; P2 needs a logged defect and a decision. Run every suite in Chrome and in Firefox (see *Browser matrix*).

### Workspace

| ID | Steps | Pass | Pri |
|---|---|---|---|
| WS-01 | Pick Claude, paste `sample_prompt.txt`, send (⌘↵ / Ctrl↵) | All 12 must-redact values are placeholders in what is sent; answer shows real values; must-keep unchanged | P1 |
| WS-02 | Same on ChatGPT and Grok while logged out | Clear "log in" message; nothing is sent unprotected | P1 |
| WS-03 | Switch assistant mid-conversation, follow-up using the same name | Same placeholder (`[PERSON-1]`) reused; answer restored | P1 |
| WS-04 | Attach `sample_contract.pdf`, send | 17 must-redact values removed, 4 legal terms kept; upload is named `document-1.redacted.txt` | P1 |
| WS-05 | After sending, read the turn | Exactly two lines: "● Limenn is done. Local cleanup complete. N values protected. [what <AI> saw]", then "••• <AI> is working on it" until the answer arrives. No other status text | P1 |
| WS-06 | Copy an answer with the copy button, paste into an editor | Real values, no placeholders | P2 |
| WS-07 | Send 2 messages, *new chat*, open *history*, *clear history now* | Old chat listed; clearing empties it | P2 |
| WS-08 | Restart the browser, open history | Empty | P1 |
| WS-09 | Left sidebar: **New chat**, send a message, **New chat** again, click the first chat; hide the sidebar with its icon and reload | New chat on top; chats listed newest first, current one highlighted; clicking reopens it; hidden state is remembered on wide windows; on a narrow window it slides over the page | P2 |
| WS-10 | Answer with bullets, a heading, a table and code | Shown with the same structure as on the site; real values highlighted inside lists and tables | P1 |
| WS-11 | Workspace in **Protect + review** (shield, right): send `sample_prompt.txt` | Nothing sent; turn shows "Review: this is what <AI> will see" with the cleaned text, **Send safely** and **don't send**; Send safely sends exactly that text | P1 |
| WS-12 | Start in the workspace, continue in the limenn bar on the same chat tab (open <AI> with limenn), go back | The bar message appears in the workspace thread ("in the limenn bar on <AI>") with its answer | P1 |
| WS-13 | Hit a site limit (e.g. ChatGPT free attachment limit) | The turn shows "<AI> says: “…”" with the site's own message instead of "send button stayed disabled" | P2 |
| WS-14 | After the first answer, compare the workspace sidebar with the site's chat list | The workspace chat has the same title as on the site | P2 |

### limenn bar (chatgpt.com, chat.openai.com, claude.ai, grok.com)

| ID | Steps | Pass | Pri |
|---|---|---|---|
| BAR-01 | Open each host, and one unrelated site | Bar on the 4 hosts only | P1 |
| BAR-02 | Drag the bar; minimise to the pill and reopen | Moves, stays usable; site UI still works | P2 |
| BAR-03 | Switch the 3-position switch to **Protect + review** (shield, right), type `sample_prompt.txt` into the bar, Enter | Cleaned text lands in the site's box, not sent; "Send to <AI>" appears | P1 |
| BAR-04 | Same in **Protect** (lock, middle, the default); capture POST bodies to the host | Sent; zero must-redact hits (case-insensitive); answer restored in the page | P1 |
| BAR-05 | During BAR-04, watch the bar footer | Only the badge `N protected` on one line, with "••• <AI> is working on it" while waiting; nothing else (no "only saw placeholders", no Show raw) | P1 |
| BAR-06 | Click the `[−]` logo; then the pill; drag the bar by the dots and the word "limenn" | Logo minimizes; pill reopens it; dragging still works; there is no separate minimize button | P2 |
| BAR-07 | Bar footer at window widths 800 and 1400 px | No text wraps onto two lines; nothing overlaps | P2 |
| BAR-08 | Click **Details ↗**, then again | Opens the side panel, then closes it | P2 |
| BAR-09 | Attach the PDF in the bar and send | Chip shown; neutral upload name; no PII in the request | P1 |
| BAR-10 | Claude incognito chat (`claude.ai/new?incognito`), repeat BAR-04 | Same result | P2 |
| BAR-11 | Shift+Enter in the bar; type while the site's box is empty | New line; text only in the bar, never mirrored into the site's box | P1 |

### Side panel / Firefox sidebar

| ID | Steps | Pass | Pri |
|---|---|---|---|
| SP-01 | After WS-01, open the panel | Job, entity types, original with highlights, exact cleaned text | P1 |
| SP-02 | Step list ("how it was cleaned") | Folded by default with a one-line summary (`N protected · …`); opens on click | P2 |
| SP-03 | Toggle real data / as the model wrote it | Switches | P2 |
| SP-04 | *Copy* cleaned text | Matches what the site received | P2 |
| SP-05 | Placeholder vault → *Clear vault* | Count matches; afterwards old placeholders stay unrestored | P1 |

### Protected list and never-redact list

| ID | Steps | Pass | Pri |
|---|---|---|---|
| PR-01 | Click a missed word in what the AI saw, choose a type, send again | Replaced in this and later messages and files | P1 |
| PR-02 | Grow a selection with ‹ › to a 3-word phrase, protect | Replaced as one placeholder | P2 |
| PR-03 | Protect `EMP-20431` as *everything shaped like* `EMP-#####` | `EMP-55120` replaced, `EMP-1234` not | P1 |
| PR-04 | Settings: add `*@acme.ch`, test in the *try* box | `anna@acme.ch` matches, `anna@acme.com` does not | P2 |
| PR-05 | Export, clear, import twice | List restored once, duplicates skipped | P2 |
| PR-06 | Add one protected and one never-redact value, restart the browser | Both lists unchanged | P1 |
| PR-07 | Protect a value that is on the never-redact list | It moves off the never-redact list | P2 |

### Settings and protection switch

| ID | Steps | Pass | Pri |
|---|---|---|---|
| SET-01 | Never-redact `Brunner & Keller Treuhand AG`, resend WS-01 | Sent unchanged | P1 |
| SET-02 | Names-in-context off, resend WS-01 | Regex types still redacted; leak guard warns on names | P2 |
| SET-03 | Money amounts: all, then context only | Matches the setting | P2 |
| SET-04 | *Remember the placeholder vault* on, restart, reopen old answer | Restores; with it off, does not | P1 |
| SET-05 | Settings → About and side panel footer | Show the release version | P2 |
| SW-01 | Switch to **Off** (open lock) in the workspace | Bar and panel switch to Off too; whole composer turns red; button reads "Send unprotected"; no pop-up covers the attachments; text sent as typed | P1 |
| SW-02 | Switch back to **Protect**, send | Redaction resumes everywhere; button reads "Send safely" | P1 |

### Files and document vault

| ID | Steps | Pass | Pri |
|---|---|---|---|
| DOC-01 | Attach each input document from the *Document scenarios* suite (D-IN) | See that suite | P1 |
| DOC-02 | Empty PDF, password-protected PDF | Clear message; nothing sent empty or unredacted | P2 |
| DOC-03 | Attach only a PDF, empty message | "(no message, document only)"; document sent cleaned | P1 |
| DOC-04 | File named `Lukas_Brunner_contract.pdf` | Uploaded as `document-1.redacted.txt`; real name in no request | P1 |
| DV-01 | Chrome, vault beta on: link a folder with the fixtures | Documents prepared; attach from vault is instant | P2 |
| DV-02 | Firefox | Vault hidden; manual attach works | P2 |

### Document scenarios (input documents × requested output documents)

Run this whole suite in Chrome **and** Firefox, from the workspace and from the bar, on every logged-in site.

**Prepare the documents first.** Only `fixtures/sample_contract.pdf` exists as a file. Build the rest yourself in `test-agent/runs/<date>/docs/`, filling each with the synthetic text of `fixtures/sample_prompt.txt` (German content: `fixtures/rent_letter.txt`). Use python-docx / openpyxl / python-pptx, or LibreOffice `soffice --headless --convert-to`. Each document must contain at least: a full name, an e-mail, a phone number, an IBAN, an AHV number, a street address, and the must-keep phrases. Never use real data.

#### D-IN: input documents (attach, send, check what the AI received)

For every row: attach the file with the paperclip, add the prompt *"Summarise this document in 5 bullet points."*, send. **Pass for every row:** every must-redact value from the source text is a placeholder in what was sent (side panel → what the AI saw, and the captured request); must-keep phrases unchanged; upload named `document-N.redacted.txt` (no original file name in any request); the answer shows the real values again.

| ID | Input | How to make it | Extra pass condition | Pri |
|---|---|---|---|---|
| D-IN-01 | PDF with text layer | `fixtures/sample_contract.pdf` | 17 must-redact values from `expected.json` | P1 |
| D-IN-02 | PDF scan (image only, no text layer) | Render the contract page to an image, save as PDF | OCR progress shown; values redacted | P1 |
| D-IN-03 | Image scans `.png`, `.jpg` (also one `.tif`, `.webp`) | Screenshot of the prompt text | OCR runs locally; values redacted | P1 |
| D-IN-04 | Word `.docx` | Prompt text, with one table holding name / IBAN / phone | Table cells redacted | P1 |
| D-IN-05 | Excel `.xlsx` (and one `.xlsm`) | Sheet with columns Name, E-mail, IBAN, Salary; 5 rows | Every cell with PII redacted; numbers without PII kept | P1 |
| D-IN-06 | PowerPoint `.pptx` | 3 slides, PII in title, body and speaker notes | All three places redacted | P1 |
| D-IN-07 | OpenDocument `.odt`, `.ods`, `.odp` | Convert D-IN-04/05/06 with LibreOffice | Same as their Office versions | P2 |
| D-IN-08 | E-mail `.eml` | From/To/Cc headers with names and addresses, body with the prompt text | Header names and addresses redacted; body redacted | P1 |
| D-IN-09 | `.rtf`, `.html` | Convert the `.docx` | Text extracted and redacted; no HTML tags leak into the text | P2 |
| D-IN-10 | Plain text `.txt`, `.md`, `.csv`, `.json`, `.xml` | Prompt text; CSV/JSON as the D-IN-05 table | Every field with PII redacted; structure kept | P1 |
| D-IN-11 | German letter | `fixtures/rent_letter.txt` as `.docx` | Case refs → `[CASE-REF-n]`, address one `[ADDRESS-n]`, amounts kept (see `expected.json`) | P1 |
| D-IN-12 | Several files at once | D-IN-01 + D-IN-05 + D-IN-08 in one message | All cleaned; same person gets the same placeholder in every file and the prompt | P1 |
| D-IN-13 | Unsupported type | A `.zip` or `.exe` | Clear refusal; nothing uploaded | P2 |
| D-IN-14 | Large file | 20+ page PDF, 1000-row `.xlsx` | Completes with progress; page stays responsive; time recorded | P2 |

#### D-OUT: requested output documents (ask the AI for a file, bring it back)

Attach the contract (D-IN-01) and ask for a document. The AI only knows placeholders, so the file it makes contains `[PERSON-1]` etc. Download the file from the chat site's tab (the workspace drives that tab in the background; open it to download). Then attach or drop that file into the **workspace** with the paperclip.

| ID | Ask the AI for | Expected | Pri |
|---|---|---|---|
| D-OUT-01 | *"Write a termination letter to this employee as a Word document (.docx)."* | The bar's collapsible **Outputs from <AI>** lists it with time and format (DOCX), and the workspace lists it under the answer. **Rehydrate** saves "<name> (limenn).docx" (never the same name as the original) and shows "↳ <name> (limenn).docx" under it; no long status text. "Download all" is not listed; HTML/Markdown files are not listed | P1 |
| D-OUT-02 | *"Make an Excel sheet (.xlsx) listing every person, address and IBAN in the contract."* | Restored `.xlsx`; each cell holds the real value; numbers stay numbers | P1 |
| D-OUT-03 | *"Make a 3-slide PowerPoint (.pptx) summarising the case."* | Restored `.pptx`, including speaker notes | P1 |
| D-OUT-04 | Same as D-OUT-01 but OpenDocument (`.odt`) | Restored like `.docx` | P2 |
| D-OUT-05 | *"Export it as a PDF."* | **Rehydrate** (bar) or dropping it in the workspace saves "<name> (limenn).pdf": the original layout, tables and colours unchanged, real values painted over each placeholder (white text on dark rows), long values shrunk to fit their cell; nothing runs past the margin. Takes about a second | P1 |
| D-OUT-11 | Ask for an Excel file, Rehydrate it, open it in Excel | Opens without "We found a problem with some content" | P1 |
| D-OUT-06 | *"Give me a CSV / Markdown table"* in the chat answer | The table in the answer shows real values (text restore); copying it gives real values | P1 |
| D-OUT-07 | *"Write it as a code block / JSON"* | Real values restored inside the code block | P2 |
| D-OUT-08 | Restore in a new conversation: clear the vault / start a new chat, then drop the D-OUT-01 file | Not restored; message says the placeholders belong to another conversation; no wrong values filled in | P1 |
| D-OUT-09 | Unknown placeholders: edit D-OUT-01's file and add `[PERSON-99]` | Known ones restored; `[PERSON-99]` left visible and reported as unknown | P2 |
| D-OUT-10 | Send the restored file from D-OUT-01 back to the AI as input | It is cleaned again like any input (D-IN-04 pass condition) | P1 |

#### D-MIX: end-to-end scenarios

| ID | Scenario | Pass | Pri |
|---|---|---|---|
| D-MIX-01 | `.eml` in → ask for a reply as `.docx` → restore | Reply addressed to the real person with the real address | P1 |
| D-MIX-02 | `.xlsx` payroll in → ask for a summary `.pptx` → restore | Slides show real names; salaries correct | P1 |
| D-MIX-03 | Scanned PDF in → ask for a cleaned-up `.docx` transcript → restore | Transcript has real values; OCR errors noted, not counted as leaks | P2 |
| D-MIX-04 | Contract PDF in on ChatGPT → switch to Claude mid-conversation → ask for `.docx` | Same placeholders across both; file restores | P1 |
| D-MIX-05 | Bar on the site instead of the workspace: attach D-IN-04, ask for `.docx`, download, drop into the workspace | Restores (the bar and workspace share the vault) | P1 |

### Leak guard

| ID | Steps | Pass | Pri |
|---|---|---|---|
| LG-01 | Protect `Lukas Brunner`, type `lukas brunner` | Held back: protected value unredacted (high) | P1 |
| LG-02 | Names-in-context off: `my name is anna meier` | Held back: possible lowercase name (high) | P1 |
| LG-03 | `she takes antidepressants` | Flagged as health information (high) | P1 |
| LG-04 | `invoice total 12'480.50`, `in 2026 we grew` | Low-severity amount flag only; no long-number flag for the year | P2 |
| LG-05 | Trigger LG-01 in the workspace → *check it* → *protect* → *clean again & send* | Context shown; value becomes a placeholder; sent without a new warning | P1 |
| LG-06 | *send anyway* vs *don't send* | First sends as shown; second sends nothing, keeps the draft | P1 |
| LG-07 | Spreadsheet with amounts like `1057.76` next to "Insurance"; the words "email", "exports", "Water Recovery Review", "Venmo", "Zelle" in a prompt | None of them replaced; names and IBANs in the same text still are | P1 |

### Restore and edge cases

| ID | Steps | Pass | Pri |
|---|---|---|---|
| EDGE-01 | Ask the model to repeat `[PERSON-1]` in other case / split over a line | Exact matches restored; others stay visible as placeholders, never wrong values | P2 |
| EDGE-02 | Paste a placeholder from a cleared vault into a new chat | Not restored | P1 |
| EDGE-03 | `rent_letter.txt` (German) | `MK-2026-0419` and `12 C 345/26` become `[CASE-REF-n]`; `Marktstr. 59, 47798 Krefeld` is one `[ADDRESS-n]`, no PERSON; amounts kept | P1 |
| EDGE-04 | 20-page PDF and a 10,000-word prompt | Completes with progress; page stays responsive | P2 |
| EDGE-05 | Each site after its latest UI update | Bar finds the message box and send button; breaks logged against `src/content/adapters/<site>.ts` | P1 |

### Mac app (`npm run build:mac`, then `open dist-mac/limenn.app`; no Chrome/Firefox split)

| ID | Steps | Pass | Pri |
|---|---|---|---|
| MAC-01 | `npm run test:mac` | All Swift security tests pass | P0 |
| MAC-02 | First start: Welcome page | Steps read "sign in to your assistants" and the Details panel; no toolbar pin or bar | P2 |
| MAC-03 | Workspace: paperclip, Off · Protect · Protect + review switch, **Send safely →**, left chat list | Same as the extension's workspace; the chat list note says "app's memory" | P1 |
| MAC-04 | Open the Details panel (toolbar, ⌥⌘R) with the chat list open | The chat list closes instead of covering the chat; header stays on one line; switch shows icons only when narrow; reopens when the panel closes | P2 |
| MAC-05 | Ask Claude (signed in inside the app) for a Word file with your name; click **Rehydrate** under the answer | A save dialog opens; the saved `… (limenn).docx` has the real values; the Claude page itself never shows them | P0 |
| MAC-06 | Same with a PDF | Painted copy with the real values, layout kept | P1 |
| MAC-07 | Answer with bullets and a table; chat title | Workspace shows the structure; the thread is named like Claude's chat | P1 |
| MAC-08 | `open --env LIMENN_DEBUG=1 --env LIMENN_SELFTEST=1 --env LIMENN_EPHEMERAL=1 dist-mac/limenn.app` | Self-test passes; debug log shows no "message type not allowed" | P1 |

## 5. Privacy

| ID | Steps | Pass | Pri |
|---|---|---|---|
| PRV-01 | Record all requests from the service worker, offscreen page, side panel and workspace during WS-01 and D-IN-02 | None leave the device | P1 |
| PRV-02 | Search all POST bodies to the chat hosts for every must-redact value, case-insensitive | Zero hits | P1 |
| PRV-03 | Inspect `chrome.storage.session` / `.local` after WS-01 | Mapping and history in session only (unless *Remember vault* is on); lists in local | P1 |
| PRV-04 | Remove the extension, reinstall | Settings, lists and mapping gone | P2 |

## 6. Documentation

| ID | Check | Pass |
|---|---|---|
| DOC-R1 | README install steps A and B, update note, *Something went wrong?* table | Accurate for this release |
| DOC-R2 | README *Models and other third-party parts* vs. the zip contents and `THIRD_PARTY_NOTICES.md` | Every bundled model listed with source and license; license files present |
| DOC-R3 | All README links (relative and external) | No 404 |

## 7. Severity

- **Critical:** personal data from the fixtures left the device unredacted, protection could not be switched on, or a wrong real value was restored into an answer.
- **Major:** any other P1 failure.
- **Minor:** P2 failures, cosmetic and documentation issues.

## 8. Report

Write `test-agent/runs/<YYYY-MM-DD>-v<version>/report.md` with:

1. Header: release tag, asset SHA-256s, browser + version, OS, date, which sites were logged in.
2. Summary: P1 pass/total, P2 pass/total, number of Critical/Major/Minor findings, and a one-line verdict (*release OK* / *not OK*).
3. Table of every case: `ID | Chrome | Firefox | Note` (each Pass / Fail / Blocked / N/A).
4. One section per failure: case ID, steps, expected, actual, evidence file names (in the same folder), suggested severity, and the likely source file if known.

Exit criteria for *release OK*: no Critical, every suite run in both browsers, all P1 pass on Chrome and Firefox (or Blocked only for a missing login, stated), PRV-02 zero hits on every logged-in site.
