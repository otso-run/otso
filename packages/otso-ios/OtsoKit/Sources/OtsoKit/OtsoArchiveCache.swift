import Foundation

// What the app saw from the Otso server, kept on the phone so the archive and
// the On This Day widget still have something to show when the Mac is out of
// reach. It holds answers, never the token. Everything lives in one folder,
// usually in the app group, shared with the widget.

/// A saved answer and when it was saved.
public struct OtsoSaved<Value: Codable>: Codable {
    public var savedAt: Date
    public var value: Value
}

public struct OtsoArchiveCache {
    public let directory: URL
    /// How many searches and opened entries to keep; the oldest go first.
    public var maxSearches = 30
    public var maxDocuments = 300

    public init(directory: URL) { self.directory = directory }

    // MARK: On this day

    /// The day key the server answered for, YYYY-MM-DD in the phone's time zone.
    public static func dayKey(_ date: Date = Date(), timeZone: TimeZone = .current) -> String {
        OtsoServerClient.dayQuery(date, timeZone: timeZone).first { $0.name == "date" }?.value ?? ""
    }

    public func saveOnThisDay(_ day: OtsoOnThisDay, now: Date = Date()) {
        write(OtsoSaved(savedAt: now, value: day), to: "on-this-day.json")
    }

    /// The saved answer for `date`'s day, or nil when the saved one is for another day.
    public func onThisDay(for date: Date = Date(), timeZone: TimeZone = .current) -> OtsoSaved<OtsoOnThisDay>? {
        guard let saved: OtsoSaved<OtsoOnThisDay> = read("on-this-day.json"), saved.value.date == Self.dayKey(date, timeZone: timeZone) else { return nil }
        return saved
    }

    // MARK: Searches

    private struct Searches: Codable { var pages: [String: OtsoSaved<OtsoSearchPage>] = [:] }
    private static func searchKey(_ query: String) -> String { query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    /// Keeps the first page of a search; later pages aren't saved.
    public func saveSearch(_ page: OtsoSearchPage, now: Date = Date()) {
        var all: Searches = read("searches.json") ?? Searches()
        all.pages[Self.searchKey(page.query)] = OtsoSaved(savedAt: now, value: page)
        if all.pages.count > maxSearches {
            for key in all.pages.sorted(by: { $0.value.savedAt < $1.value.savedAt }).prefix(all.pages.count - maxSearches).map(\.key) { all.pages[key] = nil }
        }
        write(all, to: "searches.json")
    }

    public func search(_ query: String) -> OtsoSaved<OtsoSearchPage>? {
        (read("searches.json") as Searches?)?.pages[Self.searchKey(query)]
    }

    /// Searches saved earlier, newest first, for offering when offline.
    public func savedSearches() -> [String] {
        ((read("searches.json") as Searches?)?.pages ?? [:]).sorted { $0.value.savedAt > $1.value.savedAt }.map(\.value.value.query)
    }

    // MARK: Entries

    public func saveDocument(_ document: OtsoDocument, now: Date = Date()) {
        write(OtsoSaved(savedAt: now, value: document), to: "documents/\(document.id).json")
        trimDocuments()
    }

    public func document(_ id: Int) -> OtsoSaved<OtsoDocument>? { read("documents/\(id).json") }

    private func trimDocuments() {
        let folder = directory.appendingPathComponent("documents")
        guard let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey]), files.count > maxDocuments else { return }
        let dated = files.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) }
        for (file, _) in dated.sorted(by: { $0.1 < $1.1 }).prefix(files.count - maxDocuments) { try? FileManager.default.removeItem(at: file) }
    }

    /// Forgets everything, as when the phone is unpaired.
    public func clear() { try? FileManager.default.removeItem(at: directory) }

    // MARK: Files

    private func read<T: Decodable>(_ name: String) -> T? {
        guard let data = try? Data(contentsOf: directory.appendingPathComponent(name)) else { return nil }
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        return try? decoder.decode(T.self, from: data)
    }

    private func write<T: Encodable>(_ value: T, to name: String) {
        let file = directory.appendingPathComponent(name)
        let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(value) else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        // A copy of private data: locked until the phone is first unlocked, which still lets the widget read it.
        #if os(iOS)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try? data.write(to: file, options: .atomic)
        #endif
    }
}

public extension OtsoOnThisDay {
    /// Made-up entries for widget placeholders and previews.
    static let sample: OtsoOnThisDay = try! JSONDecoder().decode(OtsoOnThisDay.self, from: Data(#"""
    {"date":"2026-11-29","years":[{"year":2019,"count":2,"entries":[{"id":1,"source":"photos","type":"photo","title":"Prospect Park, first snow","snippet":"","date":"2019-11-29T17:40:00.000Z","url":null}]},{"year":2021,"count":1,"entries":[{"id":2,"source":"notes","type":"note","title":"Sourdough starter, day 4","snippet":"","date":"2021-11-29T15:00:00.000Z","url":null}]}]}
    """#.utf8))

    /// One entry to show, from the earliest year that has one with a title. The same all day for a given answer.
    var highlight: (year: Int, entry: OtsoEntry)? {
        for year in years.sorted(by: { $0.year < $1.year }) {
            if let entry = year.entries.first(where: { !$0.title.isEmpty }) ?? year.entries.first { return (year.year, entry) }
        }
        return nil
    }
}
