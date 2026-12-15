import Foundation

/// A copy of a post on another site, such as a Bluesky or Mastodon post made by POSSE.
public struct SyndicatedCopy: Equatable, Identifiable, Sendable {
    public var url: URL
    /// The service's name, for "Open on Bluesky".
    public var service: String
    public var id: URL { url }

    public init(url: URL) {
        self.url = url
        service = SyndicatedCopy.service(for: url)
    }

    /// The name of the service a link points to. Mastodon runs on many hosts, so its post paths identify it.
    public static func service(for url: URL) -> String {
        let host = (url.host ?? "").lowercased().replacingOccurrences(of: #"^www\."#, with: "", options: .regularExpression)
        let known = ["bsky.app": "Bluesky", "bsky.social": "Bluesky", "twitter.com": "X", "x.com": "X", "threads.net": "Threads", "threads.com": "Threads",
                     "github.com": "GitHub", "flickr.com": "Flickr", "instagram.com": "Instagram", "facebook.com": "Facebook",
                     "linkedin.com": "LinkedIn", "medium.com": "Medium", "micro.blog": "Micro.blog", "tumblr.com": "Tumblr", "youtube.com": "YouTube"]
        if let name = known[host] { return name }
        if let name = known.first(where: { host.hasSuffix("." + $0.key) })?.value { return name }
        let path = url.path
        if path.range(of: #"^/@[^/]+/\d+/?$"#, options: .regularExpression) != nil
            || path.range(of: #"^/users/[^/]+/statuses/\d+/?$"#, options: .regularExpression) != nil
            || host.contains("mastodon") || host.hasSuffix(".social") { return "Mastodon" }
        return host.isEmpty ? url.absoluteString : host
    }
}

public extension Post {
    /// Copies on other sites, one per service. A thread lists every post, first post first, so the first stands for it.
    var syndicatedCopies: [SyndicatedCopy] {
        var seen = Set<String>()
        return (syndication ?? []).filter { $0 != url }.map(SyndicatedCopy.init).filter { seen.insert($0.service).inserted }
    }

    /// The server's syndication targets this post has no copy on yet, judged by host or service name.
    func unsyndicated(_ targets: [SyndicationTarget]) -> [SyndicationTarget] {
        let copies = syndicatedCopies
        let hosts = Set(copies.compactMap { $0.url.host?.lowercased() })
        // Short names such as "X" would match too much, so those count by host only.
        let services = Set(copies.map { $0.service.lowercased() }.filter { $0.count >= 4 })
        return targets.filter { target in
            if let host = URL(string: target.uid)?.host?.lowercased(), hosts.contains(host) { return false }
            let words = (target.name + " " + target.uid).lowercased()
            return !services.contains { words.contains($0) }
        }
    }
}

public extension Payload {
    /// A Micropub update that asks the server to syndicate a published post to more targets.
    /// The targets go at the top level, beside `action`, as servers read commands there rather than in `add`.
    /// `texts` holds the text written for each target, keyed by uid, as `mp-syndicate-text`. Servers that
    /// don't know it write their own text.
    /// `clearing` names a stored thread property to delete, so the server sends one post instead.
    static func syndicate(_ url: URL, to targets: [String], texts: [String: String] = [:], clearing: String? = nil, preferences: Preferences = Preferences()) throws -> JSONValue {
        guard !targets.isEmpty else { throw OtsoError("Choose where to syndicate.") }
        var body: [String: JSONValue] = ["action": .string("update"), "url": .string(url.absoluteString),
                                         preferences.syndicationField: .array(targets.map(JSONValue.string))]
        let written = texts.filter { targets.contains($0.key) && !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if !written.isEmpty { body["mp-syndicate-text"] = .object(written.mapValues(JSONValue.string)) }
        if let clearing { body["delete"] = .array([.string(clearing)]) }
        return .object(body)
    }
}

public extension GitHubRepository {
    /// The file on github.com. HEAD stands for the repository's default branch.
    func webURL(for path: String) -> URL? {
        let parts = path.split(separator: "/").map { $0.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? String($0) }
        guard !parts.isEmpty else { return nil }
        return URL(string: "https://github.com/\(fullName)/blob/HEAD/" + parts.joined(separator: "/"))
    }
}

public extension DraftMirror {
    /// The Markdown file written for a draft, once one has been.
    func markdownPath(for id: UUID) -> String? {
        drafts[id.uuidString]?.files.keys.filter { $0.hasSuffix(".md") }.sorted().first
    }
}

/// A network where a post can be liked or reposted natively, when the site makes the like or repost there.
public enum SocialNetwork: String, Equatable, Sendable {
    case bluesky = "Bluesky"
    case mastodon = "Mastodon"

    /// The network a link to one post belongs to: a Bluesky post on bsky.app, or a fediverse post
    /// (Mastodon and GoToSocial, Pleroma and Akkoma, Misskey). Any other link, and a profile, is nil.
    public static func of(post url: URL) -> SocialNetwork? {
        guard url.scheme == "https", let host = url.host?.lowercased() else { return nil }
        let path = url.path
        func matches(_ pattern: String) -> Bool { path.range(of: pattern, options: .regularExpression) != nil }
        if host == "bsky.app" || host == "www.bsky.app" { return matches(#"^/profile/[^/]+/post/[A-Za-z0-9._:~-]+/?$"#) ? .bluesky : nil }
        if matches(#"^/@[^/]+/(statuses/)?[A-Za-z0-9]+/?$"#) || matches(#"^/users/[^/]+/statuses/[A-Za-z0-9]+/?$"#) || matches(#"^/(notice|objects|notes)/[A-Za-z0-9-]+/?$"#) { return .mastodon }
        return nil
    }

    /// The server's syndication targets on this network, judged by service, name and uid.
    public func targets(in targets: [SyndicationTarget]) -> [SyndicationTarget] {
        let words: [String] = self == .bluesky ? ["bluesky", "bsky"] : ["mastodon", "fediverse", "fedi", "activitypub"]
        return targets.filter { target in
            let text = [target.service ?? "", target.name, target.uid].joined(separator: " ").lowercased()
            if words.contains(where: text.contains) { return true }
            // A Mastodon target is often named by the account's address, such as https://example.social/@me.
            if self == .mastodon, let url = URL(string: target.uid), url.scheme == "https", url.host != nil {
                return SocialNetwork.of(post: url) == .mastodon || url.path.range(of: #"^/@[^/]+/?$"#, options: .regularExpression) != nil
            }
            return false
        }
    }
}

public extension Draft {
    /// The network the draft's link is a post on, for a draft that responds to a link.
    var socialNetwork: SocialNetwork? {
        guard [.like, .repost, .reply, .bookmark].contains(kind), let url = URL(string: target.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        return SocialNetwork.of(post: url)
    }

    /// Turns the draft into a like or repost of its link, copied only to the network the link's post is on,
    /// so the site likes or reposts it there. Words, a title and photos don't belong on a like, so they go.
    mutating func makeActivity(_ kind: PostKind, targets: [SyndicationTarget], preferences: Preferences = Preferences()) {
        let network = socialNetwork
        prepare(for: kind, preferences: preferences)
        title = ""
        content = ""
        fields["summary"] = nil
        fields["photo-url"] = nil
        attachments = []
        socialCopy = nil
        if let network, visibility.isEmpty || visibility == "public" {
            syndication = network.targets(in: targets).map(\.uid)
        }
    }
}
