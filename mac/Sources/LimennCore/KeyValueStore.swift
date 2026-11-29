import Foundation

/// chrome.storage semantics: keys map to JSON-encoded values (opaque strings here); every change reports old and
/// new value so the pages' onChanged listeners can be told.
public struct StorageChange: Equatable, Sendable {
    public let oldValue: String?
    public let newValue: String?
}

public final class KeyValueStore {
    public private(set) var values: [String: String]
    /// Called after every mutation that changed something (e.g. to persist).
    public var onMutation: (([String: String]) -> Void)?

    public static let maxKeyLength = 200
    public static let maxValueBytes = 256 * 1024 * 1024

    public init(values: [String: String] = [:]) {
        self.values = values
    }

    public func get(_ keys: [String]?) -> [String: String] {
        guard let keys else { return values }
        var out: [String: String] = [:]
        for k in keys { if let v = values[k] { out[k] = v } }
        return out
    }

    @discardableResult
    public func set(_ items: [String: String]) throws -> [String: StorageChange] {
        for (k, v) in items {
            guard !k.isEmpty, k.count <= Self.maxKeyLength else { throw StoreError.badKey }
            guard v.utf8.count <= Self.maxValueBytes else { throw StoreError.tooLarge }
        }
        var changes: [String: StorageChange] = [:]
        for (k, v) in items where values[k] != v {
            changes[k] = StorageChange(oldValue: values[k], newValue: v)
            values[k] = v
        }
        if !changes.isEmpty { onMutation?(values) }
        return changes
    }

    @discardableResult
    public func remove(_ keys: [String]) -> [String: StorageChange] {
        var changes: [String: StorageChange] = [:]
        for k in keys { if let old = values.removeValue(forKey: k) { changes[k] = StorageChange(oldValue: old, newValue: nil) } }
        if !changes.isEmpty { onMutation?(values) }
        return changes
    }

    @discardableResult
    public func clear() -> [String: StorageChange] {
        remove(Array(values.keys))
    }

    public enum StoreError: Error { case badKey, tooLarge }
}
