import Foundation

/// A picture or video in a post's text: `<figure><img …><figcaption>…</figcaption></figure>`, an `<img>` by itself,
/// or a Markdown image on a line of its own. The editor draws it; anything it couldn't write back as it was
/// (other attributes, several pictures, unknown classes) isn't read as one, and stays text.
public struct PostFigure: Equatable, Sendable {
    /// `full` is as wide as the text, `right` sits beside it where there is room, `narrow` is for phone screenshots.
    public enum Align: String, CaseIterable, Sendable { case full, right, narrow }
    private enum Form: Sendable { case figure, tag, markdown }

    public var src: String
    public var alt: String
    /// Text with links, emphasis and code as HTML. Empty for none.
    public var caption: String
    public var align: Align
    /// Its size in pixels, where the post says, so its room is there before it loads.
    public var width: Int?
    public var height: Int?
    private var form = Form.figure

    public init(src: String, alt: String = "", caption: String = "", align: Align = .full, width: Int? = nil, height: Int? = nil) {
        self.src = src; self.alt = alt; self.caption = caption; self.align = align; self.width = width; self.height = height
    }

    /// Whether its address is a video file, which the site plays in place even from an `<img>`.
    public var isVideo: Bool {
        let path = src.prefix { $0 != "?" && $0 != "#" }.lowercased()
        return [".mp4", ".m4v", ".mov", ".webm"].contains { path.hasSuffix($0) }
    }

    /// Its caption as plain words.
    public var captionText: String {
        Self.decode(caption.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression))
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    // MARK: Reading

    private static let figure = try! NSRegularExpression(pattern: #"^<figure(?:\s+class="([^"]*)")?\s*>\s*<img\s+([^>]*?)\s*/?>\s*(?:<figcaption>([\s\S]*?)</figcaption>\s*)?</figure>$"#)
    private static let tag = try! NSRegularExpression(pattern: #"^<img\s+([^>]*?)\s*/?>$"#)
    private static let markdown = try! NSRegularExpression(pattern: #"^!\[((?:[^\]\\\n]|\\.)*)\]\(([^()\s<>]+)\)$"#)
    private static let attribute = try! NSRegularExpression(pattern: #"\G([a-z-]+)="([^"]*)"\s*"#)

    /// Reads a picture from its source, or nil when it is anything but one the editor can write back.
    public init?(_ source: String) {
        let source = source.trimmingCharacters(in: .whitespacesAndNewlines)
        if let parts = Self.groups(Self.markdown, source) {
            // Markdown reads `&copy;` as a character, which would be lost in writing it back.
            guard Self.references(in: source).isEmpty else { return nil }
            self.init(src: parts[1], alt: parts[0].replacingOccurrences(of: #"\\([\\\[\]])"#, with: "$1", options: .regularExpression))
            form = .markdown
        } else if let parts = Self.groups(Self.tag, source) {
            self.init(attributes: parts[0], caption: "", align: .full)
            form = .tag
        } else if let parts = Self.groups(Self.figure, source) {
            let align: Align
            switch Set(parts[0].split(whereSeparator: \.isWhitespace)) {
            case []: align = .full
            case ["align-right"]: align = .right
            case ["align-right", "narrow"]: align = .narrow
            default: return nil
            }
            guard parts[2].range(of: #"</?(figure|img|p|div|figcaption)\b"#, options: [.regularExpression, .caseInsensitive]) == nil else { return nil }
            self.init(attributes: parts[1], caption: parts[2].trimmingCharacters(in: .whitespacesAndNewlines), align: align)
        } else { return nil }
    }

    private init?(attributes: String, caption: String, align: Align) {
        let text = attributes as NSString
        var found: [String: String] = [:], end = 0
        for match in Self.attribute.matches(in: attributes, range: NSRange(location: 0, length: text.length)) {
            let value = text.substring(with: match.range(at: 2))
            guard Self.references(in: value).allSatisfy({ Self.character($0) != nil }) else { return nil }
            found[text.substring(with: match.range(at: 1))] = Self.decode(value)
            end = NSMaxRange(match.range)
        }
        guard end == text.length, let src = found["src"], !src.isEmpty,
              Set(found.keys).isSubset(of: ["src", "alt", "width", "height"]) else { return nil }
        self.init(src: src, alt: found["alt"] ?? "", caption: caption, align: align)
        if found["width"] != nil || found["height"] != nil {
            guard let width = found["width"].flatMap({ Int($0) }), let height = found["height"].flatMap({ Int($0) }), width > 0, height > 0 else { return nil }
            self.width = width; self.height = height
        }
    }

    // MARK: Writing

    /// Its source, in the form it was read from. Markdown and a bare `<img>` can't say where a picture
    /// sits nor caption it, so with either it is written as a `<figure>`.
    public var source: String {
        let plain = caption.isEmpty && align == .full
        if form == .markdown && plain && width == nil && src.range(of: #"[()\s<>]"#, options: .regularExpression) == nil {
            let words = alt.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            return "![\(words.replacingOccurrences(of: #"[\\\[\]]"#, with: #"\\$0"#, options: .regularExpression))](\(src))"
        }
        var size = ""
        if let width, let height { size = " width=\"\(width)\" height=\"\(height)\"" }
        let image = "<img src=\"\(Self.encode(src))\" alt=\"\(Self.encode(Self.oneLine(alt)))\"\(size)>"
        if form == .tag && plain { return image }
        let kind = align == .full ? "" : (align == .right ? " class=\"align-right\"" : " class=\"align-right narrow\"")
        // A blank line would end the HTML, so a caption stays on one line.
        let words = Self.oneLine(caption)
        return "<figure\(kind)>\(image)\(words.isEmpty ? "" : "<figcaption>\(words)</figcaption>")</figure>"
    }

    /// The edit that puts `figure` in place of the picture at `range`, or takes that picture out (nil).
    public static func edit(_ text: String, _ range: NSRange, to figure: PostFigure?) -> (range: NSRange, source: String) {
        let text = text as NSString
        func isBlank(_ line: NSRange) -> Bool { text.substring(with: line).allSatisfy(\.isWhitespace) }
        let after = NSMaxRange(text.lineRange(for: range))
        guard let figure else {
            // Its line goes with it, and the blank lines after, unless they end the paragraph of the line before.
            let start = text.lineRange(for: range).location
            let isApart = start == 0 || isBlank(text.lineRange(for: NSRange(location: start - 1, length: 0)))
            var range = range
            while NSMaxRange(range) < text.length, text.character(at: NSMaxRange(range)) == 10 {
                range.length += 1
                if !isApart { break }
            }
            return (range, "")
        }
        var source = figure.source
        // HTML runs to the next blank line, so without one it would take in the lines after a Markdown image.
        if source.hasPrefix("<"), !text.substring(with: range).hasPrefix("<"), after < text.length,
           !isBlank(text.lineRange(for: NSRange(location: after, length: 0))) { source += "\n" }
        return (range, source)
    }

    private static func oneLine(_ text: String) -> String {
        text.replacingOccurrences(of: #"\s*\n\s*"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }

    private static func groups(_ pattern: NSRegularExpression, _ source: String) -> [String]? {
        let text = source as NSString
        guard let match = pattern.firstMatch(in: source, range: NSRange(location: 0, length: text.length)) else { return nil }
        return (1..<match.numberOfRanges).map { match.range(at: $0).location == NSNotFound ? "" : text.substring(with: match.range(at: $0)) }
    }

    private static let reference = try! NSRegularExpression(pattern: "&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);")
    private static let named = ["quot": "\"", "lt": "<", "gt": ">", "apos": "'", "amp": "&"]

    /// The names or numbers of the character references in some HTML, such as `amp` and `#39`.
    private static func references(in text: String) -> [String] {
        reference.matches(in: text, range: NSRange(location: 0, length: (text as NSString).length)).map { (text as NSString).substring(with: $0.range(at: 1)) }
    }

    /// What a reference stands for, or nil for one this doesn't know. Browsers read control numbers their own way.
    private static func character(_ name: String) -> String? {
        guard name.hasPrefix("#") else { return named[name] }
        let digits = name.dropFirst()
        let number = digits.lowercased().hasPrefix("x") ? UInt32(digits.dropFirst(), radix: 16) : UInt32(digits)
        guard let number, number >= 32, !(127...159).contains(number) else { return nil }
        return Unicode.Scalar(number).map { String(Character($0)) }
    }

    private static func decode(_ text: String) -> String {
        var result = text as NSString
        for match in reference.matches(in: text, range: NSRange(location: 0, length: result.length)).reversed() {
            guard let character = character(result.substring(with: match.range(at: 1))) else { continue }
            result = result.replacingCharacters(in: match.range, with: character) as NSString
        }
        return result as String
    }

    private static func encode(_ text: String) -> String {
        text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
    }
}
