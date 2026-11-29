import AppKit
import LimennCore
import UniformTypeIdentifiers
import WebKit

/// limenn's own pages. Each is a web view that can only load from the app bundle (SchemeHandler) and can't make
/// any web request: a content-rule list blocks http(s)/ws(s) below the pages' own CSP, as a second, independent layer.
enum PageKind: String, CaseIterable {
    /// The router (src/background.ts, the extension's service worker), hidden.
    case core
    /// Detection models, document reading (src/engine), hidden.
    case engine
    case workspace, review, settings, welcome

    var path: String {
        switch self {
        case .core: return "core.html"
        case .engine: return "engine.html"
        case .workspace: return "workspace.html"
        case .review: return "sidepanel.html"
        case .settings: return "options.html"
        case .welcome: return "welcome.html"
        }
    }

    var url: URL { URL(string: "limenn://app/\(path)")! }

    /// The "tab" a page stands for, where the shared code expects one (workspace and welcome were browser tabs).
    var tabID: Int? {
        switch self {
        case .workspace: return 100
        case .welcome: return 101
        case .settings: return 102
        default: return nil
        }
    }

    /// Visible pages go in the main area; hidden helpers sit underneath it.
    var inMainArea: Bool { self != .review }
}

@MainActor
final class LocalPages: NSObject {
    private unowned let model: AppModel
    private let bridge: Bridge
    private let launch: LaunchInfo
    private let scheme: SchemeHandler
    private let shim: String
    private var rules: WKContentRuleList?
    private var views: [PageKind: WKWebView] = [:]
    let webRoot: WebRoot

    init(model: AppModel, bridge: Bridge, launch: LaunchInfo) throws {
        self.model = model
        self.bridge = bridge
        self.launch = launch
        guard let web = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true),
              FileManager.default.fileExists(atPath: web.appendingPathComponent("core.html").path) else {
            throw NSError(domain: "limenn", code: 1, userInfo: [NSLocalizedDescriptionKey: "The app bundle is incomplete (web folder missing). Rebuild it with npm run build:mac."])
        }
        webRoot = WebRoot(root: web)
        scheme = SchemeHandler(root: webRoot)
        shim = try String(contentsOf: web.appendingPathComponent("mac-shim.js"), encoding: .utf8)
        super.init()
        compileRules()
    }

    /// No web requests from limenn's own pages, whatever their code does.
    private func compileRules() {
        // WebKit's content-blocker regex has no alternation (`a|b`), so one rule per scheme.
        let json = "[" + ["^https?:", "^wss?:", "^ftps?:", "^file:"]
            .map { #"{"trigger":{"url-filter":"\#($0)"},"action":{"type":"block"}}"# }
            .joined(separator: ",") + "]"
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "limenn.local.no-network", encodedContentRuleList: json) { [weak self] list, error in
            guard let self else { return }
            if let error { return AppDelegate.fatal("limenn could not set up its network block.", detail: "\(error)") }
            self.rules = list
            for v in self.views.values { v.configuration.userContentController.add(list!) }
        }
    }

    func view(_ kind: PageKind, load: Bool = false) -> WKWebView? {
        if load { self.load(kind) }
        return views[kind]
    }

    func kind(of webView: WKWebView?) -> PageKind? {
        guard let webView else { return nil }
        return views.first { $0.value === webView }?.key
    }

    var all: [(PageKind, WKWebView)] { views.map { ($0.key, $0.value) } }

    @discardableResult
    func load(_ kind: PageKind) -> WKWebView {
        if let v = views[kind] { return v }
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(scheme, forURLScheme: WebRoot.scheme)
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.preferences.isFraudulentWebsiteWarningEnabled = false
        config.preferences.inactiveSchedulingPolicy = .none
        config.suppressesIncrementalRendering = false
        let ucc = config.userContentController
        if Diagnostics.debug {
            ucc.add(Diagnostics.LogHandler(page: kind.rawValue), contentWorld: .page, name: "limennLog")
            ucc.addUserScript(WKUserScript(source: Diagnostics.consoleScript, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
        }
        ucc.addUserScript(WKUserScript(source: launch.script(role: kind.rawValue) + shim, injectionTime: .atDocumentStart,
                                       forMainFrameOnly: true, in: .page))
        ucc.addScriptMessageHandler(bridge, contentWorld: .page, name: "limenn")
        if let rules { ucc.add(rules) }

        let v = WKWebView(frame: .zero, configuration: config)
        v.navigationDelegate = self
        v.uiDelegate = self
        v.allowsBackForwardNavigationGestures = false
        v.allowsMagnification = true
        #if DEBUG
        v.isInspectable = true
        #endif
        views[kind] = v
        if kind == .workspace, Diagnostics.selfTest { Diagnostics.runSelfTest(from: v, model: model) }
        if kind.inMainArea { model.attach(v) }
        v.load(URLRequest(url: kind.url))
        return v
    }

    /// The only links limenn's pages may hand to other apps: web pages and pre-filled e-mails (feedback, license).
    static func opensExternally(_ url: URL) -> Bool {
        url.scheme == "https" || url.scheme == "mailto"
    }

    private func isOwn(_ url: URL?) -> Bool {
        url?.scheme == WebRoot.scheme && url?.host == WebRoot.host
    }
}

extension LocalPages: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if action.shouldPerformDownload { return decisionHandler(.download) }
        if isOwn(url) || url?.scheme == "about" || url?.scheme == "blob" { return decisionHandler(.allow) }
        // A link to the web (limenn.io, the license) or a feedback e-mail: hand it to the user's browser or mail app,
        // never load it in limenn. Only on a click, so a page can't open anything by itself.
        if action.navigationType == .linkActivated, let url, Self.opensExternally(url) { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    /// If a page's process crashes, start it again (state lives in the stores, not in the page).
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard let kind = kind(of: webView) else { return }
        NSLog("limenn: the %@ page stopped and is restarted", kind.rawValue)
        webView.load(URLRequest(url: kind.url))
    }
}

extension LocalPages: WKUIDelegate {
    /// target=_blank links: to the user's browser or mail app (https and mailto only), never a new limenn window.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, Self.opensExternally(url), action.navigationType == .linkActivated || action.navigationType == .other {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    /// File pickers: attaching documents in the workspace, importing the protected list in settings.
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        guard let kind = kind(of: webView), [.workspace, .settings, .review].contains(kind) else { return completionHandler(nil) }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        let done = { (r: NSApplication.ModalResponse) in completionHandler(r == .OK ? panel.urls : nil) }
        if let window = webView.window { panel.beginSheetModal(for: window, completionHandler: done) } else { panel.begin(completionHandler: done) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.runModal()
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "Cancel")
        completionHandler(a.runModal() == .alertFirstButtonReturn)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }
}

/// Exports (the protected list): saved where the user chooses.
extension LocalPages: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.begin { r in completionHandler(r == .OK ? panel.url : nil) }
    }
}
