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

    /// From a chat view to limenn: answer updates (text, structure, files the AI made, site errors), the chat title and
    /// delivery status only. Returns the re-encoded message, with
    /// just the known fields.
    public static func inbound(_ json: String) throws -> String {
        guard json.utf8.count <= maxInbound else { throw Rejected.tooLarge }
        let msg = try object(json)
        let type = msg["type"] as? String ?? ""
        // The chat's title, as the site shows it (placeholders only): names the thread in the workspace.
        if type == "limenn:chat-title" { return try encode(["type": type, "title": try string(msg["title"], max: 300)]) }
        let jobId = try idString(msg["jobId"])
        var out: [String: Any] = ["type": type, "jobId": jobId]
        switch type {
        case "limenn:answer":
            out["text"] = try string(msg["text"], max: maxInbound)
            out["raw"] = try string(msg["raw"] ?? msg["text"], max: maxInbound)
            out["done"] = msg["done"] as? Bool ?? false
            if let b = msg["blocks"], !(b is NSNull) {
                var budget = maxNodes
                out["blocks"] = try tree(b, depth: 0, budget: &budget)
            }
        case "limenn:answer-status":
            out["why"] = try string(msg["why"] ?? "", max: 200)
            for k in ["messages", "before", "chars"] { out[k] = (msg[k] as? NSNumber)?.intValue ?? 0 }
            out["hidden"] = msg["hidden"] as? Bool ?? false
            if let e = msg["siteError"], !(e is NSNull) { out["siteError"] = try string(e, max: 500) }
        case "limenn:answer-outputs":
            guard let files = msg["files"] as? [[String: Any]], files.count <= 200 else { throw Rejected.malformed }
            out["files"] = try files.map { f in
                [
                    "key": try string(f["key"], max: 400),
                    "label": try string(f["label"], max: 300),
                    "format": try string(f["format"] ?? "", max: 10),
                    "seen": (f["seen"] as? NSNumber)?.doubleValue ?? 0,
                ] as [String: Any]
            }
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
        case "limenn:fetch-output":
            return try encode(["type": type, "key": try string(msg["key"], max: 400)])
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

    /// A chat view's reply to `outbound`. A file the AI made (placeholders only) is checked; other replies pass as before.
    public static let maxFile = 64 * 1024 * 1024
    public static func reply(to outboundJSON: String, _ json: String?) throws -> String? {
        guard let json, (try? object(outboundJSON))?["type"] as? String == "limenn:fetch-output" else { return json }
        guard json.utf8.count <= maxFile + 4096 else { throw Rejected.tooLarge }
        let r = try object(json)
        guard r["ok"] as? Bool == true else { return try encode(["ok": false, "error": try string(r["error"] ?? "The site did not hand over the file.", max: 1000)]) }
        let data = try string(r["b64"], max: maxFile)
        guard data.utf8.allSatisfy({ $0 < 128 && (isalnum(Int32($0)) != 0 || $0 == 43 || $0 == 47 || $0 == 61) }) else { throw Rejected.malformed }
        return try encode(["ok": true, "name": try string(r["name"], max: 500), "b64": data])
    }

    /// An answer's structure (src/shared/answer-format.ts): text leaves and known tags only, bounded in depth and size.
    static let tags: Set<String> = ["p", "ul", "ol", "li", "h1", "h2", "h3", "pre", "code", "strong", "em", "blockquote", "table", "tr", "th", "td", "br", "hr"]
    static let maxNodes = 50_000
    static func tree(_ v: Any, depth: Int, budget: inout Int) throws -> [Any] {
        guard depth <= 40, let nodes = v as? [Any] else { throw Rejected.malformed }
        return try nodes.map { n -> Any in
            budget -= 1
            guard budget >= 0 else { throw Rejected.tooLarge }
            if let s = n as? String { return s }
            guard let o = n as? [String: Any], let t = o["t"] as? String, tags.contains(t), let c = o["c"] else { throw Rejected.malformed }
            return ["t": t, "c": try tree(c, depth: depth + 1, budget: &budget)] as [String: Any]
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
