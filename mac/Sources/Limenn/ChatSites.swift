import AppKit
import LimennCore
import WebKit

/// One web view per chat site, with its own persistent sign-in (cookie store) kept apart from the other sites.
/// limenn's script runs there in a private content world: the site's JavaScript can't see it, its message
/// handler, or anything it holds, and it only ever gets the cleaned message (SiteMessages.outbound).
@MainActor
final class ChatSites: NSObject {
    /// WebKit's own Safari-like user agent suffix, so sites treat the view as the browser it is.
    static let applicationName = "Version/26.0 Safari/605.1.15"
    static let world = WKContentWorld.world(name: "limenn")

    private unowned let model: AppModel
    private let bridge: Bridge
    private let script: String
    private var views: [String: WKWebView] = [:]
    private var loading: [String: Bool] = [:]
    private var popups: [NSWindow] = []
    /// Sign-in pop-ups, by the site that opened them.
    private var popupOwner: [ObjectIdentifier: String] = [:]

    init(model: AppModel, bridge: Bridge, launch: LaunchInfo) throws {
        self.model = model
        self.bridge = bridge
        guard let web = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true) else { throw CocoaError(.fileNoSuchFile) }
        let siteShim = try String(contentsOf: web.appendingPathComponent("mac-site-shim.js"), encoding: .utf8)
        let content = try String(contentsOf: web.appendingPathComponent("content.js"), encoding: .utf8)
        script = launch.script(role: "site") + siteShim + "\n" + content
        super.init()
    }

    func existingView(for id: String) -> WKWebView? { views[id] }

    private func popupSite(_ webView: WKWebView) -> ChatSite? {
        popupOwner[ObjectIdentifier(webView)].flatMap(SitePolicy.site(id:))
    }

    func site(of webView: WKWebView?) -> ChatSite? {
        guard let webView, let id = views.first(where: { $0.value === webView })?.key else { return nil }
        return SitePolicy.site(id: id)
    }

    /// The site's view, created (and its new-chat page loaded) on first use.
    func view(for id: String, load: Bool) -> WKWebView? {
        if let v = views[id] { return v }
        guard let site = SitePolicy.site(id: id), load else { return nil }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: site.dataStoreID)
        config.applicationNameForUserAgent = Self.applicationName
        config.preferences.javaScriptCanOpenWindowsAutomatically = true // sign-in pop-ups (checked in createWebViewWith)
        config.preferences.isFraudulentWebsiteWarningEnabled = false // no Safe Browsing lookups: only allowlisted sites load anyway
        // Keep running while out of sight: uploads finish and answers stream in without showing the page.
        config.preferences.inactiveSchedulingPolicy = .none
        let ucc = config.userContentController
        if Diagnostics.debug {
            ucc.add(Diagnostics.LogHandler(page: site.id), contentWorld: Self.world, name: "limennLog")
            ucc.addUserScript(WKUserScript(source: Diagnostics.consoleScript, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
        }
        ucc.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: Self.world))
        ucc.addScriptMessageHandler(bridge, contentWorld: Self.world, name: "limennSite")

        let v = WKWebView(frame: .zero, configuration: config)
        v.navigationDelegate = self
        v.uiDelegate = self
        v.allowsBackForwardNavigationGestures = true
        #if DEBUG
        v.isInspectable = true
        #endif
        views[id] = v
        model.attach(v)
        v.load(URLRequest(url: site.newChatURL))
        return v
    }

    // ---------- the "tabs" the shared router works with ----------

    func tabJSON(_ site: ChatSite) -> [String: Any]? {
        guard let v = views[site.id] else { return nil }
        return [
            "id": site.tabID,
            "url": v.url?.absoluteString ?? site.newChatURL.absoluteString,
            "status": (loading[site.id] ?? v.isLoading) ? "loading" : "complete",
            "windowId": 1,
            "active": model.pane == .site(site.id),
            "title": v.title ?? site.label,
        ]
    }

    func navigate(_ site: ChatSite, to url: URL) throws {
        guard site.owns(url), let v = view(for: site.id, load: true) else { throw BridgeError("That address doesn't belong to \(site.label).") }
        loading[site.id] = true
        v.load(URLRequest(url: url))
    }

    /// Hand a message to limenn's script in the site (only what SiteMessages lets through).
    func send(_ site: ChatSite, json: String) async throws -> String? {
        let filtered = try SiteMessages.outbound(json)
        guard let v = views[site.id] else { throw BridgeError("Could not establish connection. Receiving end does not exist.") }
        let before = v.url
        do {
            let r = try await v.callAsyncJavaScript(
                "if (typeof globalThis.__limennSiteDispatch !== 'function') throw new Error('Receiving end does not exist.'); return await globalThis.__limennSiteDispatch(m);",
                arguments: ["m": filtered], in: nil, contentWorld: Self.world)
            return try SiteMessages.reply(to: filtered, r as? String)
        } catch let e as SiteMessages.Rejected {
            throw BridgeError(e.description)
        } catch {
            let text = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
            if text.contains("Receiving end") { throw BridgeError("Could not establish connection. Receiving end does not exist.") }
            // The page navigated away mid-call (Grok reloads once a new chat gets its own URL): the channel closed.
            if v.url != before || v.isLoading { throw BridgeError("The message channel closed before a response was received.") }
            throw BridgeError(text)
        }
    }
}

extension ChatSites: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let site = site(of: webView) ?? popupSite(webView), let url = action.request.url else { return decisionHandler(.cancel) }
        if action.shouldPerformDownload { return decisionHandler(.cancel) } // nothing is downloaded through limenn
        let mainFrame = action.targetFrame?.isMainFrame ?? true
        switch SitePolicy.decide(url, site: site, mainFrame: mainFrame, userClicked: action.navigationType == .linkActivated) {
        case .allow: decisionHandler(.allow)
        case .openExternally:
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        case .cancel: decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if let s = site(of: webView) { loading[s.id] = true }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let s = site(of: webView) { loading[s.id] = false }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if let s = site(of: webView) { loading[s.id] = false }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if let s = site(of: webView) { loading[s.id] = false }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let s = site(of: webView) { webView.load(URLRequest(url: s.newChatURL)) }
    }
}

extension ChatSites: WKUIDelegate {
    /// Sign-in pop-ups ("Continue with Google/Apple"): only to the site itself or its identity providers, in a
    /// small window of their own that shares the site's sign-in. Everything else goes to the user's browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let site = site(of: webView) ?? popupSite(webView), let url = action.request.url else { return nil }
        if !SitePolicy.allowsPopup(url, site: site) {
            if url.scheme == "https", action.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
            return nil
        }
        let popup = WKWebView(frame: NSRect(x: 0, y: 0, width: 520, height: 720), configuration: configuration)
        popup.navigationDelegate = self
        popup.uiDelegate = self
        let window = NSWindow(contentRect: popup.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = "Sign in · \(site.label)"
        window.contentView = popup
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        popupOwner[ObjectIdentifier(popup)] = site.id
        popups.append(window)
        return popup
    }

    func webViewDidClose(_ webView: WKWebView) {
        guard let i = popups.firstIndex(where: { $0.contentView === webView }) else { return }
        popupOwner.removeValue(forKey: ObjectIdentifier(webView))
        popups[i].close()
        popups.remove(at: i)
    }

    /// A chat site never gets to pick files from this Mac: limenn attaches the cleaned documents itself.
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        let a = NSAlert()
        a.messageText = "Attach files in the limenn workspace"
        a.informativeText = "So that they are cleaned first, documents are attached in the workspace, not on the chat site."
        a.runModal()
        completionHandler(nil)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(.deny) // no microphone or camera for chat sites inside limenn
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor () -> Void) {
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        let a = NSAlert()
        a.messageText = message
        a.addButton(withTitle: "OK")
        a.addButton(withTitle: "Cancel")
        completionHandler(a.runModal() == .alertFirstButtonReturn)
    }
}

