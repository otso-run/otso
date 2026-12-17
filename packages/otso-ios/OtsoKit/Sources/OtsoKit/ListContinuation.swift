import Foundation

/// What Return does in a Markdown list or quote: starts the next item with the same marker,
/// or ends the list when the item is still empty. Offsets are UTF-16, as `NSRange` and `UITextView` count them.
public enum ListContinuation {
    public struct Edit: Equatable, Sendable {
        /// The text to replace.
        public var range: NSRange
        public var text: String
        /// Where the caret goes afterwards.
        public var caret: Int

        public init(range: NSRange, text: String, caret: Int) {
            self.range = range
            self.text = text
            self.caret = caret
        }
    }

    /// `- `, `* `, `+ `, `1. ` or `1) `, each with an optional `[ ] ` task box, after any indent.
    private static let item = try! NSRegularExpression(pattern: "^([ \\t]*)(?:([-*+])|([0-9]{1,9})([.)]))( +)(\\[[ xX]\\] +)?")
    /// One or more `>`, after any indent.
    private static let quote = try! NSRegularExpression(pattern: "^[ \\t]*(?:> ?)+")

    /// The edit Return makes with `selection` in `text`, or nil when it is an ordinary new line.
    public static func returnKey(in text: String, selection: NSRange) -> Edit? {
        let string = text as NSString
        guard selection.length == 0, selection.location <= string.length else { return nil }
        let caret = selection.location
        let back = string.range(of: "\n", options: .backwards, range: NSRange(location: 0, length: caret))
        let lineStart = back.location == NSNotFound ? 0 : NSMaxRange(back)
        let forward = string.range(of: "\n", range: NSRange(location: caret, length: string.length - caret))
        let lineEnd = forward.location == NSNotFound ? string.length : forward.location
        // Inside a fenced code block a `- ` is code, not a list.
        if insideFence(string.substring(to: lineStart)) { return nil }
        let head = string.substring(with: NSRange(location: lineStart, length: caret - lineStart))
        let line = string.substring(with: NSRange(location: lineStart, length: lineEnd - lineStart))

        let next: String, marker: Int
        if let match = item.firstMatch(in: head, range: NSRange(location: 0, length: (head as NSString).length)) {
            let part = { (index: Int) -> String in
                let range = match.range(at: index)
                return range.location == NSNotFound ? "" : (head as NSString).substring(with: range)
            }
            let bullet: String
            if let number = Int(part(3)) {
                bullet = "\(number + 1)\(part(4))"
            } else {
                bullet = part(2)
            }
            next = part(1) + bullet + part(5) + (part(6).isEmpty ? "" : "[ ] ")
            marker = match.range.length
        } else if let match = quote.firstMatch(in: head, range: NSRange(location: 0, length: (head as NSString).length)) {
            let prefix = (head as NSString).substring(with: match.range)
            next = prefix.hasSuffix(" ") ? prefix : prefix + " "
            marker = match.range.length
        } else {
            return nil
        }

        // Return on an item with nothing in it ends the list, leaving the line empty.
        let rest = (line as NSString).substring(from: marker)
        if rest.trimmingCharacters(in: .whitespaces).isEmpty {
            return Edit(range: NSRange(location: lineStart, length: lineEnd - lineStart), text: "", caret: lineStart)
        }
        let inserted = "\n" + next
        return Edit(range: selection, text: inserted, caret: caret + (inserted as NSString).length)
    }

    /// Whether the text before a line leaves a ``` or ~~~ fence open.
    private static func insideFence(_ before: String) -> Bool {
        var open: String?
        for line in before.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.drop { $0 == " " }
            guard let fence = ["```", "~~~"].first(where: { trimmed.hasPrefix($0) }) else { continue }
            if open == nil { open = fence } else if open == fence { open = nil }
        }
        return open != nil
    }
}
