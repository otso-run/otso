import Foundation

/// What changed in one version of an app, from its ReleaseNotes.md. The Android app and the reMarkable read the same format.
public struct ReleaseNotes: Equatable, Sendable {
    public let version: String
    public var items: [String] = []

    /// Versions are `##` headings, newest first, each with a `-` list. Other text is for people reading the file.
    public static func parse(_ markdown: String) -> [ReleaseNotes] {
        var versions: [ReleaseNotes] = []
        var inItem = false
        for line in markdown.components(separatedBy: .newlines) {
            let text = line.trimmingCharacters(in: .whitespaces)
            if text.hasPrefix("## ") {
                versions.append(ReleaseNotes(version: text.dropFirst(3).trimmingCharacters(in: .whitespaces)))
                inItem = false
            } else if text.hasPrefix("- "), !versions.isEmpty {
                versions[versions.count - 1].items.append(text.dropFirst(2).trimmingCharacters(in: .whitespaces))
                inItem = true
            } else if text.isEmpty {
                inItem = false
            } else if inItem {
                // An item can wrap onto more lines.
                versions[versions.count - 1].items[versions[versions.count - 1].items.count - 1] += " " + text
            }
        }
        return versions
    }

    /// What to show when `current` is opened: nothing if its notes were `seen`, otherwise its notes and those of any
    /// versions skipped since the one last seen. Only its own when nothing was seen before, as after installing.
    public static func unseen(_ notes: [ReleaseNotes], current: String, seen: String?) -> [ReleaseNotes] {
        guard seen != current, let from = notes.firstIndex(where: { $0.version == current }) else { return [] }
        let until = notes.firstIndex { $0.version == seen } ?? from
        return notes[from..<(until > from ? until : from + 1)].filter { !$0.items.isEmpty }
    }
}
