import Foundation

/// The one edit that turns one text into another, in UTF-16 offsets as `NSRange` and `UITextView` count them.
public enum TextDiff {
    public struct Splice: Equatable, Sendable {
        public var start: Int
        public var removed: Int
        public var inserted: Int
    }

    public static func splice(_ old: String, _ new: String) -> Splice? {
        guard old != new else { return nil }
        let a = Array(old.utf16), b = Array(new.utf16)
        let limit = min(a.count, b.count)
        var start = 0
        while start < limit && a[start] == b[start] { start += 1 }
        var end = 0
        while end < limit - start && a[a.count - 1 - end] == b[b.count - 1 - end] { end += 1 }
        // Never split a surrogate pair.
        if start > 0, UTF16.isLeadSurrogate(a[start - 1]) { start -= 1 }
        if end > 0, UTF16.isTrailSurrogate(a[a.count - end]) { end -= 1 }
        return Splice(start: start, removed: a.count - end - start, inserted: b.count - end - start)
    }

    /// Where a caret at `caret` in `old` belongs in `new`, when someone else made the edit.
    public static func moveCaret(_ old: String, _ new: String, _ caret: Int) -> Int {
        guard let s = splice(old, new) else { return caret }
        let moved: Int
        if caret <= s.start { moved = caret }
        else if caret >= s.start + s.removed { moved = caret + s.inserted - s.removed }
        else { moved = s.start + s.inserted }
        return max(0, min(moved, new.utf16.count))
    }
}
