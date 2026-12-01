import Foundation

/// Text written for a new post's copies on Bluesky and Mastodon. Left empty, the server writes
/// its own: the post's text, shortened to fit, with a link back.
/// https://github.com/otso-run/otso/blob/main/specs/protocols/micropub-syndication-threads.md
public struct SocialCopy: Codable, Equatable, Sendable {
    /// The thread every network gets, one entry per post, while `separate` is off.
    public var shared: [String] = []
    /// Each network's own thread, keyed by syndication target uid, while `separate` is on.
    public var targets: [String: [String]] = [:]
    /// Whether each network has its own text.
    public var separate = false
    /// Whether the last post ends with a link to the post, which the server fills in.
    public var linkBack = true

    public init() {}

    /// Stands for the post's address until the server knows it.
    public static let defaultPlaceholder = "{link}"

    /// The posts written for a target, as edited. Empty means the server's default text.
    public func posts(for uid: String) -> [String] { separate ? (targets[uid] ?? []) : shared }

    /// Sets the posts for a target, or for every network while shared.
    public mutating func set(_ posts: [String], for uid: String?) {
        if separate, let uid { targets[uid] = posts } else { shared = posts }
    }

    /// The written posts, trimmed, or nothing when every post is empty.
    public static func written(_ posts: [String]) -> [String]? {
        let trimmed = posts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        return trimmed.contains(where: { !$0.isEmpty }) ? trimmed : nil
    }

    /// True when no network has written text, so the server writes its own.
    public var isEmpty: Bool {
        separate ? targets.values.allSatisfy { SocialCopy.written($0) == nil } : SocialCopy.written(shared) == nil
    }

    /// A problem that stops the post being sent, such as an empty post in the middle of a thread.
    public func problem(for uids: [String], support: ThreadSupport) -> String? {
        for uid in separate ? uids : [uids.first ?? ""] {
            guard let posts = SocialCopy.written(posts(for: uid)) else { continue }
            if posts.contains(where: \.isEmpty) { return "Every post of the thread needs text, or remove the empty one." }
            if posts.count > support.maxPosts { return "A thread can have at most \(support.maxPosts) posts." }
        }
        return nil
    }

    /// The post properties that carry the written text, for the targets chosen.
    /// A network with nothing written is left out, so it gets the server's text.
    public func properties(for uids: [String], support: ThreadSupport) -> [String: JSONValue] {
        func values(_ posts: [String]) -> JSONValue? {
            guard var posts = SocialCopy.written(posts) else { return nil }
            if linkBack, let placeholder = support.linkPlaceholder { posts[posts.count - 1] += "\n\n" + placeholder }
            return .array(posts.map(JSONValue.string))
        }
        guard !uids.isEmpty else { return [:] }
        if !separate { return values(shared).map { [support.property: $0] } ?? [:] }
        var properties: [String: JSONValue] = [:]
        for uid in uids { if let property = support.targetProperties[uid], let value = values(targets[uid] ?? []) { properties[property] = value } }
        return properties
    }
}

public extension ThreadSupport {
    /// Whether each network can be given its own text: the server names a property for each target.
    func separates(_ uids: [String]) -> Bool { !uids.isEmpty && uids.allSatisfy { targetProperties[$0] != nil } }
}

public extension SocialText {
    /// An address as long as the post's will likely be, for counting before the post exists:
    /// the site, a date path and a slug.
    static func likelyLink(site: URL?) -> String {
        let base = (site?.absoluteString ?? "https://example.com").replacingOccurrences(of: #"/+$"#, with: "", options: .regularExpression)
        return base + "/2026/12/01/" + String(repeating: "x", count: 24) + "/"
    }

    /// Characters in one written post, counting the link back the server adds to the last one.
    static func count(_ text: String, for service: SocialService, linking link: String?) -> Int {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let link else { return count(trimmed, for: service) }
        return count(trimmed.isEmpty ? link : trimmed + "\n\n" + link, for: service)
    }

    /// What the server writes when nothing is written: the post's title and text, and a link back.
    /// The count is of that whole text, so it can run over: then the server shortens it with …
    static func defaultCount(title: String, text: String, link: String, for service: SocialService) -> Int {
        let source = [title, text].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: "\n\n")
        return count(source.isEmpty ? link : source + "\n\n" + link, for: service)
    }
}

public extension ThreadSplitter {
    /// Splits a new post's text for a thread whose last post the server ends with a link,
    /// so the room the link takes is kept free.
    static func split(_ text: String, reservingLink link: String?, fits: (String) -> Bool) -> [String] {
        guard let link else { return split(text, fits: fits) }
        var posts = split(text, fits: fits)
        guard let last = posts.popLast() else { return [] }
        // The last post must still fit once the link is added; when it doesn't, split it again with that room kept.
        func fitsWithLink(_ post: String) -> Bool { fits(post + "\n\n" + link) }
        posts += fitsWithLink(last) ? [last] : split(last, fits: fitsWithLink)
        return posts
    }
}

public extension Draft {
    /// The text the server builds the default social copy from: the title and the body as plain text.
    var socialSource: (title: String, text: String) {
        (title, isHTML ? HTML.text(content) : content)
    }
}
