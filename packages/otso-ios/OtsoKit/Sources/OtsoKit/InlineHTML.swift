import Foundation

/// Finds pairs of HTML tags such as `<em>…</em>` in Markdown, so the editor can show what they do.
enum InlineHTML {
    /// The tags the editor shows, and what each does to the words in it; the ones with none are only faded.
    private static let kinds: [String: MarkdownSpan.Kind?] = [
        "strong": .strong, "b": .strong, "em": .emphasis, "i": .emphasis, "cite": .emphasis,
        "s": .strikethrough, "del": .strikethrough, "strike": .strikethrough,
        "code": .code, "a": .link, "ai": .aside, "blockquote": .quote, "p": nil,
        "h1": .heading(1), "h2": .heading(2), "h3": .heading(3), "h4": .heading(4), "h5": .heading(5), "h6": .heading(6),
    ]
    /// Tags that go around whole paragraphs, so their pair may be past a blank line.
    private static let wide: Set<String> = ["ai", "blockquote"]

    private static let tag = try! NSRegularExpression(pattern: #"(?<!\\)<(/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z][a-zA-Z0-9:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=]+))?)*)\s*>"#)

    /// `skipping` are the places where HTML is only text, such as code, or is shown another way.
    static func spans(in source: String, skipping: [NSRange]) -> [MarkdownSpan] {
        guard source.contains("</") else { return [] }
        let text = source as NSString
        var spans: [MarkdownSpan] = [], open: [(name: String, range: NSRange)] = []
        for match in tag.matches(in: source, range: NSRange(location: 0, length: text.length)) {
            let name = text.substring(with: match.range(at: 2)).lowercased()
            guard let kind = kinds[name], !skipping.contains(where: { NSIntersectionRange($0, match.range).length > 0 }) else { continue }
            guard match.range(at: 1).length > 0 else { open.append((name, match.range)); continue }
            guard let index = open.lastIndex(where: { $0.name == name }) else { continue }
            let start = open[index].range
            open.removeSubrange(index...)
            let inside = NSRange(location: NSMaxRange(start), length: match.range.location - NSMaxRange(start))
            let words = text.substring(with: inside)
            // Nothing to show in an empty pair, and a pair that runs past its paragraph isn't one.
            guard !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  wide.contains(name) || words.range(of: #"\n[ \t]*\n"#, options: .regularExpression) == nil else { continue }
            let whole = NSUnionRange(start, match.range)
            if let kind { spans.append(MarkdownSpan(kind, whole)) }
            spans.append(MarkdownSpan(.marker, start, within: whole))
            spans.append(MarkdownSpan(.marker, match.range, within: whole))
        }
        return spans
    }
}
