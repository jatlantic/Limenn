import AppKit
import LimennCore
import WebKit

struct BridgeError: Error, CustomStringConvertible {
    let description: String
    init(_ d: String) { description = d }
}

/// The one way into the native side from any page, and between pages. Two handlers:
/// - `limenn` (limenn's own pages): chrome.* operations, each allowed only for the pages that need it,
/// - `limennSite` (limenn's script inside a chat site): answer updates only, checked by SiteMessages.inbound.
/// Who sent a message is decided here from the web view and frame WebKit reports, never from the message itself.
@MainActor
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    private unowned let model: AppModel
    /// The largest message a limenn page may send (attachments travel base64-encoded).
    static let maxLocalMessage = 300 * 1024 * 1024

    init(model: AppModel) {
        self.model = model
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let webView = message.webView, let body = message.body as? String else {
            return replyHandler(nil, "Not allowed")
        }
        Task { @MainActor in
            do {
                let value: Any?
                if message.name == "limenn", let kind = model.pages.kind(of: webView), isOwnOrigin(message.frameInfo) {
                    guard body.utf8.count <= Self.maxLocalMessage else { throw BridgeError("Message too large") }
                    value = try await local(kind, webView, body)
                } else if message.name == "limennSite", let site = model.sites.site(of: webView),
                          message.world.name == ChatSites.world.name,
                          let url = webView.url, site.owns(url), message.frameInfo.securityOrigin.host == url.host {
                    value = try await fromSite(site, url, body)
                } else {
                    throw BridgeError("Not allowed")
                }
                replyHandler(Self.encode(value), nil)
            } catch {
                let text = (error as? BridgeError)?.description ?? "\(error)"
                if Diagnostics.debug, !text.contains("Receiving end") { Diagnostics.log("bridge \(message.name): \(body.prefix(120)) → \(text)") }
                replyHandler(nil, text)
            }
        }
    }

    private func isOwnOrigin(_ frame: WKFrameInfo) -> Bool {
        frame.securityOrigin.protocol == WebRoot.scheme && frame.securityOrigin.host == WebRoot.host
    }

    /// Replies are JSON strings (or nothing).
    private static func encode(_ value: Any?) -> String? {
        guard let value, !(value is NSNull) else { return nil }
        if let s = value as? RawJSON { return s.json }
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: limenn's own pages

    private func local(_ kind: PageKind, _ webView: WKWebView, _ body: String) async throws -> Any? {
        guard let req = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any], let op = req["op"] as? String else {
            throw BridgeError("Malformed request")
        }
        guard Self.allowed(op, for: kind) else { throw BridgeError("\(op) is not available to the \(kind.rawValue) page") }
        let s = model.stores!
        switch op {
        case "storage.get":
            return try store(req, s).get(req["keys"] as? [String])
        case "storage.set":
            guard let items = req["items"] as? [String: String] else { throw BridgeError("Malformed request") }
            changed(req, try store(req, s).set(items))
            return nil
        case "storage.remove":
            changed(req, try store(req, s).remove(req["keys"] as? [String] ?? []))
            return nil
        case "storage.clear":
            changed(req, try store(req, s).clear())
            return nil
        case "runtime.send":
            guard let msg = req["msg"] as? String else { throw BridgeError("Malformed request") }
            return try await broadcast(msg, sender: sender(for: kind, webView), excluding: webView)
        case "runtime.contexts":
            return contexts(types: req["types"] as? [String] ?? [], urls: req["urls"] as? [String] ?? [])
        case "offscreen.create":
            model.pages.load(.engine)
            return nil
        case "tabs.create":
            return try tabCreate(url: req["url"] as? String, active: req["active"] as? Bool ?? true)
        case "tabs.get":
            return try tab(id: req["id"] as? Int)
        case "tabs.update":
            return try tabUpdate(id: req["id"] as? Int, url: req["url"] as? String, active: req["active"] as? Bool)
        case "tabs.query":
            return tabQuery(urls: req["url"] as? [String], active: req["active"] as? Bool)
        case "tabs.send":
            guard let id = req["id"] as? Int, let msg = req["msg"] as? String else { throw BridgeError("Malformed request") }
            guard let site = SitePolicy.site(tabID: id) else { throw BridgeError("Could not establish connection. Receiving end does not exist.") }
            return try await model.sites.send(site, json: msg).map(RawJSON.init)
        case "ui.show":
            switch req["page"] as? String {
            case "settings": model.show(.settings)
            case "review": model.showReview = true
            case "workspace": model.show(.workspace)
            default: throw BridgeError("Unknown page")
            }
            return nil
        case "ui.focus":
            NSApp.activate(ignoringOtherApps: true)
            return nil
        case "fs.pick": return try await model.folder.pick()
        case "fs.status": return model.folder.status()
        case "fs.unlink":
            model.folder.unlink()
            return nil
        case "fs.list", "fs.read", "fs.readCache", "fs.writeCache", "fs.removeCache", "fs.writePrepared", "fs.removePrepared":
            return try await model.folder.run(op, req)
        case "ocr":
            guard let b64 = req["image"] as? String, let data = Data(base64Encoded: b64) else { throw BridgeError("Malformed request") }
            return try await VisionOCR.recognize(data)
        default:
            throw BridgeError("Unknown operation \(op)")
        }
    }

    /// Least privilege per page: e.g. only the engine reads the linked folder, only the router drives chat sites.
    static func allowed(_ op: String, for kind: PageKind) -> Bool {
        if op.hasPrefix("storage.") || op == "runtime.send" || op.hasPrefix("ui.") { return true }
        switch kind {
        case .core: return op.hasPrefix("tabs.") || op == "runtime.contexts" || op == "offscreen.create"
        case .review: return op.hasPrefix("tabs.") || ["fs.pick", "fs.unlink", "fs.status"].contains(op)
        case .engine: return op == "ocr" || (op.hasPrefix("fs.") && op != "fs.pick" && op != "fs.unlink")
        case .workspace, .settings, .welcome: return false
        }
    }

    private func store(_ req: [String: Any], _ s: Stores) throws -> KeyValueStore {
        switch req["area"] as? String {
        case "local": return s.local
        case "session": return s.session
        default: throw BridgeError("Unknown storage area")
        }
    }

    /// chrome.storage.onChanged, in every limenn page (never in a chat site).
    private func changed(_ req: [String: Any], _ changes: [String: StorageChange]) {
        guard !changes.isEmpty, let area = req["area"] as? String else { return }
        var obj: [String: [String: String]] = [:]
        for (k, c) in changes {
            var e: [String: String] = [:]
            e["oldValue"] = c.oldValue
            e["newValue"] = c.newValue
            obj[k] = e
        }
        guard let json = Self.encode(obj) else { return }
        for (_, v) in model.pages.all {
            v.callAsyncJavaScript("globalThis.__limennNative?.storageChanged(a, c)", arguments: ["a": area, "c": json], in: nil, in: .page) { _ in }
        }
    }

    private func sender(for kind: PageKind, _ webView: WKWebView) -> [String: Any] {
        var s: [String: Any] = ["id": "limenn", "url": kind.url.absoluteString]
        if kind == .workspace || kind == .welcome, let id = kind.tabID { s["tab"] = ["id": id, "url": kind.url.absoluteString, "windowId": 1] }
        return s
    }

    /// chrome.runtime.sendMessage: to all other limenn pages; the first one that answers wins.
    private func broadcast(_ msg: String, sender: [String: Any], excluding: WKWebView?) async throws -> Any? {
        let targets = model.pages.all.map(\.1).filter { $0 !== excluding }
        guard let senderJSON = Self.encode(sender) else { return nil }
        let first = FirstAnswer(count: targets.count)
        let answer: String? = await withCheckedContinuation { cont in
            first.continuation = cont
            if targets.isEmpty { return first.finish(nil) }
            for v in targets {
                v.callAsyncJavaScript("return globalThis.__limennNative ? await globalThis.__limennNative.dispatch(m, s) : null",
                                      arguments: ["m": msg, "s": senderJSON], in: nil, in: .page) { result in
                    first.offer(try? result.get() as? String)
                }
            }
        }
        guard let answer else { throw BridgeError("Could not establish connection. Receiving end does not exist.") }
        return RawJSON(json: answer)
    }

    private func contexts(types: [String], urls: [String]) -> [[String: Any]] {
        var out: [[String: Any]] = []
        if types.contains("OFFSCREEN_DOCUMENT"), model.pages.view(.engine) != nil { out.append(["contextType": "OFFSCREEN_DOCUMENT"]) }
        if types.contains("TAB") {
            for (kind, _) in model.pages.all where kind.tabID != nil && (urls.isEmpty || urls.contains(kind.url.absoluteString)) {
                out.append(["contextType": "TAB", "tabId": kind.tabID!, "documentUrl": kind.url.absoluteString])
            }
        }
        return out
    }

    // MARK: tabs (chat sites, plus limenn's visible pages)

    private func localTab(_ kind: PageKind) -> [String: Any] {
        ["id": kind.tabID ?? -1, "url": kind.url.absoluteString, "status": "complete", "windowId": 1, "active": model.pane == pane(kind)]
    }

    private func pane(_ kind: PageKind) -> Pane? {
        switch kind {
        case .workspace: return .workspace
        case .settings: return .settings
        case .welcome: return .welcome
        default: return nil
        }
    }

    private func localKind(_ url: URL) -> PageKind? {
        PageKind.allCases.first { $0.tabID != nil && $0.url.path == url.path && url.scheme == WebRoot.scheme }
    }

    private func tabCreate(url s: String?, active: Bool) throws -> Any? {
        guard let s, let url = URL(string: s) else { throw BridgeError("Invalid URL") }
        if let kind = localKind(url), let p = pane(kind) {
            model.show(p)
            return localTab(kind)
        }
        guard let site = SitePolicy.site(for: url) else { throw BridgeError("limenn only opens its chat sites.") }
        // A new view starts on the site's new-chat page; an existing one (or another address) is navigated.
        if model.sites.existingView(for: site.id) != nil || url != site.newChatURL { try model.sites.navigate(site, to: url) }
        else { _ = model.sites.view(for: site.id, load: true) }
        if active { model.show(.site(site.id)) }
        return model.sites.tabJSON(site)
    }

    private func tab(id: Int?) throws -> Any? {
        guard let id else { throw BridgeError("No tab id") }
        if let site = SitePolicy.site(tabID: id), let t = model.sites.tabJSON(site) { return t }
        if let kind = PageKind.allCases.first(where: { $0.tabID == id }) { return localTab(kind) }
        throw BridgeError("No tab with id: \(id).")
    }

    private func tabUpdate(id: Int?, url s: String?, active: Bool?) throws -> Any? {
        guard let id else { throw BridgeError("No tab id") }
        if let kind = PageKind.allCases.first(where: { $0.tabID == id }), let p = pane(kind) {
            if active == true { model.show(p) }
            return localTab(kind)
        }
        guard let site = SitePolicy.site(tabID: id), model.sites.existingView(for: site.id) != nil else { throw BridgeError("No tab with id: \(id).") }
        if let s, let url = URL(string: s) { try model.sites.navigate(site, to: url) }
        if active == true { model.show(.site(site.id)) }
        return model.sites.tabJSON(site)
    }

    private func tabQuery(urls: [String]?, active: Bool?) -> [[String: Any]] {
        var all: [[String: Any]] = SitePolicy.sites.compactMap { model.sites.tabJSON($0) }
        all += PageKind.allCases.filter { $0.tabID != nil && model.pages.view($0) != nil }.map(localTab)
        return all.filter { t in
            if active == true, t["active"] as? Bool != true { return false }
            guard let urls, !urls.isEmpty else { return true }
            let u = t["url"] as? String ?? ""
            return urls.contains { p in p.hasSuffix("*") ? u.hasPrefix(String(p.dropLast())) : u == p }
        }
    }

    // MARK: chat sites

    private func fromSite(_ site: ChatSite, _ url: URL, _ body: String) async throws -> Any? {
        let msg = try SiteMessages.inbound(body)
        let sender: [String: Any] = ["id": "limenn", "url": url.absoluteString, "tab": ["id": site.tabID, "url": url.absoluteString, "windowId": 1]]
        return try? await broadcast(msg, sender: sender, excluding: nil)
    }
}

/// A JSON string passed through as is (not encoded a second time).
struct RawJSON {
    let json: String
}

/// Resolves with the first non-empty answer, or with nil once every target answered nothing.
@MainActor
private final class FirstAnswer {
    var continuation: CheckedContinuation<String?, Never>?
    private var pending: Int

    init(count: Int) {
        pending = count
    }

    func offer(_ answer: String?) {
        pending -= 1
        if let answer { finish(answer) } else if pending <= 0 { finish(nil) }
    }

    func finish(_ answer: String?) {
        continuation?.resume(returning: answer)
        continuation = nil
    }
}
