import CryptoKit
import Foundation
import Testing
@testable import LimennCore

private func tempDir() throws -> URL {
    let d = FileManager.default.temporaryDirectory.appendingPathComponent("limenn-test-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    return d.resolvingSymlinksInPath()
}

@Suite struct WebRootTests {
    let dir: URL
    let root: WebRoot
    init() throws {
        dir = try tempDir()
        let web = dir.appendingPathComponent("web")
        try FileManager.default.createDirectory(at: web.appendingPathComponent("assets"), withIntermediateDirectories: true)
        try "ok".write(to: web.appendingPathComponent("workspace.html"), atomically: true, encoding: .utf8)
        try "js".write(to: web.appendingPathComponent("assets/a.js"), atomically: true, encoding: .utf8)
        try "secret".write(to: dir.appendingPathComponent("secret.txt"), atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: web.appendingPathComponent("escape.txt"), withDestinationURL: dir.appendingPathComponent("secret.txt"))
        try ".".write(to: web.appendingPathComponent(".hidden"), atomically: true, encoding: .utf8)
        root = WebRoot(root: web)
    }

    @Test func servesFilesInside() {
        #expect(root.file(for: URL(string: "limenn://app/workspace.html")!) != nil)
        #expect(root.file(for: URL(string: "limenn://app/assets/a.js")!) != nil)
    }

    @Test(arguments: [
        "limenn://app/../secret.txt", "limenn://app/%2e%2e/secret.txt", "limenn://app/assets/../../secret.txt",
        "limenn://app/escape.txt", "limenn://app/.hidden", "limenn://app/", "limenn://app/assets",
        "limenn://other/workspace.html", "https://app/workspace.html", "limenn://app/%00x", "limenn://user@app/workspace.html",
    ])
    func refusesEverythingElse(_ s: String) {
        if let url = URL(string: s) { #expect(root.file(for: url) == nil) }
    }

    @Test func cspBlocksNetwork() {
        #expect(WebRoot.contentSecurityPolicy.contains("connect-src 'self' blob: data:"))
        #expect(WebRoot.contentSecurityPolicy.contains("default-src 'none'"))
    }
}

@Suite struct SitePolicyTests {
    let chatgpt = SitePolicy.site(id: "chatgpt")!

    @Test func hostMatching() {
        #expect(SitePolicy.hostMatches("chatgpt.com", ["chatgpt.com"]))
        #expect(SitePolicy.hostMatches("cdn.chatgpt.com", ["chatgpt.com"]))
        #expect(!SitePolicy.hostMatches("evilchatgpt.com", ["chatgpt.com"]))
        #expect(!SitePolicy.hostMatches("chatgpt.com.evil.io", ["chatgpt.com"]))
        #expect(SitePolicy.site(for: URL(string: "http://chatgpt.com/")!) == nil) // https only
    }

    @Test func navigation() {
        let u = { (s: String) in URL(string: s)! }
        #expect(SitePolicy.decide(u("https://chatgpt.com/c/1"), site: chatgpt, mainFrame: true, userClicked: false) == .allow)
        #expect(SitePolicy.decide(u("https://auth.openai.com/log-in"), site: chatgpt, mainFrame: true, userClicked: false) == .allow)
        #expect(SitePolicy.decide(u("https://example.com/"), site: chatgpt, mainFrame: true, userClicked: true) == .openExternally)
        #expect(SitePolicy.decide(u("https://example.com/"), site: chatgpt, mainFrame: true, userClicked: false) == .cancel)
        #expect(SitePolicy.decide(u("https://claude.ai/"), site: chatgpt, mainFrame: true, userClicked: false) == .cancel)
        #expect(SitePolicy.decide(u("http://chatgpt.com/"), site: chatgpt, mainFrame: true, userClicked: false) == .cancel)
        #expect(SitePolicy.decide(u("file:///etc/passwd"), site: chatgpt, mainFrame: true, userClicked: true) == .cancel)
        #expect(SitePolicy.decide(u("limenn://app/workspace.html"), site: chatgpt, mainFrame: true, userClicked: true) == .cancel)
        #expect(SitePolicy.decide(u("https://challenges.cloudflare.com/x"), site: chatgpt, mainFrame: false, userClicked: false) == .allow)
        #expect(!SitePolicy.allowsPopup(u("https://evil.example/"), site: chatgpt))
        #expect(SitePolicy.allowsPopup(u("https://accounts.google.com/o/oauth2"), site: chatgpt))
    }

    @Test func idsAreUnique() {
        #expect(Set(SitePolicy.sites.map(\.tabID)).count == SitePolicy.sites.count)
        #expect(Set(SitePolicy.sites.map(\.dataStoreID)).count == SitePolicy.sites.count)
    }
}

@Suite struct SiteMessagesTests {
    @Test func inboundAnswerKeepsOnlyKnownFields() throws {
        let out = try SiteMessages.inbound(#"{"type":"limenn:answer","jobId":"abc-1","text":"hi","raw":"hi","done":true,"vault":{"x":1}}"#)
        #expect(!out.contains("vault"))
        #expect(out.contains(#""done":true"#))
    }

    @Test(arguments: [
        #"{"type":"limenn:vault:get"}"#, #"{"type":"limenn:clean","jobId":"a","input":{}}"#,
        #"{"type":"limenn:workspace:send","jobId":"a"}"#, #"{"type":"limenn:answer","jobId":"../x","text":""}"#,
        #"{"type":"limenn:status","jobId":"a","status":"pwned"}"#, "not json", "[]",
    ])
    func inboundRejects(_ json: String) {
        #expect(throws: (any Error).self) { try SiteMessages.inbound(json) }
    }

    @Test func outboundDeliverStripsOriginals() throws {
        let job = #"{"type":"limenn:deliver","job":{"id":"j1","tabId":2,"items":[{"id":"prompt","kind":"prompt","name":"Prompt","original":"Maria Keller","clean":"[PERSON-1]","entities":[{"text":"Maria Keller"}]},{"id":"file-0","kind":"file","name":"Lohnausweis Hans.pdf","original":"Hans","clean":"[PERSON-2]"}]},"vault":{"byKey":{}}}"#
        let out = try SiteMessages.outbound(job)
        #expect(!out.contains("Maria"))
        #expect(!out.contains("Hans"))
        #expect(!out.contains("vault"))
        #expect(out.contains("[PERSON-1]"))
    }

    @Test func outboundUnprotectedKeepsFileName() throws {
        let out = try SiteMessages.outbound(#"{"type":"limenn:deliver","job":{"id":"j1","unprotected":true,"items":[{"id":"f","kind":"file","name":"a.pdf","clean":"x"}]}}"#)
        #expect(out.contains("a.pdf"))
    }

    @Test func answerStructureKeepsKnownTagsOnly() throws {
        let ok = try SiteMessages.inbound(#"{"type":"limenn:answer","jobId":"a","text":"x","blocks":[{"t":"ul","c":[{"t":"li","c":["[PERSON-1]"]}]}]}"#)
        #expect(ok.contains(#""t":"li""#))
        for bad in [#"[{"t":"script","c":["x"]}]"#, #"[{"t":"p","c":"x"}]"#, #"[{"t":"img","c":[],"src":"x"}]"#, #"[1]"#] {
            #expect(throws: (any Error).self) { try SiteMessages.inbound(#"{"type":"limenn:answer","jobId":"a","text":"x","blocks":\#(bad)}"#) }
        }
        let deep = String(repeating: #"{"t":"p","c":["#, count: 60) + String(repeating: "]}", count: 60)
        #expect(throws: (any Error).self) { try SiteMessages.inbound(#"{"type":"limenn:answer","jobId":"a","text":"x","blocks":[\#(deep)]}"#) }
    }

    @Test func outputsTitleAndSiteError() throws {
        let files = try SiteMessages.inbound(#"{"type":"limenn:answer-outputs","jobId":"a","files":[{"key":"Letter#0","label":"Letter","format":"DOCX","seen":1,"el":{}}]}"#)
        #expect(files.contains("Letter#0") && !files.contains(#""el""#))
        #expect(try SiteMessages.inbound(#"{"type":"limenn:chat-title","title":"Letter to [PERSON-1]"}"#).contains("PERSON-1"))
        #expect(try SiteMessages.inbound(#"{"type":"limenn:answer-status","jobId":"a","why":"","siteError":"limit reached"}"#).contains("limit reached"))
    }

    @Test func fetchOutputOutAndBack() throws {
        let out = try SiteMessages.outbound(#"{"type":"limenn:fetch-output","key":"Letter#0","vault":{"x":1}}"#)
        #expect(out.contains("Letter#0") && !out.contains("vault"))
        let back = try SiteMessages.reply(to: out, #"{"ok":true,"name":"a.docx","b64":"UEsDBA==","extra":1}"#)
        #expect(back?.contains("UEsDBA==") == true && back?.contains("extra") == false)
        #expect(throws: (any Error).self) { try SiteMessages.reply(to: out, #"{"ok":true,"name":"a","b64":"<script>"}"#) }
        // Other replies pass unchanged.
        #expect(try SiteMessages.reply(to: #"{"type":"limenn:ping"}"#, #"{"ok":true}"#) == #"{"ok":true}"#)
    }

    @Test func outboundRejectsOtherTypes() {
        #expect(throws: (any Error).self) { try SiteMessages.outbound(#"{"type":"limenn:job","job":{}}"#) }
        #expect(throws: (any Error).self) { try SiteMessages.outbound(#"{"type":"limenn:vault-changed"}"#) }
    }
}

@Suite struct StoreTests {
    @Test func changesAreReported() throws {
        let s = KeyValueStore()
        var persisted = 0
        s.onMutation = { _ in persisted += 1 }
        let c1 = try s.set(["a": "1"])
        #expect(c1["a"] == StorageChange(oldValue: nil, newValue: "1"))
        #expect(try s.set(["a": "1"]).isEmpty) // unchanged: no event
        #expect(s.remove(["a"])["a"]?.oldValue == "1")
        #expect(persisted == 2)
    }

    @Test func sealedRoundTripAndTamper() throws {
        let dir = try tempDir()
        let file = SealedFile(url: dir.appendingPathComponent("s.sealed"), key: SymmetricKey(size: .bits256))
        try file.write(["limenn.settings": #"{"a":1}"#])
        #expect(try file.read() == ["limenn.settings": #"{"a":1}"#])
        let raw = try Data(contentsOf: file.url)
        #expect(raw.range(of: Data("limenn.settings".utf8)) == nil) // not plaintext
        var bad = raw
        bad[bad.count - 1] ^= 0xFF
        try bad.write(to: file.url)
        #expect(throws: SealedFile.Failure.self) { try file.read() }
        let other = SealedFile(url: dir.appendingPathComponent("s.sealed"), key: SymmetricKey(size: .bits256))
        try raw.write(to: file.url)
        #expect(throws: SealedFile.Failure.self) { try other.read() }
        let perms = try FileManager.default.attributesOfItem(atPath: file.url.path)[.posixPermissions] as? Int
        #expect(perms == 0o600)
    }
}

@Suite struct ConfinedFolderTests {
    let dir: URL
    let folder: ConfinedFolder
    init() throws {
        dir = try tempDir()
        let root = dir.appendingPathComponent("vault")
        try FileManager.default.createDirectory(at: root.appendingPathComponent("sub"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent(".git"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent("limenn-prepared"), withIntermediateDirectories: true)
        try "a".write(to: root.appendingPathComponent("a.pdf"), atomically: true, encoding: .utf8)
        try "b".write(to: root.appendingPathComponent("sub/b.docx"), atomically: true, encoding: .utf8)
        try "x".write(to: root.appendingPathComponent(".git/config"), atomically: true, encoding: .utf8)
        try "p".write(to: root.appendingPathComponent("limenn-prepared/a.pdf.txt"), atomically: true, encoding: .utf8)
        try "secret".write(to: dir.appendingPathComponent("secret.txt"), atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("link.txt"), withDestinationURL: dir.appendingPathComponent("secret.txt"))
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("outside"), withDestinationURL: dir)
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("limenn-prepared/evil"), withDestinationURL: dir)
        folder = ConfinedFolder(root: root)
    }

    @Test func listsOnlyDocuments() throws {
        #expect(try folder.list().map(\.path) == ["a.pdf", "sub/b.docx"])
    }

    @Test(arguments: ["../secret.txt", "/etc/passwd", "sub/../../secret.txt", "link.txt", "outside/secret.txt", "", "a\0b", "./a.pdf"])
    func refusesEscapes(_ path: String) {
        #expect(throws: (any Error).self) { try folder.read(path) }
    }

    @Test func cacheAndPrepared() throws {
        try folder.writeCache("index.json", "{}")
        #expect(try folder.readCache("index.json") == "{}")
        #expect(throws: ConfinedFolder.Failure.self) { try folder.writeCache("../x.json", "") }
        #expect(throws: ConfinedFolder.Failure.self) { try folder.writeCache("a/b.json", "") }
        try folder.writePrepared("sub/b.docx", "clean")
        #expect(FileManager.default.fileExists(atPath: folder.root.appendingPathComponent("limenn-prepared/sub/b.docx.txt").path))
        #expect(throws: (any Error).self) { try folder.writePrepared("../../escape", "x") }
        #expect(throws: (any Error).self) { try folder.writePrepared("evil/escape", "x") }
        #expect(!FileManager.default.fileExists(atPath: dir.appendingPathComponent("escape.txt").path))
    }
}
