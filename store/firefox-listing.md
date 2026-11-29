# Firefox add-on store (addons.mozilla.org) submission kit

Firefox only installs add-ons permanently when Mozilla has signed them. Two ways, same package (the **lite** build, which leaves out the second detector to stay under Mozilla's 200 MB limit):

| | Unlisted | Listed |
|---|---|---|
| What users get | A signed `limenn-firefox.xpi` you host (GitHub release, limenn.io). Clicking it in Firefox → **Add** | An **Add to Firefox** button on addons.mozilla.org, with automatic updates |
| Review | Automatic, usually minutes | Automatic first, manual review possible (days) |
| Command | `npm run sign:firefox` | `npm run sign:firefox -- listed` |

Start with **unlisted** (quick, permanent installs right away), then submit **listed** for the store page.

## One-time setup

1. Create an account at https://addons.mozilla.org/developers/ (free) with julius@limenn.io.
2. **Tools → Manage API Keys** → generate. Keep the *JWT issuer* and *JWT secret* private.
3. Commit your changes (Mozilla reviews the source of the last commit), then:
   ```bash
   AMO_JWT_ISSUER='user:…' AMO_JWT_SECRET='…' npm run sign:firefox
   ```
   This builds `dist-firefox-lite/`, checks it, zips the source (`release/limenn-source-<version>.zip`), and signs. The signed file lands in `release/firefox-signed/`.
4. Attach it to the GitHub release as **`limenn-firefox.xpi`**.

## Listing (for the listed channel, entered on the add-on's page)

**Name:** limenn
**Summary (≤250 characters):** Removes personal data from prompts and files on your device before they reach ChatGPT, Claude or Grok, and restores it in answers. Everything runs locally: no accounts, no tracking, no network requests of its own.
**Categories:** Privacy & Security
**Tags:** privacy, ai, chatgpt, claude, pii, redaction
**Description:** use the Chrome description in [listing.md](listing.md), with these Firefox differences added at the end:

> FIREFOX
> • limenn opens in the sidebar (toolbar button or View → Sidebar).
> • This build uses pattern rules and one on-device name model (the second detector of the Chrome build doesn't fit Mozilla's size limit).
> • The document vault (linking a folder) isn't available, because Firefox has no folder picker; attach files by hand instead.

**Homepage:** https://limenn.io
**Support e-mail:** julius@limenn.io
**Support site:** https://github.com/jatlantic/Limenn/issues
**License:** choose *Custom license* and paste the text of `LICENSE` (PolyForm Noncommercial 1.0.0). Add to the description: "Noncommercial use only; commercial use needs a license (julius@limenn.io)."
**Privacy policy:** paste `PRIVACY.md`.
**Data collection:** none (the manifest declares `data_collection_permissions: none`).

## Notes for the reviewer

> Source code: attached (`limenn-source-<version>.zip`, the git commit of this version) and https://github.com/jatlantic/Limenn.
>
> Build (Node.js 22, macOS or Linux):
> ```
> npm ci
> npm run release:firefox-lite
> ```
> Output: `dist-firefox-lite/` (and `release/limenn-firefox-lite-<version>.zip`). The build downloads the pinned model files listed in `models/models.lock.json` from Hugging Face and GitHub and verifies their SHA-256 hashes; the bundled JavaScript is produced by Vite/esbuild from `src/`.
>
> Third-party code in the package: ONNX Runtime Web (MIT), Transformers.js (Apache-2.0), pdf.js (Apache-2.0), tesseract.js (Apache-2.0), mammoth (BSD-2), JSZip (MIT), all unmodified from npm. Model weights are data files (see THIRD_PARTY_NOTICES.md).
>
> The add-on makes no network requests: the extension-page CSP restricts `connect-src` to `'self'`. `'wasm-unsafe-eval'` is needed for ONNX Runtime WebAssembly. To test: the welcome page opens after install → "open the workspace" → type "Write to Anna Meier, anna@example.ch" → the sidebar ("details") shows what would be sent.

## Releasing an update

Raise the version, commit, run `npm run sign:firefox` (and/or `-- listed`). Listed users update automatically. For unlisted users to update automatically too, add an `update_url` to the Firefox manifest later; until then they install the new `.xpi` by hand.
