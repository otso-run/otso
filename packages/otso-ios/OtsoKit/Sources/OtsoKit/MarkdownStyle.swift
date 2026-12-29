import Foundation
import Markdown

/// A stretch of Markdown source that the editor shows with formatting, in UTF-16 offsets.
public struct MarkdownSpan: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case heading(Int), quote, codeBlock
        case strong, emphasis, strikethrough, code, link
        /// Words marked as someone else's, such as an AI's in `<ai>`.
        case aside
        /// Syntax such as `**`, `#` or `](url)`, shown faded.
        case marker
        /// The `-`, `*` or `+` of a list item, which can be shown as a bullet.
        case bullet
        /// A list item's line up to its words: indent, bullet or number.
        case itemStart
        /// A `---` between parts of a post.
        case rule
        /// A picture or video, with all of its source.
        case figure(PostFigure)
    }
    public var kind: Kind
    public var range: NSRange
    /// For syntax that can be hidden: the formatted words it belongs to, itself included. It has to show
    /// while the caret is in them, to be edited. Nil for syntax that always shows, such as a list's number.
    public var within: NSRange?
    public init(_ kind: Kind, _ range: NSRange, within: NSRange? = nil) { self.kind = kind; self.range = range; self.within = within }
}

/// Finds the formatting in Markdown source so it can be styled in place, leaving the text as it is.
public enum MarkdownStyle {
    public static func spans(in source: String) -> [MarkdownSpan] {
        guard !source.isEmpty else { return [] }
        // A text view's string is an NSString underneath, which is several times slower to walk by UTF-8.
        var source = source
        source.makeContiguousUTF8()
        var walker = Walker(source: source)
        walker.visit(Document(parsing: source))
        return walker.spans + InlineHTML.spans(in: source, skipping: walker.literal)
    }
}

/// Turns swift-markdown's line and UTF-8 column positions into UTF-16 offsets.
private struct Locator {
    let lines: [Substring]
    let starts: [Int]
    let length: Int

    init(_ source: String) {
        var lines: [Substring] = [], starts: [Int] = [], offset = 0
        for line in source.split(separator: "\n", omittingEmptySubsequences: false) {
            lines.append(line); starts.append(offset); offset += line.utf16.count + 1
        }
        self.lines = lines; self.starts = starts; length = source.utf16.count
    }

    /// `block` is the start of the paragraph or heading an inline node is in. cmark gives inline columns
    /// on that block's later lines as if each line's text began at the block's first column, so those are
    /// moved to where the line's text really begins: after any `>` markers and indent.
    func offset(_ location: SourceLocation, in block: SourceLocation? = nil) -> Int {
        let line = location.line - 1
        guard line >= 0 else { return 0 }
        guard line < lines.count else { return length }
        let text = lines[line]
        var column = location.column
        if let block, location.line > block.line {
            let indent = text.utf8.prefix { $0 == UInt8(ascii: " ") || $0 == UInt8(ascii: "\t") || $0 == UInt8(ascii: ">") }.count
            column = indent + 1 + (location.column - block.column)
        }
        let bytes = min(max(0, column - 1), text.utf8.count)
        let index = text.utf8.index(text.utf8.startIndex, offsetBy: bytes)
        return min(length, starts[line] + text.utf16.distance(from: text.startIndex, to: index))
    }

    func range(_ range: SourceRange?, in block: SourceLocation? = nil) -> NSRange? {
        guard let range else { return nil }
        let start = offset(range.lowerBound, in: block), end = offset(range.upperBound, in: block)
        return end > start ? NSRange(location: start, length: end - start) : nil
    }
}

private struct Walker: MarkupWalker {
    let text: NSString
    let locator: Locator
    var spans: [MarkdownSpan] = []
    /// Code and pictures, whose HTML isn't formatting.
    var literal: [NSRange] = []
    /// Where the paragraph or heading being walked starts, to correct its inline positions.
    private var block: SourceLocation?
    /// The inside of the emphasis being walked. cmark can give a nested emphasis the same end as its
    /// parent when they close together, as in `**a *b***`, so children are kept within this.
    private var inside: NSRange?

    init(source: String) { text = source as NSString; locator = Locator(source) }

    private func range(_ markup: Markup) -> NSRange? {
        guard let found = locator.range(markup.range, in: markup is InlineMarkup ? block : nil) else { return nil }
        guard let inside else { return found }
        let clamped = NSIntersectionRange(found, inside)
        return clamped.length > 0 ? clamped : nil
    }

    /// A range without the spaces and line breaks at its end.
    private func trimmed(_ range: NSRange) -> NSRange {
        var range = range
        while range.length > 0, let last = Unicode.Scalar(text.character(at: NSMaxRange(range) - 1)), CharacterSet.whitespacesAndNewlines.contains(last) { range.length -= 1 }
        return range
    }

    /// Bold, italic and strikethrough: `count` delimiter characters at each end, styled between.
    private mutating func delimited(_ kind: MarkdownSpan.Kind, _ markup: Markup, count: (NSString) -> Int) {
        guard let r = range(markup) else { return descendInto(markup) }
        spans.append(MarkdownSpan(kind, r))
        let n = count(text.substring(with: r) as NSString)
        guard n > 0, r.length > n * 2 else { return descendInto(markup) }
        mark(r.location, r.location + n, within: r)
        mark(NSMaxRange(r) - n, NSMaxRange(r), within: r)
        let outer = inside
        inside = NSRange(location: r.location + n, length: r.length - n * 2)
        descendInto(markup)
        inside = outer
    }

    /// Walks a block's inline children, with their positions corrected for the block's later lines.
    private mutating func descendInline(_ markup: Markup) {
        let outer = block
        block = markup.range?.lowerBound
        descendInto(markup)
        block = outer
    }

    mutating func visitParagraph(_ paragraph: Paragraph) {
        if !figures(in: paragraph) { descendInline(paragraph) }
    }

    /// A paragraph of nothing but Markdown images, one to a line, is pictures. Images among words stay in them.
    private mutating func figures(in paragraph: Paragraph) -> Bool {
        guard paragraph.children.contains(where: { $0 is Image }),
              paragraph.children.allSatisfy({ $0 is Image || $0 is SoftBreak || $0 is LineBreak }),
              let r = range(paragraph), text.lineRange(for: NSRange(location: r.location, length: 0)).location == r.location else { return false }
        var found: [MarkdownSpan] = []
        var at = r.location
        while at < NSMaxRange(r) {
            let next = NSMaxRange(text.lineRange(for: NSRange(location: at, length: 0)))
            let line = trimmed(NSRange(location: at, length: min(next, NSMaxRange(r)) - at))
            if let figure = PostFigure(text.substring(with: line)) { found.append(MarkdownSpan(.figure(figure), line, within: line)) }
            at = max(next, at + 1)
        }
        guard found.count == paragraph.children.filter({ $0 is Image }).count else { return false }
        spans += found
        return true
    }

    /// A picture at the start of a block of HTML, and any that follow it on lines of their own.
    mutating func visitHTMLBlock(_ html: HTMLBlock) {
        guard let start = html.range.map({ locator.offset($0.lowerBound) }) else { return }
        guard text.lineRange(for: NSRange(location: start, length: 0)).location == start else { return }
        // HTML such as this runs to the next blank line.
        let rest = NSRange(location: start, length: text.length - start)
        let blank = text.range(of: #"\n[ \t]*\n"#, options: .regularExpression, range: rest)
        let end = blank.location == NSNotFound ? text.length : blank.location
        var at = start
        while at < end {
            let line = text.lineRange(for: NSRange(location: at, length: 0))
            var close = min(end, NSMaxRange(line))
            let left = NSRange(location: at, length: end - at)
            if text.substring(with: left).hasPrefix("<figure") {
                let tag = text.range(of: "</figure>", range: left)
                if tag.location != NSNotFound { close = NSMaxRange(text.lineRange(for: NSRange(location: tag.location, length: 0))) }
            }
            let r = trimmed(NSRange(location: at, length: min(close, end) - at))
            if let figure = PostFigure(text.substring(with: r)) {
                spans.append(MarkdownSpan(.figure(figure), r, within: r))
                literal.append(r)
            }
            at = max(close, at + 1)
        }
    }

    /// The part of a node not covered by its children: the syntax around them.
    private mutating func markOutside(_ markup: Markup) {
        guard let outer = range(markup) else { return }
        let inner = markup.children.compactMap { range($0) }
        guard let first = inner.map(\.location).min(), let last = inner.map({ NSMaxRange($0) }).max() else {
            // There are no words to show in its place, so it isn't hidden.
            return spans.append(MarkdownSpan(.marker, outer))
        }
        mark(outer.location, first, within: outer)
        mark(last, NSMaxRange(outer), within: outer)
    }

    private mutating func mark(_ start: Int, _ end: Int, within: NSRange? = nil) {
        if end > start { spans.append(MarkdownSpan(.marker, NSRange(location: start, length: end - start), within: within)) }
    }

    private mutating func styled(_ kind: MarkdownSpan.Kind, _ markup: Markup) {
        if let r = range(markup) { spans.append(MarkdownSpan(kind, r)) }
    }

    mutating func visitHeading(_ heading: Heading) {
        styled(.heading(heading.level), heading)
        let outer = block
        block = heading.range?.lowerBound
        markOutside(heading)
        block = outer
        descendInline(heading)
    }
    mutating func visitStrong(_ strong: Strong) { delimited(.strong, strong) { _ in 2 } }
    mutating func visitEmphasis(_ emphasis: Emphasis) { delimited(.emphasis, emphasis) { _ in 1 } }
    mutating func visitStrikethrough(_ strikethrough: Strikethrough) {
        delimited(.strikethrough, strikethrough) { source in (source as String).prefix { $0 == "~" }.count }
    }
    mutating func visitLink(_ link: Link) { styled(.link, link); markOutside(link); descendInto(link) }
    mutating func visitImage(_ image: Image) { styled(.link, image); markOutside(image) }
    mutating func visitThematicBreak(_ thematicBreak: ThematicBreak) {
        guard let r = range(thematicBreak).map(trimmed) else { return }
        spans.append(MarkdownSpan(.marker, r))
        spans.append(MarkdownSpan(.rule, r, within: r))
    }

    mutating func visitInlineCode(_ inlineCode: InlineCode) {
        guard let r = range(inlineCode) else { return }
        spans.append(MarkdownSpan(.code, r))
        literal.append(r)
        let source = text.substring(with: r)
        let ticks = source.prefix { $0 == "`" }.count
        if ticks > 0 && r.length > ticks * 2 {
            mark(r.location, r.location + ticks, within: r)
            mark(NSMaxRange(r) - ticks, NSMaxRange(r), within: r)
        }
    }

    mutating func visitCodeBlock(_ codeBlock: CodeBlock) {
        guard let r = range(codeBlock).map(trimmed) else { return }
        spans.append(MarkdownSpan(.codeBlock, r))
        literal.append(r)
        // Fence lines (``` or ~~~) are syntax; indented code has none.
        var fences: [MarkdownSpan] = []
        text.enumerateSubstrings(in: r, options: .byLines) { line, lineRange, _, _ in
            let trimmed = line?.trimmingCharacters(in: .whitespaces) ?? ""
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") { fences.append(MarkdownSpan(.marker, lineRange)) }
        }
        // Hidden only once there is code to show between them.
        if fences.count == 2, fences[0].range.location == text.lineRange(for: NSRange(location: r.location, length: 0)).location {
            for index in fences.indices { fences[index].within = r }
        }
        spans += fences
    }

    mutating func visitBlockQuote(_ blockQuote: BlockQuote) {
        if let r = range(blockQuote) {
            spans.append(MarkdownSpan(.quote, r))
            var markers: [MarkdownSpan] = []
            text.enumerateSubstrings(in: r, options: .byLines) { line, lineRange, _, _ in
                let leading = (line ?? "").prefix { $0 == " " || $0 == ">" }.utf16.count
                if leading > 0 { 
                    markers.append(MarkdownSpan(.marker, NSRange(location: lineRange.location, length: leading), within: lineRange))
                }
            }
            // A quote with no words yet keeps its marks in sight.
            if markers.allSatisfy({ $0.range == $0.within }) { for index in markers.indices { markers[index].within = nil } }
            spans += markers
        }
        descendInto(blockQuote)
    }

    mutating func visitListItem(_ listItem: ListItem) {
        // The bullet or number, up to where the item's text starts.
        if let outer = range(listItem), let first = listItem.children.compactMap({ range($0) }).first {
            mark(outer.location, first.location)
            let line = text.lineRange(for: NSRange(location: outer.location, length: 0))
            if first.location > outer.location, first.location < NSMaxRange(line) {
                spans.append(MarkdownSpan(.itemStart, NSRange(location: line.location, length: first.location - line.location)))
                let bullet = NSRange(location: outer.location, length: 1)
                if ["-", "*", "+"].contains(text.substring(with: bullet)) { spans.append(MarkdownSpan(.bullet, bullet)) }
            }
        }
        descendInto(listItem)
    }
}
