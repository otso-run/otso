import Foundation

/// How a list of drafts is ordered. Each device picks its own; the person's own order itself is the same on every device.
public enum DraftSort: String, Codable, CaseIterable, Identifiable, Sendable {
    case updated, alphabetical, custom
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .updated: "Newest First"
        case .alphabetical: "Title, A to Z"
        case .custom: "Your Own Order"
        }
    }
}

/// The person's own order of drafts. Each draft has a position, a number of milliseconds, and the highest goes first. It
/// starts as the time the draft was made, so new drafts come first, and moving a draft gives it a position between its
/// new neighbors. Only the moved draft's document changes, so devices moving different drafts at once both keep their
/// move. The Android app's `DraftOrder.kt` and the reMarkable's `draftorder.cpp` do the same.
public enum DraftOrder {
    public struct Place: Equatable, Sendable {
        public var id: UUID
        public var position: Double
        public init(id: UUID, position: Double) { self.id = id; self.position = position }
    }

    private static let step = 1_000.0
    /// Neighbors closer than this have no safe room between them: the drafts around are spread out too.
    private static let close = 0.01

    /// `places` top first. Drafts at the same position keep one order everywhere, by id.
    public static func sorted(_ places: [Place]) -> [Place] {
        places.sorted { $0.position != $1.position ? $0.position > $1.position : $0.id.uuidString < $1.id.uuidString }
    }

    /// The new positions that put draft `id` right below `above`, or right above `below` when there is nothing above it.
    /// The two are its neighbors as the list shows them, which may leave drafts out (a filter or a search). Nearly always
    /// one position; more when drafts sit too close together to fit one between.
    public static func moving(_ id: UUID, above: UUID?, below: UUID?, in places: [Place], now: Date = Date()) -> [UUID: Double] {
        let rest = sorted(places).filter { $0.id != id }
        let at: Int
        if let above, let i = rest.firstIndex(where: { $0.id == above }) { at = i + 1 }
        else if let below, let i = rest.firstIndex(where: { $0.id == below }) { at = i }
        else { return [:] }
        let up = at > 0 ? rest[at - 1].position : nil
        let down = at < rest.count ? rest[at].position : nil
        switch (up, down) {
        case (nil, let down?): return [id: max((now.timeIntervalSince1970 * 1000).rounded(), down + 1)]
        case (let up?, nil): return [id: up - step]
        case (let up?, let down?) where up - down > close: return [id: (up + down) / 2]
        default: return spread(id, at, rest)
        }
    }

    public static func movingToTop(_ id: UUID, in places: [Place], now: Date = Date()) -> [UUID: Double] {
        guard let first = sorted(places).first, first.id != id else { return [:] }
        return moving(id, above: nil, below: first.id, in: places, now: now)
    }

    /// Takes in drafts around place `at` until there is room for all of them, then spaces them evenly.
    private static func spread(_ id: UUID, _ at: Int, _ rest: [Place]) -> [UUID: Double] {
        var from = at, to = at
        while true {
            if from > 0 { from -= 1 }
            if to < rest.count { to += 1 }
            let ids = rest[from..<at].map(\.id) + [id] + rest[at..<to].map(\.id)
            let room = Self.step * Double(ids.count + 1)
            let up = from > 0 ? rest[from - 1].position : nil
            let down = to < rest.count ? rest[to].position : nil
            let bottom = down ?? (up ?? rest[0].position) - room
            let top = up ?? max(rest[0].position, bottom + room)
            let step = (top - bottom) / Double(ids.count + 1)
            if step >= 1 {
                return Dictionary(uniqueKeysWithValues: ids.enumerated().map { ($1, top - step * Double($0 + 1)) })
            }
        }
    }

    /// `drafts`, which come newest changes first, in the order `sort` picks.
    public static func arrange(_ drafts: [Draft], by sort: DraftSort) -> [Draft] {
        switch sort {
        case .updated: return drafts
        case .alphabetical:
            // Titles are worked out once each: an HTML draft's comes from its text.
            return drafts.enumerated().map { (offset: $0, title: $1.displayTitle, draft: $1) }.sorted {
                let order = $0.title.localizedCaseInsensitiveCompare($1.title)
                return order == .orderedSame ? $0.offset < $1.offset : order == .orderedAscending
            }.map(\.draft)
        case .custom:
            let byID = Dictionary(drafts.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            return sorted(places(drafts)).compactMap { byID[$0.id] }
        }
    }

    public static func places(_ drafts: [Draft]) -> [Place] { drafts.map { Place(id: $0.id, position: $0.place) } }
}
