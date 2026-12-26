import Foundation

public typealias TextEdit = ListContinuation.Edit

public extension ListContinuation.Edit {
    func applied(to text: String) -> String { (text as NSString).replacingCharacters(in: range, with: self.text) }
}

/// Someone to mention or a post to link to, offered while writing. Picking it makes `edit`.
public struct Suggestion: Equatable, Sendable {
    public var title: String
    public var detail: String
    public var edit: TextEdit
}

/// Links to the site's own posts, written like a wiki's: `[[` and part of a post's name offers the posts it could be.
/// Picking one, or closing the brackets on a post's exact name, turns it into an ordinary link, so nothing that reads
/// the post later needs to know about wiki links. Keep the rules the same as the Android core's PostLinks.
public struct PostLinks: Sendable {
    private struct Entry: Sendable {
        var post: Post
        var label: String
        var name: String
        var words: String
    }

    private let entries: [Entry]

    /// Reads every post, so make it away from the main thread.
    public init(_ posts: [Post]) {
        // Likes, photos without words and the like have no name to type. A draft has no address to link to yet.
        entries = posts.compactMap { post in
            guard !post.isDraft else { return nil }
            let label = Self.label(post)
            return label.isEmpty ? nil : Entry(post: post, label: label, name: Self.fold(label), words: Self.fold(String(post.text.prefix(400))))
        }
    }

    /// The link being typed at the caret: from its `[[` to the caret. `label` is what follows a `|`.
    public struct Query: Equatable, Sendable {
        public var range: NSRange
        public var name: String
        public var label: String?
    }

    /// Posts that match what was typed, best first: names that start with it, then names with a word that does, then text.
    public func matching(_ name: String, limit: Int = 8) -> [Post] {
        let query = Self.fold(name.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !query.isEmpty else { return entries.prefix(limit).map(\.post) }
        let terms = query.split(whereSeparator: \.isWhitespace).map(String.init)
        var ranks: [[Post]] = [[], [], [], []]
        for entry in entries {
            if entry.name.hasPrefix(query) { ranks[0].append(entry.post) }
            else if terms.allSatisfy({ Self.startsWord(entry.name, $0) }) { ranks[1].append(entry.post) }
            else if terms.allSatisfy({ entry.name.contains($0) }) { ranks[2].append(entry.post) }
            else if terms.allSatisfy({ Self.startsWord(entry.words, $0) }) { ranks[3].append(entry.post) }
            if ranks[0].count >= limit { break }
        }
        return Array(ranks.joined().prefix(limit))
    }

    /// What to offer at the caret (a UTF-16 offset), or nothing when no link is being typed there.
    public func suggestions(in text: String, caret: Int, markdown: Bool, limit: Int = 8) -> [Suggestion] {
        guard let query = Self.query(in: text, caret: caret) else { return [] }
        return matching(query.name, limit: limit).map {
            Suggestion(title: Self.label($0), detail: $0.url.path, edit: Self.insert($0, into: text, replacing: query, markdown: markdown))
        }
    }

    /// The edit for brackets just closed on the exact name of one post, or nil.
    public func closed(in text: String, caret: Int, markdown: Bool) -> TextEdit? {
        let string = text as NSString
        guard caret >= 2, caret <= string.length, string.substring(with: NSRange(location: caret - 2, length: 2)) == "]]",
              let query = Self.query(in: text, caret: caret - 2) else { return nil }
        let name = Self.fold(query.name.trimmingCharacters(in: .whitespacesAndNewlines))
        let found = name.isEmpty ? [] : entries.filter { $0.name == name }
        guard found.count == 1 else { return nil }
        return Self.insert(found[0].post, into: text, replacing: query, markdown: markdown)
    }

    /// The post's name, or its first words when it has none.
    public static func label(_ post: Post) -> String {
        func squeeze(_ value: Substring) -> String { value.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        let name = squeeze(post.name[...])
        if !name.isEmpty { return name }
        let line = squeeze(post.text.split(whereSeparator: \.isNewline).first { !$0.allSatisfy(\.isWhitespace) } ?? "")
        guard line.count > 60 else { return line }
        var cut = line.prefix(60)
        if let space = cut.lastIndex(of: " ") { cut = cut[..<space] }
        while let last = cut.last, ",;:. ".contains(last) { cut.removeLast() }
        return cut + "…"
    }

    public static func query(in text: String, caret: Int) -> Query? {
        let string = text as NSString
        guard caret >= 2, caret <= string.length else { return nil }
        let start = string.range(of: "[[", options: [.backwards, .literal], range: NSRange(location: 0, length: caret)).location
        guard start != NSNotFound, caret - start <= 202 else { return nil }
        // `![[` embeds a file in Obsidian, and `[[ ` is a shell test.
        if start > 0, string.substring(with: NSRange(location: start - 1, length: 1)) == "!" { return nil }
        let range = NSRange(location: start, length: caret - start)
        let typed = string.substring(with: NSRange(location: start + 2, length: caret - start - 2))
        guard !typed.hasPrefix(" "), !typed.contains(where: { $0.isNewline || $0 == "[" || $0 == "]" }) else { return nil }
        guard let bar = typed.firstIndex(of: "|") else { return Query(range: range, name: typed) }
        let label = typed[typed.index(after: bar)...].trimmingCharacters(in: .whitespaces)
        return Query(range: range, name: String(typed[..<bar]), label: label.isEmpty ? nil : label)
    }

    /// The link that replaces what was typed: Markdown, or in plain text only the address.
    static func insert(_ post: Post, into text: String, replacing query: Query, markdown: Bool) -> TextEdit {
        let string = text as NSString
        var range = query.range
        let end = NSMaxRange(range)
        if end + 2 <= string.length, string.substring(with: NSRange(location: end, length: 2)) == "]]" { range.length += 2 }
        let link = markdown ? Self.markdown(query.label ?? label(post), post.url.absoluteString) : post.url.absoluteString
        return TextEdit(range: range, text: link, caret: range.location + (link as NSString).length)
    }

    /// A Markdown link whose label and address can't end it early.
    public static func markdown(_ label: String, _ url: String) -> String {
        let name = label.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "[", with: "\\[").replacingOccurrences(of: "]", with: "\\]")
        let address = url.replacingOccurrences(of: "(", with: "%28").replacingOccurrences(of: ")", with: "%29").replacingOccurrences(of: " ", with: "%20")
        return "[\(name)](\(address))"
    }

    private static func fold(_ value: String) -> String {
        value.folding(options: [.diacriticInsensitive, .caseInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US_POSIX"))
    }

    private static func startsWord(_ text: String, _ term: String) -> Bool {
        var from = text.startIndex
        while let found = text.range(of: term, options: .literal, range: from..<text.endIndex) {
            if found.lowerBound == text.startIndex { return true }
            let ahead = text[text.index(before: found.lowerBound)]
            if !ahead.isLetter && !ahead.isNumber { return true }
            from = text.index(after: found.lowerBound)
        }
        return false
    }
}

/// What to offer while a post is written: the site's posts after `[[`, and followed accounts after `@`.
public struct WritingHelp: Sendable {
    private let links: PostLinks
    private let follows: [FollowedAccount]
    private let markdown: Bool

    public init(links: PostLinks, follows: [FollowedAccount], markdown: Bool) { self.links = links; self.follows = follows; self.markdown = markdown }

    public func suggestions(in text: String, caret: Int) -> [Suggestion] {
        let posts = links.suggestions(in: text, caret: caret, markdown: markdown)
        return posts.isEmpty ? mentions(in: text, caret: caret) : posts
    }

    public func closed(in text: String, caret: Int) -> TextEdit? { links.closed(in: text, caret: caret, markdown: markdown) }

    private func mentions(in text: String, caret: Int) -> [Suggestion] {
        guard caret >= 0, caret <= text.utf16.count else { return [] }
        let cursor = String.Index(utf16Offset: caret, in: text)
        // Inside an emoji or an accented letter there is no caret.
        guard cursor.samePosition(in: text) != nil, let mention = SocialText.mentionQuery(text, cursor: cursor) else { return [] }
        let range = NSRange(mention.range, in: text)
        let spaced = cursor < text.endIndex && text[cursor].isWhitespace
        return SocialText.suggestions(mention.query, in: follows, services: SocialService.allCases)
            // A handle typed in full needs no help.
            .filter { $0.handle.lowercased() != mention.query }
            .map { account in
                let handle = "@" + account.handle + (spaced ? "" : " ")
                return Suggestion(title: account.name, detail: "@" + account.handle,
                                  edit: TextEdit(range: range, text: handle, caret: range.location + (handle as NSString).length + (spaced ? 1 : 0)))
            }
    }
}
