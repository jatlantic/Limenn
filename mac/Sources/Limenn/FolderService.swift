import AppKit
import LimennCore

/// The linked document folder ("Document vault"). The user picks it in a native panel; access survives restarts
/// through a security-scoped bookmark (stored encrypted). The engine reaches it only through ConfinedFolder.
@MainActor
final class FolderService {
    private let store: KeyValueStore
    private var root: URL?
    private var accessing = false
    private static let key = "folderBookmark"

    init(store: KeyValueStore) {
        self.store = store
        restore()
    }

    private func restore() {
        guard let b64 = store.get([Self.key])[Self.key], let data = Data(base64Encoded: b64) else { return }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: data, options: [.withSecurityScope], relativeTo: nil, bookmarkDataIsStale: &stale) else {
            return // moved or deleted: the review panel offers to pick it again
        }
        guard url.startAccessingSecurityScopedResource() else { return }
        accessing = true
        root = url
        if stale, let fresh = try? url.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil) {
            _ = try? store.set([Self.key: fresh.base64EncodedString()])
        }
    }

    func stopAccessing() {
        if accessing { root?.stopAccessingSecurityScopedResource() }
        accessing = false
    }

    private var access: String? {
        guard let root else { return nil }
        return FileManager.default.isWritableFile(atPath: root.path) ? "readwrite" : "read"
    }

    /// Only the folder's name goes to the pages, never its full path.
    func status() -> [String: Any] {
        ["folder": root?.lastPathComponent ?? NSNull(), "access": access ?? NSNull()]
    }

    func pick() async throws -> Any? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Link Folder"
        panel.message = "Choose the folder whose documents limenn prepares ahead of time (cleaned on this Mac)."
        guard await panel.begin() == .OK, let url = panel.url else { return nil }
        let data = try url.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
        stopAccessing()
        try store.set([Self.key: data.base64EncodedString()])
        restore()
        return status()
    }

    func unlink() {
        stopAccessing()
        root = nil
        store.remove([Self.key])
    }

    /// Folder operations for the engine, off the main thread.
    func run(_ op: String, _ req: [String: Any]) async throws -> Any? {
        guard let root else { throw BridgeError("No vault folder linked.") }
        let folder = ConfinedFolder(root: root)
        let path = req["path"] as? String ?? ""
        let name = req["name"] as? String ?? ""
        let text = req["text"] as? String ?? req["data"] as? String ?? ""
        return try await Task.detached(priority: .userInitiated) { () throws -> Any? in
            switch op {
            case "fs.list":
                return try folder.list().map { ["path": $0.path, "name": $0.name, "size": $0.size, "mtime": $0.mtime] as [String: Any] }
            case "fs.read": return try folder.read(path).base64EncodedString()
            case "fs.readCache": return try folder.readCache(name) ?? NSNull()
            case "fs.writeCache": try folder.writeCache(name, text); return nil
            case "fs.removeCache": try folder.removeCache(name); return nil
            case "fs.writePrepared": try folder.writePrepared(path, text); return nil
            case "fs.removePrepared": try folder.removePrepared(path); return nil
            default: throw BridgeError("Unknown operation")
            }
        }.value
    }
}
