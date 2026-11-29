import AppKit
import Foundation
import LimennCore
import WebKit

/// Opt-in diagnostics, off unless limenn is started from a terminal with an environment variable:
///   LIMENN_DEBUG=1     page errors and warnings go to the macOS log (Console.app, process "Limenn")
///   LIMENN_SELFTEST=1  cleans a sample prompt through the real router and engine once, and logs what came out
/// Nothing is ever sent anywhere; the log stays on this Mac.
@MainActor
enum Diagnostics {
    static let debug = ProcessInfo.processInfo.environment["LIMENN_DEBUG"] == "1"
    static let selfTest = ProcessInfo.processInfo.environment["LIMENN_SELFTEST"] == "1"

    /// Also appended to ~/Library/Containers/io.limenn.mac/Data/Library/Logs/limenn-debug.log (debug mode only).
    static func log(_ text: String) {
        NSLog("%@", text)
        guard debug || selfTest,
              let dir = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first?.appendingPathComponent("Logs") else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("limenn-debug.log")
        let line = Data("\(Date()) \(text)\n".utf8)
        if let h = try? FileHandle(forWritingTo: file) {
            h.seekToEndOfFile()
            h.write(line)
            try? h.close()
        } else {
            try? line.write(to: file)
        }
    }

    /// Injected before the shim when LIMENN_DEBUG is set: forwards errors through the `limennLog` handler.
    static let consoleScript = """
    (() => {
      const h = globalThis.webkit?.messageHandlers?.limennLog;
      if (!h) return;
      const send = (level, args) => { try { h.postMessage(level + ' ' + args.map((a) => a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a)).join(' ').slice(0, 2000)); } catch {} };
      for (const level of ['error', 'warn']) { const orig = console[level]; console[level] = (...a) => { send(level, a); orig.apply(console, a); }; }
      addEventListener('error', (e) => send('uncaught', [e.message + ' @ ' + e.filename + ':' + e.lineno]));
      addEventListener('unhandledrejection', (e) => send('unhandled', [e.reason]));
    })();

    """

    final class LogHandler: NSObject, WKScriptMessageHandler {
        let page: String
        init(page: String) { self.page = page }
        func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
            Diagnostics.log("[\(page)] \(message.body)")
        }
    }

    /// Files put in the app's temporary folder (…/Containers/io.limenn.mac/Data/tmp/selftest/) are cleaned as attachments.
    static func selfTestFiles() -> [[String: String]] {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("selftest")
        let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        return names.sorted().compactMap { n in
            guard let d = try? Data(contentsOf: dir.appendingPathComponent(n)) else { return nil }
            return ["name": n, "mime": "application/octet-stream", "data": d.base64EncodedString()]
        }
    }

    /// Opens ChatGPT in its view and checks that limenn's script there answers (nothing is sent to the site).
    static func siteCheck(_ model: AppModel) async {
        guard let site = SitePolicy.site(id: "chatgpt") else { return }
        log("sitecheck: opening \(site.newChatURL)")
        let v = model.sites.view(for: site.id, load: true)
        for i in 1...40 {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if i % 4 == 1 { log("sitecheck \(i): url=\(v?.url?.absoluteString ?? "-") loading=\(v?.isLoading ?? false) title=\(v?.title ?? "")") }
            do {
                let r = try await model.sites.send(site, json: #"{"type":"limenn:ping"}"#)
                let page = try await model.sites.existingView(for: site.id)?.evaluateJavaScript("typeof window.chrome?.runtime?.sendMessage + '/' + typeof window.__limennSiteDispatch + '/' + typeof window.webkit?.messageHandlers?.limennSite")
                log("sitecheck chatgpt ping (try \(i)): \(r ?? "nil"); seen from the page's own JavaScript: \(page ?? "?")")
                let leak = try? await model.sites.send(site, json: #"{"type":"limenn:vault-changed"}"#)
                log("sitecheck: a message type outside the allowlist was \(leak == nil ? "refused" : "DELIVERED")")
                return
            } catch {
                if i % 5 == 0 { log("sitecheck try \(i): \(error)") }
            }
        }
    }

    static func runSelfTest(from page: WKWebView, model: AppModel) {
        let files = selfTestFiles()
        let js = """
        const net = await fetch('https://example.com/').then((r) => 'REACHED (' + r.status + ')', (e) => 'blocked (' + e.message + ')');
        const img = await new Promise((res) => { const i = new Image(); i.onload = () => res('REACHED'); i.onerror = () => res('blocked'); i.src = 'https://example.com/x.png'; });
        const s = (await chrome.storage.local.get('limenn.settings'))['limenn.settings'] ?? {};
        await chrome.storage.local.set({ 'limenn.settings': { ...s, nextGen: 'all' } });
        const t0 = performance.now();
        const r = await chrome.runtime.sendMessage({ type: 'limenn:clean', input: { prompt: 'Draft an email to Maria Keller (maria.keller@bluewin.ch, +41 79 123 45 67) about her settlement of CHF 48,000. IBAN CH93 0076 2011 6238 5295 7.', files: [] } });
        const job = r?.job;
        const t1 = performance.now();
        const r2 = await chrome.runtime.sendMessage({ type: 'limenn:clean', input: { prompt: 'hi, i am anna brunner and my brother lukas lives in winterthur', files: [] } });
        const t2 = performance.now();
        const r3 = files.length ? await chrome.runtime.sendMessage({ type: 'limenn:clean', input: { prompt: '', files } }) : null;
        const docs = (r3?.job?.items ?? []).map((i) => ({ name: i.name, meta: i.meta, steps: i.steps.extract, warnings: i.warnings, clean: i.clean.slice(0, 400) }));
        return JSON.stringify({ network: { fetch: net, image: img }, docs, ok: r?.ok, error: r?.error ?? job?.error, ms: Math.round(t1 - t0), clean: job?.items?.[0]?.clean, steps: job?.items?.[0]?.steps,
          docsMs: Math.round(performance.now() - t2), lowercase: { ms: Math.round(t2 - t1), clean: r2?.job?.items?.[0]?.clean, error: r2?.job?.error } });
        """
        Task { @MainActor in
            log("selftest: waiting for the router")
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            for attempt in 1...40 {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                log("selftest attempt \(attempt): page loading=\(page.isLoading)")
                do {
                    let r = try await page.callAsyncJavaScript(js, arguments: ["files": files], in: nil, contentWorld: .page)
                    Diagnostics.log("selftest (attempt \(attempt)): \(r ?? "nil")")
                    await siteCheck(model)
                    return
                } catch {
                    Diagnostics.log("selftest attempt \(attempt) failed: \(error)")
                }
            }
        }
    }
}
