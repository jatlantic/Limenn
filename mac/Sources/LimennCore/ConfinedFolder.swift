import Foundation

/// The linked document folder, as the engine sees it. Every path is relative to the folder and checked: nothing
/// outside it can be read or written, whatever the (untrusted) path string contains, symlinks included.
/// Mirrors src/docvault/node-fs.ts: cache in `<folder>/.limenn/`, cleaned copies in `<folder>/limenn-prepared/`.
public struct ConfinedFolder {
    public let root: URL
    public static let cacheDir = ".limenn"
    public static let preparedDir = "limenn-prepared"
    public static let maxFiles = 20_000
    public static let maxReadBytes = 200 * 1024 * 1024

    public init(root: URL) {
        self.root = root.standardizedFileURL.resolvingSymlinksInPath()
    }

    public enum Failure: Error, Equatable, CustomStringConvertible {
        case badPath, notFound, tooLarge
        public var description: String {
            switch self {
            case .badPath: return "invalid path"
            case .notFound: return "file not found"
            case .tooLarge: return "file too large"
            }
        }
    }

    public struct Entry: Codable, Equatable {
        public let path: String
        public let name: String
        public let size: Int
        public let mtime: Int
    }

    /// Resolve a relative path ("a/b.pdf") inside `base`, refusing anything that would end up outside the folder.
    func resolve(_ relative: String, in base: URL? = nil) throws -> URL {
        let base = base ?? root
        guard !relative.isEmpty, relative.utf8.count <= 4096, !relative.hasPrefix("/"), !relative.contains("\0"),
              !relative.contains("\\") else { throw Failure.badPath }
        let parts = relative.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { throw Failure.badPath }
        let url = parts.reduce(base) { $0.appendingPathComponent($1) }.standardizedFileURL
        // Symlinks: the real location of the deepest existing ancestor must still be inside the folder.
        var probe = url
        while !FileManager.default.fileExists(atPath: probe.path), probe.path.count > root.path.count {
            probe = probe.deletingLastPathComponent()
        }
        let real = probe.resolvingSymlinksInPath().path
        guard real == root.path || real.hasPrefix(root.path + "/") else { throw Failure.badPath }
        guard url.path.hasPrefix(root.path + "/") else { throw Failure.badPath }
        return url
    }

    /// A cache file name: a single plain file name such as "index.json" or "<id>.json".
    func cacheURL(_ name: String) throws -> URL {
        guard !name.isEmpty, name.count <= 200, !name.hasPrefix("."),
              name.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || "._-".unicodeScalars.contains($0) })
        else { throw Failure.badPath }
        return try resolve("\(Self.cacheDir)/\(name)")
    }

    /// All regular files below the folder (no dot-folders, not the prepared copies; the engine filters by type).
    public func list() throws -> [Entry] {
        var out: [Entry] = []
        let keys: [URLResourceKey] = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey]
        guard let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys, options: [.skipsPackageDescendants]) else {
            return []
        }
        for case let url as URL in walker {
            let v = try url.resourceValues(forKeys: Set(keys))
            let name = url.lastPathComponent
            let rel = String(url.standardizedFileURL.path.dropFirst(root.path.count + 1))
            if v.isSymbolicLink == true { continue }
            if v.isDirectory == true {
                if name.hasPrefix(".") || (rel == Self.preparedDir) { walker.skipDescendants() }
                continue
            }
            guard v.isRegularFile == true, !name.hasPrefix(".") else { continue }
            out.append(Entry(path: rel, name: name, size: v.fileSize ?? 0,
                             mtime: Int(((v.contentModificationDate ?? .distantPast).timeIntervalSince1970 * 1000).rounded())))
            if out.count >= Self.maxFiles { break }
        }
        return out.sorted { $0.path < $1.path }
    }

    public func read(_ path: String) throws -> Data {
        let url = try resolve(path)
        let v = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard v?.isRegularFile == true else { throw Failure.notFound }
        guard (v?.fileSize ?? 0) <= Self.maxReadBytes else { throw Failure.tooLarge }
        return try Data(contentsOf: url)
    }

    public func readCache(_ name: String) throws -> String? {
        let url = try cacheURL(name)
        return try? String(contentsOf: url, encoding: .utf8)
    }

    public func writeCache(_ name: String, _ data: String) throws {
        let url = try cacheURL(name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(data.utf8).write(to: url, options: .atomic)
    }

    public func removeCache(_ name: String) throws {
        try? FileManager.default.removeItem(at: try cacheURL(name))
    }

    public func writePrepared(_ path: String, _ text: String) throws {
        let url = try resolve("\(Self.preparedDir)/\(path).txt")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        _ = try resolve("\(Self.preparedDir)/\(path).txt") // re-check now that the folders exist
        try Data(text.utf8).write(to: url, options: .atomic)
    }

    public func removePrepared(_ path: String) throws {
        try? FileManager.default.removeItem(at: try resolve("\(Self.preparedDir)/\(path).txt"))
    }
}
