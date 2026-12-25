import Foundation

/// Tag lists as the composer, the drafts list and the share sheet edit them. A draft keeps its tags as one string, with
/// commas between.
public enum Tags {
    public static func list(_ tags: String) -> [String] {
        tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    }

    /// Adds what was typed or picked, one tag or several with commas between.
    public static func add(_ value: String, to tags: String) -> String {
        var list = list(tags)
        for part in value.split(separator: ",") {
            let tag = part.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
            if !tag.isEmpty, !contains(list, tag) { list.append(tag) }
        }
        return list.joined(separator: ", ")
    }

    public static func remove(_ tag: String, from tags: String) -> String {
        list(tags).filter { $0.caseInsensitiveCompare(tag) != .orderedSame }.joined(separator: ", ")
    }

    public static func contains<S: Sequence>(_ tags: S, _ tag: String) -> Bool where S.Element == String {
        tags.contains { $0.caseInsensitiveCompare(tag) == .orderedSame }
    }

    /// Each of `all` once, in the case it first came in, most used first. Person tags, which are URLs, are left out.
    public static func ranked(_ all: [String]) -> [String] {
        var counts: [String: Int] = [:], names: [String: String] = [:]
        for raw in all {
            let tag = raw.trimmingCharacters(in: .whitespaces)
            guard !tag.isEmpty, !tag.hasPrefix("http") else { continue }
            let key = tag.lowercased()
            counts[key, default: 0] += 1
            names[key] = names[key] ?? tag
        }
        return counts.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }.compactMap { names[$0.key] }
    }

    /// The tags picked in a drafts filter that some draft still has: a tag that is gone everywhere no longer hides anything.
    public static func active(_ picked: Set<String>, in all: [String]) -> Set<String> {
        let known = Set(all.map { $0.lowercased() })
        return picked.filter { known.contains($0.lowercased()) }
    }

    /// Whether a draft with these `tags` has every one of the `picked` ones, in any case.
    public static func matches(_ tags: String, _ picked: Set<String>) -> Bool {
        let own = Set(list(tags).map { $0.lowercased() })
        return picked.allSatisfy { own.contains($0.lowercased()) }
    }

    /// Page tags first, then the site's own, filtered by what is being typed.
    public static func suggestions(for input: String, current: String, page: [String] = [], known: [String], limit: Int = 12) -> [String] {
        let query = input.trimmingCharacters(in: .whitespaces).lowercased()
        let used = Set(list(current).map { $0.lowercased() })
        var seen = Set<String>()
        return Array((page + known).filter { tag in
            let key = tag.lowercased()
            guard !used.contains(key), seen.insert(key).inserted else { return false }
            return query.isEmpty || key.hasPrefix(query) || key.contains(" " + query)
        }.prefix(limit))
    }
}
