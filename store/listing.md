# Chrome Web Store submission kit

Paste these into the [Developer Dashboard](https://chrome.google.com/webstore/devconsole). Every field matches what the extension actually does, which is what reviewers check. The Firefox kit is in [firefox-listing.md](firefox-listing.md); the overall checklist is in [README.md](README.md).

## Store listing

**Name:** limenn

**Summary (≤132 characters, same as the manifest):**
Removes personal data from prompts and files on your device before they reach ChatGPT, Claude or Grok, and restores it in answers.

**Category:** Privacy & Security (fallback: Productivity)

**Language:** English

**Description:**

> Use ChatGPT, Claude and Grok without handing over personal data.
>
> Write in limenn's workspace (its own tab) or in the limenn bar on chatgpt.com, claude.ai and grok.com. Before anything is sent, limenn replaces names, e-mail addresses, phone numbers, IBANs, social-security and ID numbers, addresses, health details and similar data with placeholders such as [PERSON-1]. When the answer arrives, limenn fills the real values back in, on your screen only.
>
> EVERYTHING RUNS ON YOUR COMPUTER
> • Detection uses pattern rules and two compact AI models that ship inside the extension and run in your browser.
> • The extension makes no network requests of its own, and its security policy blocks them outright.
> • No accounts, no analytics, no tracking. The placeholder mapping is deleted when you close the browser.
>
> FEATURES
> • Workspace: ask privately, switch between ChatGPT, Claude and Grok mid-conversation, copy answers in one click
> • Consistent placeholders across your prompt and all attached files
> • PDF, Word, Excel, PowerPoint, e-mails and scans are cleaned locally before upload
> • Side panel to review every detection and see exactly what the AI received
> • Your own protected list: click a word once to replace it from then on, or protect everything shaped like it (e.g. EMP-#####)
> • Optional document vault: link a folder once and its documents are prepared in advance
> • Multilingual (English, German, French, Italian and more), with Swiss and EU formats
>
> PLEASE NOTE
> Automatic detection can miss things. Review the cleaned text before sending: limenn warns you about likely leaks.
>
> LICENSE: NONCOMMERCIAL USE ONLY
> Free for personal use, study, research, education, non-profits and public institutions (PolyForm Noncommercial 1.0.0). Any use at or for a business, including freelance and client work, needs a commercial license: julius@limenn.io
>
> Feedback: Settings → Feedback, or julius@limenn.io. Source code: https://github.com/jatlantic/Limenn
>
> Not affiliated with or endorsed by OpenAI, Anthropic or xAI. ChatGPT is a trademark of OpenAI, Claude of Anthropic, and Grok of xAI.

**Graphics to upload:**
- Icon 128×128: `public/icons/128.png`
- Screenshots, 1280×800 PNG/JPEG (at least one, up to five). Suggested set:
  1. The workspace with a question and a restored answer (`docs/assets/workspace.png`, re-export at 1280×800)
  2. The limenn bar on chatgpt.com (`docs/assets/bar.png`)
  3. The side panel showing detections and "what the AI saw" (`docs/assets/sidepanel.png`)
  4. Settings: protected list
  5. Settings: license and feedback
- Small promo tile 440×280 (optional but recommended)

**Homepage URL:** https://limenn.io
**Support URL:** https://github.com/jatlantic/Limenn/issues (support e-mail in the account: julius@limenn.io)

## Privacy practices tab

**Single purpose:**
> Protect personal data when using AI chat websites: the extension detects personal data in prompts and files on the user's device, replaces it with placeholders before it is submitted to ChatGPT, Claude or Grok, and restores the original values in the displayed answers.

**Permission justifications:**

| Permission | Justification |
| --- | --- |
| `sidePanel` | Shows the review panel, where users see what was detected and exactly what the AI received, and can keep or protect individual values. |
| `storage` | Stores the user's settings and protected list locally, and the placeholder-to-value mapping in session storage, so that answers can be restored. Nothing is synced or transmitted. |
| `offscreen` | Runs the bundled on-device detection models (ONNX Runtime WebAssembly), document reading and text recognition in an offscreen document, because service workers cannot host them. |
| `alarms` | Rescans the optional local document-vault folder every few minutes, so that new documents are prepared before the user needs them. |
| Host `https://chatgpt.com/*`, `https://chat.openai.com/*` | Shows the limenn bar, places the cleaned prompt and cleaned files into ChatGPT's message box, and restores placeholders in the displayed answers. |
| Host `https://claude.ai/*` | Same as above, for Claude. |
| Host `https://grok.com/*` | Same as above, for Grok. |

**Remote code:** No, I am not using remote code. (All JavaScript and WebAssembly ships in the package. The model weights are bundled data files.)

**Data usage:** tick **none** of the data categories. The extension processes the content the user types locally to transform it, but does not collect it: nothing leaves the device except the cleaned prompt, which the user sends to the chat site they chose. Feedback is not sent by the extension; it opens a pre-filled e-mail or GitHub issue that the user sends themselves.

Certify all three:
- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** https://github.com/jatlantic/Limenn/blob/main/PRIVACY.md (or a page on limenn.io with the same text)

## Notes for the reviewer

> All detection runs locally. The package is large because it bundles two ONNX models and OCR data: a multilingual PII span model (`gliner-web-q8.onnx`, Apache-2.0), a multilingual named-entity model (AFL-3.0) and Tesseract language data (Apache-2.0). Their SHA-256 hashes are listed in `models/models.lock.json` in the source repository, https://github.com/jatlantic/Limenn. The extension pages' CSP restricts `connect-src` to `'self'`, and the extension makes no network requests. `'wasm-unsafe-eval'` is required for ONNX Runtime WebAssembly.
>
> To test: after installing, the welcome page opens. Click "open the workspace", type "Write to Anna Meier, anna@example.ch, about her IBAN CH93 0076 2011 6238 5295 7" and open the side panel ("details") to see what would be sent. Sending needs a logged-in chatgpt.com, claude.ai or grok.com account; the bar on those sites shows the same cleaning without sending.

## Releasing an update

1. Raise `version` in `public/manifest.json` and `package.json`.
2. `npm run release` → `release/limenn-<version>.zip`.
3. Dashboard → limenn → Package → **Upload new package**, then **Submit for review**. Consider a staged rollout (e.g. 20 %) for larger changes.
4. Avoid adding permissions or host permissions casually: Chrome disables the extension for existing users until they approve new ones.
