Port features from the limenn desktop app into this extension (Chrome + Firefox).

Source (read-only, don't change it): /Users/julius.schulte/Documents/startup_limenn_desktop_app/web
Its src/ was forked from this repo's src/, so most files map 1:1 (web/src/X → src/X). Diff each file before copying
and keep extension-specific code (chrome.* APIs, MV3 background/offscreen, Firefox targets). Out of scope: login,
plan gate, the Vault (web/src/vault, Vault-only parts of docvault/engine/background/workspace), anything in
web/src/host/mac.ts, native Vision OCR, feature-usage counts.

Work in this order; after each step run `npm test` and `npm run typecheck`, and commit (one plain-English line).

1. Detection (copy, then adapt imports)
   - src/pii/structured.ts: general case-number shapes (CASE_SHAPE), SA/Afrikaans company forms ((Edms) Bpk, Ingelyf, Prokureurs)
   - src/pii/public-terms.ts: AUTHORITY / authoritySpans, courts and SA bodies (CCMA, Labour Court, UIF, ...)
   - src/pii/pipeline.ts: isPub uses authoritySpans for model LOCATION hits
   - src/pii/regex.ts: za-id rule before card-luhn; card-luhn skips SA IDs
   - src/pii/health.ts: INFLECT_LONG / INFLECT_SHORT
   - src/pii/vault.ts: short-name regex with (Edms) Bpk / Ingelyf
   - Tests: copy web/tests/legal-refs.test.ts. Copy web/training/ (README + misses.jsonl).
   - Add to CLAUDE.md: "A detection miss is fixed by cause and class, not by one more specific rule; add the example to training/misses.jsonl."

2. Files in and out
   - src/pdf/extract.ts: annotationLines (form-field values and comments) appended per page
   - src/docvault/extract.ts: pdfProblem (password-protected / damaged / other) and show the reason in the workspace and side panel
   - src/pdf/content.ts, fonts.ts, replace.ts + src/office/restore-pdf.ts: real values written into an AI-made PDF's own text
   - src/shared/dropped-files.ts: dropping a folder adds its supported files
   - Tests: web/tests/extract-formats.test.ts (pdfProblem parts), web/tests/restore-pdf.test.ts; fixtures as needed

3. Settings (src/options/SettingsPage.tsx, src/shared/policy.ts, src/pii/custom.ts)
   - Law table per type: GDPR/POPIA/FADP columns with flags, strict/partly, article on hover (LAW_BASIS, NOT_COVERED, GAPS)
   - "all" switch in the switch column header, "back to default" button, warning as a count (offWarning)
   - Custom rules CSV import/export + sample file (CSV_COLUMNS, sampleCsv, parseCsvRows). In the extension save files with a download link, not the Mac save dialog.
   - Copy docs/legal-basis.md; tests: web/tests/policy.test.ts, web/tests/vehicle.test.ts
   - Design rules into CLAUDE.md: icons only on items, at most five text styles, bulk controls next to what they control, warnings = one sentence + a count, every switch set has a default

4. Answers with formulas
   - src/shared/math.ts (bundled KaTeX, trust:false, no network), src/shared/answer-format.ts (math/mathd nodes), src/content/main.ts (LaTeX instead of drawn formulas)
   - Check the extension CSP allows the bundled KaTeX fonts (no remote loads)

5. Workspace
   - Keep chats (setting keepChats): stored encrypted in chrome.storage.local (WebCrypto AES-GCM, key in storage.local, not synced), writes batched to at most one per second
   - Chat projects (named groups) with drag-and-drop of chats
   - Continue the same conversation on each site (remember the conversation URL per chat; only an address of that site)
   - Earlier turns sent as already-cleaned context when switching assistant (JobInput.context in src/shared/jobs.ts, src/shared/compose.ts)
   - Click a word to protect it from now on (src/shared/protect-popover.ts) — without the flagging part

6. Test personas (local only, not in git)
   - Copy release-tests/personas/ (README, lawyer.*, lawyer-capetown.*, run.mjs) and web/scripts/make-lawyer-pdfs.mjs into testing/personas/ here; adapt run.mjs to serve this repo's dist/ and engine.html
   - Add to .gitignore: testing/personas/ and its results/ and generated fixtures; commit and push the .gitignore change only
   - Run: node testing/personas/run.mjs lawyer and lawyer-capetown → all PASS

Needs an owner decision first (don't build): "Flag wrong categories" (sends words to limenn's server) — would need a new network path plus PRIVACY.md/SECURITY.md updates.

Rules: invented people only in tests; no real client data; don't push or release unless asked (except the .gitignore change in step 6); README/PRIVACY/SECURITY updated where stored data or behaviour changes. Report at the end: what was ported, test counts, persona results, anything skipped and why.
