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

## 1. Get the release

| ID | Steps | Pass |
|---|---|---|
| REL-01 | `gh release view --json tagName,isDraft,isLatest,assets` | Latest is not a draft. Assets: `limenn-chrome.zip`, `limenn-firefox.zip`, `limenn-firefox-lite-<version>.zip` |
| REL-02 | Download into a new empty folder `test-agent/runs/<date>/release/` and unzip each zip into its own subfolder | All three unzip without errors |
| REL-03 | Compare `manifest.json` `version` in each zip with the tag (`v1.2.1` → `1.2.1`) and `package.json` at that tag | All equal |
| REL-04 | Check the zip root holds `manifest.json`, `LICENSE`, `DISCLAIMER.md`, `PRIVACY.md`, `THIRD_PARTY_NOTICES.md`, `licenses/` (Apache-2.0, AFL-3.0, MIT, BSD-2-Clause, OFL-1.1) | All present |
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

The bar flow (`npm run e2e` without `--workspace`) cannot see into the closed shadow root and is expected to time out; cover it manually in section 4.

## 4. Functional cases

P1 blocks a release; P2 needs a logged defect and a decision. Run P1 on Chrome and Firefox, P2 on Chrome.

### Workspace

| ID | Steps | Pass | Pri |
|---|---|---|---|
| WS-01 | Pick Claude, paste `sample_prompt.txt`, send (⌘↵ / Ctrl↵) | All 12 must-redact values are placeholders in what is sent; answer shows real values; must-keep unchanged | P1 |
| WS-02 | Same on ChatGPT and Grok while logged out | Clear "log in" message; nothing is sent unprotected | P1 |
| WS-03 | Switch assistant mid-conversation, follow-up using the same name | Same placeholder (`[PERSON-1]`) reused; answer restored | P1 |
| WS-04 | Attach `sample_contract.pdf`, send | 17 must-redact values removed, 4 legal terms kept; upload is named `document-1.redacted.txt` | P1 |
| WS-05 | After sending, watch the answer area | After limenn's steps finish, an animated "… is working on it" indicator with the note that limenn's part is done is shown until the answer arrives; while streaming the header shows "writing" | P1 |
| WS-06 | Copy an answer with the copy button, paste into an editor | Real values, no placeholders | P2 |
| WS-07 | Send 2 messages, *new chat*, open *history*, *clear history now* | Old chat listed; clearing empties it | P2 |
| WS-08 | Restart the browser, open history | Empty | P1 |
| WS-09 | Header: click **details**, then **history**, then **details**, **details**, **history**, **history** | Side panel and history take turns: opening one closes the other; clicking the open one again closes it | P2 |
| WS-10 | *details* link on an older message | Panel opens on that message; history closes | P2 |

### limenn bar (chatgpt.com, chat.openai.com, claude.ai, grok.com)

| ID | Steps | Pass | Pri |
|---|---|---|---|
| BAR-01 | Open each host, and one unrelated site | Bar on the 4 hosts only | P1 |
| BAR-02 | Drag the bar; minimise to the pill and reopen | Moves, stays usable; site UI still works | P2 |
| BAR-03 | Type `sample_prompt.txt` into the bar, **Review first** on, Enter | Cleaned text lands in the site's box, not sent | P1 |
| BAR-04 | Same with Review first off; capture POST bodies to the host | Sent; zero must-redact hits (case-insensitive); answer restored in the page | P1 |
| BAR-05 | During BAR-04, watch the bar footer | Badge `N protected` on one line; animated dots with "<AI> is working on it…", then "<AI> is writing…", then "<AI> only saw placeholders · Show raw" | P1 |
| BAR-06 | Click **Show raw** / **Show restored** | Answer switches between placeholders and real values | P2 |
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
| SW-01 | Protect off in the workspace | Bar and panel switch off too; text sent as typed, clearly labelled | P1 |
| SW-02 | Protect back on, send | Redaction resumes everywhere | P1 |

### Files and document vault

| ID | Steps | Pass | Pri |
|---|---|---|---|
| DOC-01 | Build extra fixtures (`npm run fixtures`) and attach `.docx .xlsx .pptx .odt .ods .odp .rtf .html .eml .txt` | Text extracted; names, emails, IBANs redacted | P1 |
| DOC-02 | Scanned PDF without text layer and a `.png` scan | OCR runs locally with progress; PII redacted | P1 |
| DOC-03 | Empty PDF, password-protected PDF | Clear message; nothing sent empty or unredacted | P2 |
| DOC-04 | Attach only a PDF, empty message | "(no message, document only)"; document sent cleaned | P1 |
| DOC-05 | File named `Lukas_Brunner_contract.pdf` | Uploaded as `document-1.redacted.txt`; real name in no request | P1 |
| DV-01 | Chrome, vault beta on: link a folder with the fixtures | Documents prepared; attach from vault is instant | P2 |
| DV-02 | Firefox | Vault hidden; manual attach works | P2 |

### Leak guard

| ID | Steps | Pass | Pri |
|---|---|---|---|
| LG-01 | Protect `Lukas Brunner`, type `lukas brunner` | Held back: protected value unredacted (high) | P1 |
| LG-02 | Names-in-context off: `my name is anna meier` | Held back: possible lowercase name (high) | P1 |
| LG-03 | `she takes antidepressants` | Flagged as health information (high) | P1 |
| LG-04 | `invoice total 12'480.50`, `in 2026 we grew` | Low-severity amount flag only; no long-number flag for the year | P2 |
| LG-05 | Trigger LG-01 in the workspace → *check it* → *protect* → *clean again & send* | Context shown; value becomes a placeholder; sent without a new warning | P1 |
| LG-06 | *send anyway* vs *don't send* | First sends as shown; second sends nothing, keeps the draft | P1 |

### Restore and edge cases

| ID | Steps | Pass | Pri |
|---|---|---|---|
| EDGE-01 | Ask the model to repeat `[PERSON-1]` in other case / split over a line | Exact matches restored; others stay visible as placeholders, never wrong values | P2 |
| EDGE-02 | Paste a placeholder from a cleared vault into a new chat | Not restored | P1 |
| EDGE-03 | `rent_letter.txt` (German) | `MK-2026-0419` and `12 C 345/26` become `[CASE-REF-n]`; `Marktstr. 59, 47798 Krefeld` is one `[ADDRESS-n]`, no PERSON; amounts kept | P1 |
| EDGE-04 | 20-page PDF and a 10,000-word prompt | Completes with progress; page stays responsive | P2 |
| EDGE-05 | Each site after its latest UI update | Bar finds the message box and send button; breaks logged against `src/content/adapters/<site>.ts` | P1 |

## 5. Privacy

| ID | Steps | Pass | Pri |
|---|---|---|---|
| PRV-01 | Record all requests from the service worker, offscreen page, side panel and workspace during WS-01 and DOC-02 | None leave the device | P1 |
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
3. Table of every case: `ID | Result (Pass/Fail/Blocked/N/A) | Note`.
4. One section per failure: case ID, steps, expected, actual, evidence file names (in the same folder), suggested severity, and the likely source file if known.

Exit criteria for *release OK*: no Critical, all P1 pass on Chrome and Firefox (or Blocked only for a missing login, stated), PRV-02 zero hits on every logged-in site.
