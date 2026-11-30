# limenn for macOS — how it is built

The Mac app reuses the browser extension's code unchanged where possible. A thin native layer (this package) supplies
what the browser supplied, and adds the boundaries a browser would otherwise enforce.

```
limenn.app (App Sandbox, hardened runtime)
├─ native (Swift, Apple frameworks only)
│   Bridge          every message in/out of a web view; per-page permissions; sender = WebKit's view/frame/origin
│   Stores          chrome.storage: session (memory) · local (AES-GCM file, Keychain key) · native (bookmark, flags)
│   FolderService   linked folder via security-scoped bookmark → ConfinedFolder (path-confined)
│   VisionOCR       text recognition for scans
│   SchemeHandler   limenn://app/… from Contents/Resources/web only (WebRoot), strict CSP
├─ limenn pages (WKWebView, page world, no network: CSP + content-blocking rule)
│   core.html       src/background.ts — the router (the extension's service worker), hidden
│   engine.html     src/engine — models, PDF/Office reading, hidden ("offscreen document")
│   workspace / sidepanel (review, in the inspector) / options (settings) / welcome
│   ← src/host/mac-shim.ts provides chrome.* on top of the Bridge
└─ chat sites (one WKWebView each, own persistent WKWebsiteDataStore)
    src/content/main.ts in a private WKContentWorld ("limenn"), with src/host/mac-site-shim.ts:
    delivery, answer watching (text and structure), chat title, the AI's files
    (handed over as the site gives them, placeholders only; filled in by the engine, saved from the workspace); no bar,
    no vault. Traffic filtered by SiteMessages, both ways.
```

| Where | What |
| --- | --- |
| `Sources/LimennCore` | Testable security logic: `SitePolicy` (hosts, navigation, pop-ups), `WebRoot`, `SiteMessages`, `KeyValueStore`, `SealedFile`, `ConfinedFolder` |
| `Sources/Limenn` | The app: windows (SwiftUI), web views, bridge, services |
| `Tests/LimennCoreTests` | `npm run test:mac` (Swift Testing; works with the Command Line Tools alone) |
| `Resources` | `Info.plist`, `Limenn.entitlements` |
| `../scripts/build-mac.mjs` | `npm run build:mac`: web build (target `mac`), Swift release build, bundle, signing, checks |

**Adding an assistant:** add an adapter in `src/content/adapters/` and an entry in `SitePolicy.sites` (hosts, sign-in hosts, a new
fixed tab id and data-store UUID).

**Diagnostics** (off by default; started from a terminal):
`open --env LIMENN_DEBUG=1 --env LIMENN_SELFTEST=1 --env LIMENN_EPHEMERAL=1 dist-mac/limenn.app`
- `LIMENN_DEBUG=1` logs page errors to `~/Library/Containers/io.limenn.mac/Data/Library/Logs/limenn-debug.log`.
- `LIMENN_SELFTEST=1` cleans sample prompts, plus any files in `…/Data/tmp/selftest/`, through the real router and
  engine. It also checks that limenn's pages can't reach the network, and that a chat site's own JavaScript can't see
  limenn.
- `LIMENN_EPHEMERAL=1` keeps nothing on disk and uses no Keychain.

Debug builds (`swift build`) make the web views inspectable in Safari's Develop menu; release builds don't.
