import CryptoKit
import Foundation

/// A small key-value file encrypted at rest: AES-256-GCM (authenticated, so tampering is detected), with the key
/// kept in the macOS Keychain (see Keychain.swift in the app). Written atomically, readable by this user only.
public struct SealedFile {
    public let url: URL
    let key: SymmetricKey

    public init(url: URL, key: SymmetricKey) {
        self.url = url
        self.key = key
    }

    public enum Failure: Error { case unreadable }

    /// Empty when the file does not exist yet; throws when it exists but can't be decrypted (wrong key, tampered).
    public func read() throws -> [String: String] {
        guard FileManager.default.fileExists(atPath: url.path) else { return [:] }
        let sealed = try Data(contentsOf: url)
        do {
            let box = try AES.GCM.SealedBox(combined: sealed)
            let plain = try AES.GCM.open(box, using: key, authenticating: Self.header)
            return try JSONDecoder().decode([String: String].self, from: plain)
        } catch {
            throw Failure.unreadable
        }
    }

    public func write(_ values: [String: String]) throws {
        let plain = try JSONEncoder().encode(values)
        let box = try AES.GCM.seal(plain, using: key, authenticating: Self.header)
        guard let combined = box.combined else { throw Failure.unreadable }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        try combined.write(to: url, options: [.atomic])
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }

    /// Bound into the authentication tag: a file sealed for another purpose/version won't open as this one.
    static let header = Data("limenn.sealed.v1".utf8)
}
