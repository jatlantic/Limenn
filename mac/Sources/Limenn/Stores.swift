import CryptoKit
import Foundation
import LimennCore
import Security

/// The three stores behind chrome.storage:
/// - `session`: memory only, gone when the app quits (like the browser's session storage),
/// - `local`: settings, protected words, document vault state (and the placeholder mapping only if the user turns
///   that on), encrypted on disk,
/// - `native`: the app's own state (folder bookmark, first run), encrypted, never visible to any page.
@MainActor
final class Stores {
    let session = KeyValueStore()
    let local: KeyValueStore
    let native: KeyValueStore

    private init(local: KeyValueStore, native: KeyValueStore) {
        self.local = local
        self.native = native
    }

    /// LIMENN_EPHEMERAL=1: nothing is read from or written to disk or the Keychain; everything is forgotten on quit.
    static var ephemeral: Bool { ProcessInfo.processInfo.environment["LIMENN_EPHEMERAL"] == "1" }

    static func open() async throws -> Stores {
        if ephemeral { return Stores(local: KeyValueStore(), native: KeyValueStore()) }
        let dir = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("limenn", isDirectory: true)
        // Off the main thread: macOS may hold this call while it asks the user for Keychain access.
        let key = try await Task.detached(priority: .userInitiated) { try Keychain.storageKey() }.value
        let localFile = SealedFile(url: dir.appendingPathComponent("local.sealed"), key: key)
        let nativeFile = SealedFile(url: dir.appendingPathComponent("native.sealed"), key: key)
        let local = KeyValueStore(values: try readOrQuarantine(localFile))
        let native = KeyValueStore(values: try readOrQuarantine(nativeFile))
        local.onMutation = { values in Persist.write(localFile, values) }
        native.onMutation = { values in Persist.write(nativeFile, values) }
        return Stores(local: local, native: native)
    }

    /// A file that can't be decrypted (tampered with, or the Keychain key is gone) is moved aside, not deleted, and
    /// limenn starts with empty settings.
    private static func readOrQuarantine(_ file: SealedFile) throws -> [String: String] {
        do {
            return try file.read()
        } catch SealedFile.Failure.unreadable {
            let aside = file.url.appendingPathExtension("unreadable-\(Int(Date().timeIntervalSince1970))")
            try FileManager.default.moveItem(at: file.url, to: aside)
            NSLog("limenn: %@ could not be decrypted and was moved to %@", file.url.lastPathComponent, aside.lastPathComponent)
            return [:]
        }
    }
}

/// Writes happen in order on one background queue, so the UI never waits for the disk.
enum Persist {
    private static let queue = DispatchQueue(label: "io.limenn.persist", qos: .utility)
    static func write(_ file: SealedFile, _ values: [String: String]) {
        queue.async {
            do { try file.write(values) } catch { NSLog("limenn: could not save %@: %@", file.url.lastPathComponent, "\(error)") }
        }
    }
}

/// The storage key lives in the login Keychain, readable only by this app and only while the Mac is unlocked.
enum Keychain {
    static let service = "io.limenn.mac.storage"
    static let account = "aes-256-gcm-v1"

    enum Failure: Error, CustomStringConvertible {
        case status(OSStatus)
        var description: String {
            if case .status(let s) = self { return "Keychain error \(s): \(SecCopyErrorMessageString(s, nil) as String? ?? "")" }
            return "Keychain error"
        }
    }

    static func storageKey() throws -> SymmetricKey {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        if status == errSecSuccess, let data = out as? Data, data.count == 32 { return SymmetricKey(data: data) }
        guard status == errSecItemNotFound else { throw Failure.status(status) }

        let key = SymmetricKey(size: .bits256)
        let data = key.withUnsafeBytes { Data($0) }
        query.removeValue(forKey: kSecReturnData as String)
        query.removeValue(forKey: kSecMatchLimit as String)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        query[kSecAttrLabel as String] = "limenn storage key"
        let added = SecItemAdd(query as CFDictionary, nil)
        guard added == errSecSuccess else { throw Failure.status(added) }
        return key
    }
}
