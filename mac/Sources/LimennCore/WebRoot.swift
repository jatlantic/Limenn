import Foundation

/// Resolves `limenn://app/<path>` requests to files inside the app bundle's web folder, and nothing else:
/// no "..", no hidden files, no symlinks leading out of the folder, regular files only.
public struct WebRoot: Sendable {
    public static let scheme = "limenn"
    public static let host = "app"
    public let root: URL

    public init(root: URL) {
        self.root = root.standardizedFileURL.resolvingSymlinksInPath()
    }

    public func file(for url: URL) -> URL? {
        guard url.scheme?.lowercased() == Self.scheme, url.host?.lowercased() == Self.host,
              url.user == nil, url.password == nil, url.port == nil else { return nil }
        // URL.path is already percent-decoded, so "%2e%2e" arrives here as "..".
        let path = url.path
        guard !path.contains("\0"), !path.contains("\\") else { return nil }
        let parts = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        guard !parts.isEmpty, parts.allSatisfy({ !$0.hasPrefix(".") && $0 != "~" }) else { return nil }
        let candidate = parts.reduce(root) { $0.appendingPathComponent($1, isDirectory: false) }
        let real = candidate.standardizedFileURL.resolvingSymlinksInPath()
        guard real.path.hasPrefix(root.path + "/") else { return nil }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: real.path, isDirectory: &isDir), !isDir.boolValue else { return nil }
        return real
    }

    public static func mimeType(for file: URL) -> String {
        switch file.pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "wasm": return "application/wasm"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "woff2": return "font/woff2"
        case "txt", "md": return "text/plain; charset=utf-8"
        case "onnx": return "application/octet-stream"
        default: return "application/octet-stream"
        }
    }

    /// Content security policy for every limenn page: only its own scripts (plus WebAssembly for the models), and no
    /// connection to anywhere but the app itself. The app also blocks web requests below this (LocalWebView).
    public static let contentSecurityPolicy = [
        "default-src 'none'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "worker-src 'self' blob:",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        "connect-src 'self' blob: data:",
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ].joined(separator: "; ")
}
