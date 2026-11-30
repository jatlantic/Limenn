import AppKit
import SwiftUI

/// limenn for macOS. The shared TypeScript (the same code as the browser extension) runs in WebKit views;
/// this native layer provides windows, storage, files, OCR and, above all, the boundaries between them:
/// - limenn's own pages load only from the app bundle and can't reach the network (WebRoot CSP + LocalPages rules),
/// - each chat site runs in its own view with its own sign-in, and limenn's script there lives in a private
///   JavaScript world the site can't see; it only ever receives the cleaned text (SiteMessages).
@main
struct LimennApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        Window("limenn", id: "main") {
            ContentView(model: delegate.model)
                .frame(minWidth: 860, minHeight: 560)
        }
        .defaultSize(width: 1240, height: 820)
        .commands {
            CommandGroup(replacing: .newItem) {}
            CommandGroup(after: .sidebar) {
                Button("Show Details Panel") { delegate.model.showReview.toggle() }
                    .keyboardShortcut("r", modifiers: [.command, .option])
            }
            CommandGroup(replacing: .appSettings) {
                Button("Settings…") { delegate.model.show(.settings) }
                    .keyboardShortcut(",", modifiers: .command)
            }
        }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = AppModel()

    func applicationDidFinishLaunching(_ notification: Notification) {
        Task {
            do {
                try await model.start()
            } catch {
                Self.fatal("limenn could not open its encrypted storage.", detail: "\(error)")
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        model.stop()
    }

    static func fatal(_ message: String, detail: String) {
        let alert = NSAlert()
        alert.messageText = message
        alert.informativeText = detail
        alert.alertStyle = .critical
        alert.runModal()
        NSApp.terminate(nil)
    }
}
