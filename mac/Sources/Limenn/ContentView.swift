import LimennCore
import SwiftUI
import WebKit

struct ContentView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        NavigationSplitView {
            List(selection: Binding(get: { model.pane }, set: { if let p = $0 { model.show(p) } })) {
                Section {
                    Label("Workspace", systemImage: "text.bubble").tag(Pane.workspace)
                }
                Section("Assistants") {
                    ForEach(SitePolicy.sites, id: \.id) { site in
                        Label(site.label, systemImage: "globe").tag(Pane.site(site.id))
                    }
                }
                Section {
                    Label("Settings", systemImage: "gearshape").tag(Pane.settings)
                }
            }
            .navigationSplitViewColumnWidth(min: 170, ideal: 190, max: 260)
        } detail: {
            WebStack(model: model)
                .ignoresSafeArea(.container, edges: .top)
                .overlay(alignment: .top) { siteNotice }
                .overlay { if !model.ready { startingNotice } }
        }
        .inspector(isPresented: $model.showReview) {
            if let review = model.pages?.view(.review, load: true) {
                WebSingle(view: review).inspectorColumnWidth(min: 320, ideal: 380, max: 560)
            }
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { model.showReview.toggle() } label: { Label("Details", systemImage: "sidebar.right") }
                    .help("What was found, and exactly what the assistant received")
            }
        }
        .navigationTitle(title)
    }

    private var title: String {
        switch model.pane {
        case .workspace: return "limenn"
        case .settings: return "Settings"
        case .welcome: return "Welcome"
        case .site(let id): return SitePolicy.site(id: id)?.label ?? "limenn"
        }
    }

    /// Shown while the storage key is being read; macOS may be asking for Keychain access in a separate window.
    private var startingNotice: some View {
        VStack(spacing: 10) {
            ProgressView()
            Text("Opening limenn's encrypted storage…").font(.headline)
            Text("If macOS asks whether limenn may use its key in your Keychain, choose Always Allow.\nThe prompt can appear behind other windows.")
                .font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.background)
    }

    /// On a chat site's own page, remind the user that this is where they sign in, not where they ask.
    @ViewBuilder private var siteNotice: some View {
        if case .site(let id) = model.pane, let site = SitePolicy.site(id: id) {
            HStack(spacing: 8) {
                Image(systemName: "lock.shield")
                Text("Sign in to \(site.label) here. Ask in the Workspace: only the cleaned text reaches this page.")
                Spacer()
                Button("Go to Workspace") { model.show(.workspace) }
            }
            .font(.callout)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(.regularMaterial)
        }
    }
}

/// All main-area web views, stacked. The shown one is on top; the others stay "on screen" underneath, so WebKit
/// keeps them fully running (chat sites finish uploads and stream answers; the engine keeps its priority).
struct WebStack: NSViewRepresentable {
    @ObservedObject var model: AppModel

    func makeNSView(context: Context) -> StackView { StackView() }

    func updateNSView(_ view: StackView, context: Context) {
        view.update(views: model.stack, front: model.frontView)
    }

    final class StackView: NSView {
        func update(views: [WKWebView], front: WKWebView?) {
            for v in views where v.superview !== self {
                v.removeFromSuperview()
                v.frame = bounds
                v.autoresizingMask = [.width, .height]
                addSubview(v, positioned: .below, relativeTo: nil)
            }
            guard let front, front.superview === self, subviews.last !== front else { return }
            addSubview(front, positioned: .above, relativeTo: nil)
            for v in subviews { v.setAccessibilityElement(v === front) }
            window?.makeFirstResponder(front)
        }
    }
}

/// One web view (the review panel in the inspector).
struct WebSingle: NSViewRepresentable {
    let view: WKWebView
    func makeNSView(context: Context) -> NSView {
        let box = NSView()
        view.removeFromSuperview()
        view.frame = box.bounds
        view.autoresizingMask = [.width, .height]
        box.addSubview(view)
        return box
    }
    func updateNSView(_ nsView: NSView, context: Context) {}
}
