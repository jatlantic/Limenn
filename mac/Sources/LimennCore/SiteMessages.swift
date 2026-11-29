import Foundation

/// The only traffic allowed between a chat-site view and the rest of limenn, checked field by field.
/// A chat view runs a third-party page, so everything it sends is untrusted, and it must never receive anything
/// but what is going to be sent to that site anyway (the cleaned text).
public enum SiteMessages {
    public enum Rejected: Error, Equatable, CustomStringConvertible {
        case tooLarge, malformed, notAllowed(String)
        public var description: String {
            switch self {
            case .tooLarge: return "message too large"
            case .malformed: return "malformed message"
            case .notAllowed(let t): return "message type not allowed: \(t)"
            }
        }
    }

    public static let maxInbound = 4 * 1024 * 1024
    static let maxID = 100

    /// From a chat view to limenn: answer updates and delivery status only. Returns the re-encoded message, with
    /// just the known fields.
    public static func inbound(_ json: String) throws -> String {
        guard json.utf8.count <= maxInbound else { throw Rejected.tooLarge }
        let msg = try object(json)
        let type = msg["type"] as? String ?? ""
        let jobId = try idString(msg["jobId"])
        var out: [String: Any] = ["type": type, "jobId": jobId]
        switch type {
        case "limenn:answer":
            out["text"] = try string(msg["text"], max: maxInbound)
            out["raw"] = try string(msg["raw"] ?? msg["text"], max: maxInbound)
            out["done"] = msg["done"] as? Bool ?? false
        case "limenn:answer-status":
            out["why"] = try string(msg["why"] ?? "", max: 200)
            for k in ["messages", "before", "chars"] { out[k] = (msg[k] as? NSNumber)?.intValue ?? 0 }
            out["hidden"] = msg["hidden"] as? Bool ?? false
        case "limenn:status":
            let status = msg["status"] as? String ?? ""
            guard ["sent", "sending", "error", "cleaned"].contains(status) else { throw Rejected.malformed }
            out["status"] = status
            if let e = msg["error"] { out["error"] = try string(e, max: 1000) }
        default:
            throw Rejected.notAllowed(type)
        }
        return try encode(out)
    }

    /// From limenn to a chat view: a ping, a delivery (cleaned text only), or a request for the last answer.
    /// The job is rebuilt from scratch so originals, detections, the vault and file names can't slip through.
    public static func outbound(_ json: String) throws -> String {
        let msg = try object(json)
        let type = msg["type"] as? String ?? ""
        switch type {
        case "limenn:ping", "limenn:lastAnswer":
            return try encode(["type": type])
        case "limenn:deliver":
            guard let job = msg["job"] as? [String: Any], let items = job["items"] as? [[String: Any]] else { throw Rejected.malformed }
            let unprotected = job["unprotected"] as? Bool ?? false
            let clean: [[String: Any]] = try items.map { item in
                let kind = item["kind"] as? String ?? ""
                guard kind == "prompt" || kind == "file" else { throw Rejected.malformed }
                return [
                    "id": try string(item["id"] ?? "", max: 200),
                    "kind": kind,
                    // composeMessage only uses the original file name when protection is off.
                    "name": unprotected ? try string(item["name"] ?? "", max: 500) : "",
                    "clean": try string(item["clean"] ?? "", max: 64 * 1024 * 1024),
                    "entities": [Any](),
                    "warnings": [Any](),
                ]
            }
            return try encode(["type": type, "job": ["id": try idString(job["id"]), "unprotected": unprotected, "items": clean]])
        default:
            throw Rejected.notAllowed(type)
        }
    }

    static func object(_ json: String) throws -> [String: Any] {
        guard let data = json.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Rejected.malformed }
        return obj
    }

    static func string(_ v: Any?, max: Int) throws -> String {
        guard let s = v as? String else { throw Rejected.malformed }
        guard s.utf8.count <= max else { throw Rejected.tooLarge }
        return s
    }

    static func idString(_ v: Any?) throws -> String {
        let s = try string(v, max: maxID)
        guard !s.isEmpty, s.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_" }) else {
            throw Rejected.malformed
        }
        return s
    }

    static func encode(_ obj: [String: Any]) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
        return String(decoding: data, as: UTF8.self)
    }
}
