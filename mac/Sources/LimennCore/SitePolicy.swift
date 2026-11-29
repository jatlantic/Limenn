import Foundation

/// A chat site limenn can send through. Adding a provider = one entry in `SitePolicy.sites` plus an adapter in
/// `src/content/adapters/` (the DOM selectors). Tab ids are fixed so the shared router can keep referring to them.
public struct ChatSite: Hashable, Sendable {
    public let id: String
    public let label: String
    /// Hosts the site's own pages live on (exact host or any subdomain of it).
    public let hosts: [String]
    public let newChatURL: URL
    public let tabID: Int
    /// Hosts the site's sign-in may pass through (identity providers), allowed in the main frame and in pop-ups.
    public let signInHosts: [String]
    /// Stable identifier of the site's own persistent cookie store (its sign-in), separate from the other sites.
    public let dataStoreID: UUID

    public func owns(_ url: URL) -> Bool {
        url.scheme == "https" && SitePolicy.hostMatches(url.host, hosts)
    }
}

public enum NavigationDecision: Equatable, Sendable {
    case allow
    /// A link the user clicked that leads elsewhere: open it in the default browser, not in limenn.
    case openExternally
    case cancel
}

public enum SitePolicy {
    static let commonSignIn = [
        "accounts.google.com", "appleid.apple.com", "login.microsoftonline.com", "login.live.com",
        "challenges.cloudflare.com",
    ]

    public static let sites: [ChatSite] = [
        ChatSite(
            id: "chatgpt", label: "ChatGPT", hosts: ["chatgpt.com", "chat.openai.com"],
            newChatURL: URL(string: "https://chatgpt.com/")!, tabID: 1,
            signInHosts: ["auth.openai.com", "auth0.openai.com", "openai.com"] + commonSignIn,
            dataStoreID: UUID(uuidString: "6B1E3C52-6A0F-4C8E-9D1F-0C6E2B7A9001")!),
        ChatSite(
            id: "claude", label: "Claude", hosts: ["claude.ai"],
            newChatURL: URL(string: "https://claude.ai/new")!, tabID: 2,
            signInHosts: ["anthropic.com"] + commonSignIn,
            dataStoreID: UUID(uuidString: "6B1E3C52-6A0F-4C8E-9D1F-0C6E2B7A9002")!),
        ChatSite(
            id: "grok", label: "Grok", hosts: ["grok.com"],
            newChatURL: URL(string: "https://grok.com/")!, tabID: 3,
            signInHosts: ["x.ai", "x.com", "twitter.com"] + commonSignIn,
            dataStoreID: UUID(uuidString: "6B1E3C52-6A0F-4C8E-9D1F-0C6E2B7A9003")!),
    ]

    public static func site(id: String) -> ChatSite? { sites.first { $0.id == id } }
    public static func site(tabID: Int) -> ChatSite? { sites.first { $0.tabID == tabID } }
    /// The site whose own pages this URL is on (sign-in hosts don't count).
    public static func site(for url: URL) -> ChatSite? { sites.first { $0.owns(url) } }

    /// Exact host or a subdomain of one of `hosts` (case-insensitive). "evilchatgpt.com" does not match "chatgpt.com".
    public static func hostMatches(_ host: String?, _ hosts: [String]) -> Bool {
        guard let host = host?.lowercased(), !host.isEmpty else { return false }
        return hosts.contains { host == $0 || host.hasSuffix("." + $0) }
    }

    /// Where a chat view may go. The main frame stays on the site and its sign-in providers; anything else the user
    /// clicks opens in the default browser. Sub-frames (captchas, payment, embedded media) may load over https:
    /// limenn's script only ever runs in the main frame of the site itself.
    public static func decide(_ url: URL, site: ChatSite, mainFrame: Bool, userClicked: Bool) -> NavigationDecision {
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "about" || scheme == "blob" || scheme == "data" { return mainFrame && scheme != "about" ? .cancel : .allow }
        if scheme != "https" {
            return mainFrame && userClicked && (scheme == "http" || scheme == "mailto") ? .openExternally : .cancel
        }
        if !mainFrame { return .allow }
        if site.owns(url) || hostMatches(url.host, site.signInHosts) { return .allow }
        return userClicked ? .openExternally : .cancel
    }

    /// Pop-up windows a site may open inside limenn: only its own pages and its sign-in providers.
    public static func allowsPopup(_ url: URL, site: ChatSite) -> Bool {
        url.scheme == "https" && (site.owns(url) || hostMatches(url.host, site.signInHosts))
    }
}
