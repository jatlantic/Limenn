<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.png">
    <img src="docs/assets/logo-light.png" alt="limenn" width="320">
  </picture>
</p>

<p align="center"><b>Use ChatGPT, Claude and Grok without giving away personal data.</b><br>
limenn replaces names, numbers and other personal details with placeholders <i>before</i> anything leaves your computer,<br>and puts the real values back into the answer.</p>

<p align="center">
  <img src="docs/assets/demo.gif" alt="limenn workspace: a prompt with a name, e-mail, date and amount is cleaned on the device, ChatGPT only sees placeholders, and the answer comes back with the real values" width="820">
</p>

```
You write:     Draft an email to Maria Keller (maria.keller@bluewin.ch) about her settlement of CHF 48,000.
ChatGPT sees:  Draft an email to [PERSON-1] ([EMAIL-1]) about her settlement of [FINANCIAL-1].
You read:      Dear Maria Keller, … your settlement of CHF 48,000 …        ← filled in on your computer
```

## Install

Pick the one you use. Each takes a few minutes, and none needs an account.

| You use | Do this | Time |
|---|---|---|
| Chrome, Edge, Brave or Arc | [A. Browser extension](#a-chrome-edge-brave-arc) | 2 min |
| Firefox | [B. Firefox add-on](#b-firefox) | 2 min |
| A Mac (Apple silicon) | [C. Mac app](#c-mac-app-build-it-yourself) | 10 min |

### A. Chrome, Edge, Brave, Arc

1. Download **[limenn-chrome.zip](../../releases/latest/download/limenn-chrome.zip)**.
2. Double-click the zip to unpack it. You get a folder called `limenn-chrome`.
3. Open the **Extensions** page. Either:
   - click the **⋮** menu at the top right of Chrome → **Extensions** → **Manage Extensions**, or
   - type `chrome://extensions` in the address bar and press Enter (in Edge: `edge://extensions`).
4. On the Extensions page, turn on **Developer mode** with the switch at the top right. It is off by default, and step 5 only works once it is on.

   <img src="docs/assets/install-1-devmode.png" width="640" alt="chrome://extensions with the Developer mode switch at the top right">

5. Three buttons appear at the top left. Click **Load unpacked** and choose the `limenn-chrome` folder (the one that contains `manifest.json`).

   <img src="docs/assets/install-2-load-unpacked.png" width="640" alt="The Load unpacked button at the top left">

6. limenn now shows up in the list:

   <img src="docs/assets/install-3-loaded.png" width="640" alt="limenn listed on chrome://extensions">

7. A welcome page opens. Click the puzzle-piece icon in the toolbar and pin **limenn**.

Done. Keep the `limenn-chrome` folder: if you delete or move it, the browser removes limenn.

**To update:** delete the old `limenn-chrome` folder, unpack the new zip in the same place so the folder has the same name and location, then click the ↻ reload icon on limenn's card in `chrome://extensions`. Keeping the same folder keeps your protected and allowed lists.

### B. Firefox

1. Download **[limenn-firefox.zip](../../releases/latest/download/limenn-firefox.zip)** and double-click it to unpack it.
2. In the address bar, open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and choose the file `manifest.json` inside the unpacked folder.
4. A welcome page opens. limenn lives in the sidebar (toolbar button, or **View → Sidebar**).

Firefox removes add-ons loaded this way when it quits, so repeat step 2–3 after a restart. (Firefox Developer Edition, Nightly and ESR can keep it: set `xpinstall.signatures.required` to `false` in `about:config`.)

### C. Mac app (build it yourself)

There is no download yet, so you build it on your Mac once. You need macOS 14 or later on Apple silicon.

1. **Install the tools** (once). Open **Terminal** and run:
   ```bash
   xcode-select --install
   ```
   Then install **Node.js 22 (LTS)** from [nodejs.org](https://nodejs.org).
2. **Download and build limenn:**
   ```bash
   git clone https://github.com/jatlantic/Limenn.git
   cd Limenn
   npm install
   npm run build:mac
   ```
   The first build downloads the detection models (about 500 MB, checked against fixed hashes), so it takes a few minutes.
3. **Open it:**
   ```bash
   open dist-mac/limenn.app
   ```
   To keep it, drag `dist-mac/limenn.app` into your **Applications** folder.
4. **When macOS asks** whether limenn may use its key in your Keychain, enter your password and choose **Always Allow**. (If limenn shows "Opening limenn's encrypted storage…" for long, the prompt may be hidden behind other windows.)
5. In the sidebar, open **Claude**, **ChatGPT** or **Grok** and sign in once. Use e-mail, Apple or Microsoft; "Sign in with Google" often refuses app windows. Then write in the **Workspace**.

To update later: `cd Limenn && git pull && npm install && npm run build:mac`.

### Something went wrong?

| Problem | Fix |
|---|---|
| "Manifest file is missing" | You downloaded *Source code (zip)*. Use `limenn-chrome.zip` / `limenn-firefox.zip` instead, and choose the folder that directly contains `manifest.json`. |
| limenn disappeared from the browser | The unpacked folder was moved or deleted. Unpack it again and repeat **Load unpacked**. |
| Mac app asks for Keychain access after every build | Expected with a self-built app: its signature changes each build. Choose **Always Allow**, or see *Stable signature* under [Mac app](#mac-app). |
| `npm: command not found` | Node.js isn't installed. Install it from [nodejs.org](https://nodejs.org) and open a new Terminal window. |

<details>
<summary><b>For developers: build the browser extensions from source</b></summary>

Needs Node.js 20.19+ or 22.12+.

```bash
git clone https://github.com/jatlantic/Limenn.git && cd Limenn
npm install
npm run build              # Chrome → dist/
npm run build:firefox      # Firefox → dist-firefox/
npm run build:firefox-lite # Firefox without the second detector (fits Mozilla's 200 MB signing limit) → dist-firefox-lite/
npm test                   # test suite
```
Load the output folder as in A or B. The first build downloads every model, including the optional second detector (`gliner-web-q8.onnx`, about 350 MB, from the [models-v1 release](../../releases/tag/models-v1)), and checks its hash. To use your own copy, set `LIMENN_WEB_MODEL_URL` to a URL or path: `LIMENN_WEB_MODEL_URL=/path/to/gliner-web-q8.onnx npm run build`.
</details>

**Firefox differences.** limenn opens in Firefox's sidebar instead of a side panel. The *document vault* (linking a folder of prepared documents) needs a folder picker Firefox doesn't have, so it's hidden there; you can still attach files by hand.

## Use it

| | |
|---|---|
| **workspace**: limenn's own tab, and the most private way to use it. Write, pick ChatGPT, Claude or Grok, and read the answer with your data restored. Answers keep their lists, headings and tables. Switch assistants mid-conversation, copy answers with one click, and find this session's chats in the left sidebar (deleted when the browser closes). | <img src="docs/assets/workspace.png" width="420" alt="workspace"> |
| **limenn bar**: appears at the top of chatgpt.com, claude.ai and grok.com. Type there instead of the site's own box and press **Send safely**. Drag it by its dots, click the `[−]` logo to minimize it. Files the AI makes are listed under **Outputs** (and under the answer in the workspace): **Rehydrate** saves a copy named `… (limenn)` with your real data (Word, Excel, PowerPoint and PDF, with the layout kept). | <img src="docs/assets/bar.png" width="420" alt="limenn bar on claude.ai with an output file to rehydrate"> |
| **side panel**: click the toolbar icon to see what was found and exactly what the AI received, and to link a **document folder**. PDFs, Word, Excel, PowerPoint, e-mails and scans are prepared ahead of time, so attaching them is instant. | <img src="docs/assets/sidepanel.png" width="260" alt="side panel"> |

**Three protection modes**, the same switch in the bar and the workspace:

| 🔓 Off | 🔒 Protect (default) | 🛡 Protect + review |
|---|---|---|
| Sent unchanged; everything turns red | Cleaned and sent right away | Cleaned, then shown to you before it is sent |

**Your own protected list.** Click any word in your message, in *what ChatGPT saw* or in the side panel, and limenn replaces it from then on, in every message and file. Grow the selection with ‹ › to protect a whole phrase. For IDs it offers the value's shape instead: click `EMP-20431` and choose *everything shaped like* `EMP-#####` (`#` digit, `A` letter, `*` any characters inside a word, e.g. `*@acme.ch`). Manage the list, try it on a text, and export or import it under **Settings**. It is stored only in this browser.

Change the mode at any time with the switch in the bar, the side panel or the workspace (Off · Protect · Protect + review).

## Mac app

limenn also runs as a native Mac app (macOS 14 or later, Apple silicon). It has the same detection and the same workspace, with three differences:

- **You only ever type in limenn's own window.** Each assistant runs inside the app with its own sign-in. Its page receives only the cleaned message, and answers are restored in the workspace. Unlike the browser bar, the chat site can't read your keystrokes or the restored values.
- **Encrypted at rest.** Settings, your protected list and the document-vault state are stored with AES-256-GCM. The key is kept in your macOS Keychain.
- **Scans are read with Apple's own text recognition** (Vision), on your Mac.

Files the AI makes are listed under its answer in the workspace. **Rehydrate** asks where to save the copy with your real data. The chat page only hands over the AI's file, and the real values are filled in by limenn itself.

To install it, follow [C. Mac app](#c-mac-app-build-it-yourself) above. The Details panel (toolbar button, ⌥⌘R) is the extension's side panel.

**Stable signature (optional).** A self-built app gets a new signature with every build, so macOS asks for Keychain access again after each rebuild. To stop that, create a code-signing certificate once (Keychain Access → Certificate Assistant → Create a Certificate, type *Code Signing*) and build with `LIMENN_SIGN_IDENTITY="<its name>" npm run build:mac`.

`npm run test:mac` runs the native security tests. How the app is put together: [mac/README.md](mac/README.md).

## What stays on your computer

- **Everything that is personal.** Your text, your files and the list of which placeholder stands for what. Detection, document reading and text recognition for scans all run locally, and every model ships inside the extension.
- **No servers, accounts, analytics or telemetry.** limenn makes no network requests of its own. The AI receives only the cleaned text, through your own account.
- **The details:** [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md). The short version: detection is very good but not perfect, so check *what ChatGPT saw* before sending anything highly sensitive.

## Feedback

In the app: **Settings → Feedback** (or *feedback* at the bottom of the workspace). It opens a pre-filled e-mail or GitHub issue, and you send it yourself, since limenn never sends anything on its own. Or write directly to [julius@limenn.io](mailto:julius@limenn.io) or [open an issue](../../issues/new). Please describe personal data instead of pasting it.

## License

**limenn is free for noncommercial use only**, under the [PolyForm Noncommercial License 1.0.0](LICENSE).

| Free | Needs a commercial license |
|---|---|
| Personal use, study and hobby projects, research, education, non-profits, public institutions | Any use at or for a business: companies, law and medical practices, freelance and client work, also on a trial basis |

Using limenn commercially without a license is not permitted. For a commercial license, e-mail [julius@limenn.io](mailto:julius@limenn.io?subject=limenn%20commercial%20license).

### Models and other third-party parts

The download contains AI models made by others. They are **not** covered by limenn's license: each keeps its own open license, and the noncommercial restriction does not apply to them. By installing limenn you also accept these licenses. Their full texts ship in the download (`licenses/`, [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

| Model | What it does | Made by (source) | License | Changed by limenn? |
|---|---|---|---|---|
| `gliner-web-q8.onnx` | finds personal data | Urchade Zaratiana, [urchade/gliner_multi_pii-v1](https://huggingface.co/urchade/gliner_multi_pii-v1) | [Apache 2.0](licenses/Apache-2.0.txt) | Yes: exported to ONNX and compressed to 8 bits. Weights otherwise unchanged. Hosted in the [models-v1 release](../../releases/tag/models-v1). |
| GLiNER tokenizer | splits text for the model above | [onnx-community/gliner_multi_pii-v1](https://huggingface.co/onnx-community/gliner_multi_pii-v1) | [Apache 2.0](licenses/Apache-2.0.txt), from the original model | No |
| `distilbert-base-multilingual-cased-ner-hrl` | finds names, places, organisations | David Adelani, [Davlan/distilbert-base-multilingual-cased-ner-hrl](https://huggingface.co/Davlan/distilbert-base-multilingual-cased-ner-hrl), ONNX version by [Xenova](https://huggingface.co/Xenova/distilbert-base-multilingual-cased-ner-hrl) | [Academic Free License 3.0](licenses/AFL-3.0.txt) | No |
| `tessdata_best` (eng, deu, fra, ita) | reads text in scans and images | Google and the Tesseract contributors, [tesseract-ocr/tessdata_best](https://github.com/tesseract-ocr/tessdata_best) | [Apache 2.0](licenses/Apache-2.0.txt) | No |

Libraries (transformers.js, ONNX Runtime Web, pdf.js, tesseract.js, JSZip) and fonts (Inter Tight, JetBrains Mono) are listed with their licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The models come from their authors **as is, without warranty**, as their licenses state (Apache 2.0 §7–8, AFL 3.0 §7–8). limenn adds no warranty for them. The model authors, OpenAI, Anthropic and xAI are not affiliated with limenn and do not endorse it.

## No warranty

limenn is provided **as is, without any warranty and without liability**, as far as the law allows ([LICENSE](LICENSE), section *No Liability*). Detection is not perfect, and you remain responsible for what you send to an AI service and for your own legal and professional duties. Read the [DISCLAIMER](DISCLAIMER.md) before you rely on limenn for confidential information.
