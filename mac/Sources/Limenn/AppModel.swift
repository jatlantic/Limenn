import AppKit
import Combine
import LimennCore
import WebKit

/// What the main window shows.
enum Pane: Hashable {
    case workspace, settings, welcome
    case site(String)
}

/// Owns every web view and service. Everything here runs on the main thread.
@MainActor
final class AppModel: ObservableObject {
    @Published var pane: Pane = .workspace
    @Published var showReview = false

    private(set) var stores: Stores!
    private(set) var pages: LocalPages!
    private(set) var sites: ChatSites!
    private(set) var folder: FolderService!
    private(set) var bridge: Bridge!

    /// Views stacked in the main area, in creation order (the shown one is brought to the front).
    @Published private(set) var stack: [WKWebView] = []

    var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0" }

    /// False until the encrypted storage is open. Reading the storage key can wait on a macOS Keychain prompt
    /// (after every rebuild, because the ad-hoc signature changes), so it runs off the main thread: the window
    /// stays responsive and can say what it is waiting for instead of hanging.
    @Published private(set) var ready = false

    func start() async throws {
        stores = try await Stores.open()
        let firstRun = stores.native.get(["firstRunDone"]).isEmpty
        folder = FolderService(store: stores.native)
        bridge = Bridge(model: self)
        let launch = LaunchInfo(version: version, firstRun: firstRun)
        pages = try LocalPages(model: self, bridge: bridge, launch: launch)
        sites = try ChatSites(model: self, bridge: bridge, launch: launch)
        // The router (the extension's background worker) runs for as long as the app does.
        pages.load(.core)
        pages.load(.workspace)
        VisionOCR.warmUp()
        ready = true
        if firstRun {
            _ = try? stores.native.set(["firstRunDone": "true"])
            show(.welcome)
        } else {
            show(.workspace)
        }
    }

    func stop() {
        folder?.stopAccessing()
    }

    /// Make a view part of the main area (hidden helpers stay at the bottom of the stack, behind everything).
    func attach(_ view: WKWebView) {
        if !stack.contains(where: { $0 === view }) { stack.append(view) }
    }

    func show(_ p: Pane) {
        guard ready else { return }  // the sidebar and menu can be used before start() has finished
        switch p {
        case .workspace: pages.load(.workspace)
        case .settings: pages.load(.settings)
        case .welcome: pages.load(.welcome)
        case .site(let id): _ = sites.view(for: id, load: true)
        }
        pane = p
        NSApp.activate(ignoringOtherApps: false)
    }

    /// The view the main area should show for the current pane.
    /// (SwiftUI may ask before start() has run: nothing to show yet.)
    var frontView: WKWebView? {
        guard let pages, let sites else { return nil }
        switch pane {
        case .workspace: return pages.view(.workspace)
        case .settings: return pages.view(.settings)
        case .welcome: return pages.view(.welcome)
        case .site(let id): return sites.existingView(for: id)
        }
    }
}

struct LaunchInfo {
    let version: String
    let firstRun: Bool

    /// `globalThis.__limennMac = {...}`, set before any page script runs (see src/host/mac-types.ts).
    func script(role: String) -> String {
        let obj: [String: Any] = ["version": version, "role": role, "firstRun": firstRun]
        let json = String(decoding: try! JSONSerialization.data(withJSONObject: obj), as: UTF8.self)
        return "Object.defineProperty(globalThis, '__limennMac', { value: Object.freeze(\(json)), writable: false, configurable: false });\n"
    }
}
