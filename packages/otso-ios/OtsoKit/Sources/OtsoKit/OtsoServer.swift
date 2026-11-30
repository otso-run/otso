import Foundation

// The Otso API (/api/v1 on Otso Search), as the app uses it. The contract is
// specs/protocols/otso-api-v1.md in the repository; keep the two in step.

/// A server address and token from `otso pair`, read from an otso://pair link.
public struct OtsoPairing: Equatable, Sendable {
    public var server: URL
    public var token: String
    public var name: String?
    public init(server: URL, token: String, name: String? = nil) { self.server = server; self.token = token; self.name = name }

    /// Reads `otso://pair?server=<origin>&token=otso_…&name=…`.
    public static func parse(_ url: URL) throws -> OtsoPairing {
        guard url.scheme?.lowercased() == "otso", url.host?.lowercased() == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        else { throw OtsoError("This isn't an Otso pairing link. Run otso pair on your Mac and scan its code.") }
        let value = { (name: String) in items.first { $0.name == name }?.value }
        guard let raw = value("server"), let token = value("token") else { throw OtsoError("The pairing link is missing the server or the token. Run otso pair again.") }
        return OtsoPairing(server: try origin(raw), token: try checkedToken(token), name: value("name").flatMap { $0.isEmpty ? nil : String($0.prefix(60)) })
    }

    /// An http(s) origin: no path, query, user or password.
    public static func origin(_ raw: String) throws -> URL {
        let url = try WebURL.parse(raw)
        guard var c = URLComponents(url: url, resolvingAgainstBaseURL: false), c.path.isEmpty || c.path == "/", c.query == nil, c.fragment == nil
        else { throw OtsoError("Enter only the server address, like https://my-mac.example.ts.net:5180") }
        c.path = ""
        return c.url!
    }

    public static func checkedToken(_ raw: String) throws -> String {
        let token = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard token.hasPrefix("otso_"), token.count <= 200, token.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" })
        else { throw OtsoError("That doesn't look like an Otso token. Run otso pair again.") }
        return token
    }

    /// Plain http is fine on the phone's own network only if the user chose it; the app warns about it.
    public var isInsecure: Bool { server.scheme == "http" }
}

public struct OtsoEntry: Codable, Identifiable, Equatable, Sendable {
    public var id: Int
    public var source: String
    public var type: String
    public var title: String
    /// Escaped text with matches in <mark>; see `OtsoSnippet`.
    public var snippet: String
    public var date: Date?
    public var url: URL?
    public init(id: Int, source: String, type: String, title: String, snippet: String = "", date: Date? = nil, url: URL? = nil) {
        self.id = id; self.source = source; self.type = type; self.title = title; self.snippet = snippet; self.date = date; self.url = url
    }
    enum CodingKeys: String, CodingKey { case id, source, type, title, snippet, date, url }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        source = try c.decode(String.self, forKey: .source)
        type = try c.decodeIfPresent(String.self, forKey: .type) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        snippet = try c.decodeIfPresent(String.self, forKey: .snippet) ?? ""
        date = try c.decodeIfPresent(String.self, forKey: .date).flatMap(OtsoAPI.date)
        url = try c.decodeIfPresent(String.self, forKey: .url).flatMap { try? WebURL.parse($0) }
    }
    /// Written in the API's own shape, so a saved copy reads back like an answer.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id); try c.encode(source, forKey: .source); try c.encode(type, forKey: .type)
        try c.encode(title, forKey: .title); try c.encode(snippet, forKey: .snippet)
        try c.encodeIfPresent(date.map(OtsoAPI.string), forKey: .date); try c.encodeIfPresent(url?.absoluteString, forKey: .url)
    }
}

public struct OtsoDocument: Codable, Identifiable, Equatable, Sendable {
    public var id: Int
    public var source: String
    public var type: String
    public var title: String
    public var content: String
    public var date: Date?
    public var url: URL?
    /// Source-specific details, flattened to text for display.
    public var details: [String: String]
    enum CodingKeys: String, CodingKey { case id, source, type, title, content, date, url, metadata }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        source = try c.decode(String.self, forKey: .source)
        type = try c.decodeIfPresent(String.self, forKey: .type) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        content = try c.decodeIfPresent(String.self, forKey: .content) ?? ""
        date = try c.decodeIfPresent(String.self, forKey: .date).flatMap(OtsoAPI.date)
        url = try c.decodeIfPresent(String.self, forKey: .url).flatMap { try? WebURL.parse($0) }
        let meta = (try? c.decodeIfPresent(JSONValue.self, forKey: .metadata))??.object ?? [:]
        details = meta.compactMapValues(OtsoAPI.text)
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id); try c.encode(source, forKey: .source); try c.encode(type, forKey: .type)
        try c.encode(title, forKey: .title); try c.encode(content, forKey: .content)
        try c.encodeIfPresent(date.map(OtsoAPI.string), forKey: .date); try c.encodeIfPresent(url?.absoluteString, forKey: .url)
        try c.encode(details, forKey: .metadata)
    }
}

public struct OtsoFacet: Codable, Equatable, Sendable { public var source: String; public var count: Int }

public struct OtsoSearchPage: Codable, Equatable, Sendable {
    public var query: String
    public var results: [OtsoEntry]
    public var facets: [OtsoFacet]
    public var total: Int
    public var nextOffset: Int?
}

public struct OtsoDayYear: Codable, Identifiable, Equatable, Sendable {
    public var year: Int
    public var count: Int
    public var entries: [OtsoEntry]
    public var id: Int { year }
}

public struct OtsoOnThisDay: Codable, Equatable, Sendable {
    public var date: String
    public var years: [OtsoDayYear]
}

public enum OtsoSort: String, CaseIterable, Sendable { case relevance, newest, oldest }

/// Entry counts per month and source.
public struct OtsoTimeline: Decodable, Equatable, Sendable {
    public struct Bucket: Decodable, Equatable, Sendable { public var month: String; public var source: String; public var count: Int }
    public struct Month: Equatable, Sendable, Identifiable { public var month: String; public var count: Int; public var id: String { month } }
    public var months: [Bucket]
    public var first: String?
    public var last: String?

    public init(months: [Bucket], first: String?, last: String?) { self.months = months; self.first = first; self.last = last }

    /// Every month from the first to the last, empty ones included, with all sources added up.
    public var perMonth: [Month] {
        guard let first, let last, first <= last else { return [] }
        var counts: [String: Int] = [:]
        for b in months { counts[b.month, default: 0] += b.count }
        var out: [Month] = []
        var (y, m) = (Int(first.prefix(4)) ?? 0, Int(first.suffix(2)) ?? 1)
        while out.count < 1200 {
            let key = String(format: "%04d-%02d", y, m)
            out.append(Month(month: key, count: counts[key] ?? 0))
            if key >= last { break }
            m += 1; if m > 12 { m = 1; y += 1 }
        }
        return out
    }
}

/// Everything from one day, in the order it happened, with a count per source.
public struct OtsoDay: Codable, Equatable, Sendable {
    public var date: String
    public var total: Int
    public var sources: [OtsoFacet]
    public var entries: [OtsoEntry]
    public init(date: String, total: Int, sources: [OtsoFacet], entries: [OtsoEntry]) {
        self.date = date; self.total = total; self.sources = sources; self.entries = entries
    }
}

public struct OtsoSource: Decodable, Identifiable, Equatable, Sendable {
    public struct LastSync: Decodable, Equatable, Sendable {
        public var at: Date?
        public var ok: Bool
        public var error: String?
        public var device: String?
        enum CodingKeys: String, CodingKey { case at, ok, error, device }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            at = try c.decodeIfPresent(String.self, forKey: .at).flatMap(OtsoAPI.date)
            ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? true
            error = try c.decodeIfPresent(String.self, forKey: .error)
            device = try c.decodeIfPresent(String.self, forKey: .device)
        }
    }
    public var name: String
    /// What people call it and its group, such as Listening; older servers don't send them.
    public var label: String?
    public var category: String?
    public var total: Int
    public var undated: Int
    public var firstDate: String?
    public var lastDate: String?
    public var archived: Bool
    public var lastSync: LastSync?
    public var id: String { name }

    public var title: String { label ?? name }

    /// Failed its last sync, or has had nothing new for a month.
    public func needsAttention(now: Date = Date()) -> Bool {
        guard !archived else { return false }
        return lastSync?.ok == false || (quietDays(now: now) ?? 0) >= 30
    }

    /// Days since the newest entry, from `lastDate` (YYYY-MM-DD, UTC).
    public func quietDays(now: Date = Date()) -> Int? {
        guard let lastDate, let d = OtsoAPI.day(lastDate) else { return nil }
        return max(0, Int(now.timeIntervalSince(d) / 86_400))
    }
}

public struct OtsoServerInfo: Decodable, Equatable, Sendable {
    public struct Token: Decodable, Equatable, Sendable { public var id: String; public var name: String; public var scopes: [String] }
    public var version: Int
    public var features: [String]
    public var token: Token
    public func has(_ feature: String) -> Bool { features.contains(feature) }
    public var canArchive: Bool { token.scopes.contains("archive") && has("archive") }
    public var canCapture: Bool { token.scopes.contains("capture") && has("capture") }
    /// Photos and voice notes as captures; older servers take only text and links.
    public var canCaptureMedia: Bool { canCapture && has("capture-media") }
    /// Starting a sync from the phone. Phones paired before the `sync` scope existed need `otso pair` again.
    public var canSync: Bool { token.scopes.contains("sync") && has("sync") }
    /// The Mac's sync schedule can be read with `read`, and changed with `sync`.
    public var hasSchedule: Bool { has("schedule") }
    public var canChangeSchedule: Bool { hasSchedule && token.scopes.contains("sync") }
}

/// A sync started from the API, and what it printed.
public struct OtsoSyncRun: Decodable, Equatable, Sendable {
    public var running: Bool
    public var startedAt: Date?
    public var finishedAt: Date?
    /// nil while it runs.
    public var ok: Bool?
    public var sources: [String]
    public var output: [String]
    enum CodingKeys: String, CodingKey { case running, startedAt, finishedAt, ok, sources, output }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        running = try c.decodeIfPresent(Bool.self, forKey: .running) ?? false
        startedAt = try c.decodeIfPresent(String.self, forKey: .startedAt).flatMap(OtsoAPI.date)
        finishedAt = try c.decodeIfPresent(String.self, forKey: .finishedAt).flatMap(OtsoAPI.date)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok)
        sources = try c.decodeIfPresent([String].self, forKey: .sources) ?? []
        output = try c.decodeIfPresent([String].self, forKey: .output) ?? []
    }
}

/// How often the Mac that runs Otso Search syncs on its own.
public struct OtsoSchedule: Decodable, Equatable, Sendable {
    public var supported: Bool
    public var installed: Bool
    public var everyMinutes: Int?
    public var sources: [String]
    public var index: Bool?
    enum CodingKeys: String, CodingKey { case supported, installed, everyMinutes, sources, index }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        supported = try c.decodeIfPresent(Bool.self, forKey: .supported) ?? false
        installed = try c.decodeIfPresent(Bool.self, forKey: .installed) ?? false
        everyMinutes = try c.decodeIfPresent(Int.self, forKey: .everyMinutes)
        sources = try c.decodeIfPresent([String].self, forKey: .sources) ?? []
        index = try c.decodeIfPresent(Bool.self, forKey: .index)
    }
    /// The intervals the app offers, in minutes.
    public static let choices = [15, 30, 60, 180, 360, 720, 1440]
}

/// A note, link, photo or voice note saved into the archive's capture source, without publishing it.
public struct OtsoCapture: Decodable, Equatable, Sendable {
    public struct Media: Decodable, Equatable, Sendable {
        /// `photo` or `audio`.
        public var kind: String
        public var contentType: String
        public var size: Int
        /// A path on the server, such as /api/v1/capture/<id>/media.
        public var url: String
    }
    public var id: String
    public var source: String
    public var type: String
    public var title: String?
    public var text: String?
    public var url: URL?
    public var date: Date?
    public var media: Media?

    private enum CodingKeys: String, CodingKey { case id, source, type, title, text, url, date, media }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        source = try c.decode(String.self, forKey: .source)
        type = try c.decode(String.self, forKey: .type)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        text = try c.decodeIfPresent(String.self, forKey: .text)
        url = try c.decodeIfPresent(String.self, forKey: .url).flatMap(URL.init(string:))
        date = try c.decodeIfPresent(String.self, forKey: .date).flatMap(OtsoAPI.date)
        media = try c.decodeIfPresent(Media.self, forKey: .media)
    }
}

public enum OtsoAPI {
    private static let fractional: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
    private static let plain = ISO8601DateFormatter()
    static func date(_ s: String) -> Date? { fractional.date(from: s) ?? plain.date(from: s) }
    static func string(_ d: Date) -> String { fractional.string(from: d) }
    static func day(_ s: String) -> Date? { plain.date(from: s + "T00:00:00Z") }
    static func text(_ v: JSONValue) -> String? {
        if let s = v.string { return s.isEmpty ? nil : s }
        if let a = v.array { let parts = a.compactMap(text); return parts.isEmpty ? nil : parts.joined(separator: ", ") }
        if case .number(let n) = v { return n.rounded() == n ? String(Int(n)) : String(n) }
        if case .bool(let b) = v { return b ? "Yes" : "No" }
        return nil
    }
}

/// Turns an API snippet into text and highlighted ranges.
public enum OtsoSnippet {
    public struct Part: Equatable, Sendable { public var text: String; public var highlighted: Bool }
    public static func parts(_ snippet: String) -> [Part] {
        var out: [Part] = []
        var rest = Substring(snippet)
        var highlighted = false
        while !rest.isEmpty {
            let tag = highlighted ? "</mark>" : "<mark>"
            if let r = rest.range(of: tag) {
                if r.lowerBound > rest.startIndex { out.append(Part(text: unescape(String(rest[..<r.lowerBound])), highlighted: highlighted)) }
                rest = rest[r.upperBound...]
                highlighted.toggle()
            } else {
                out.append(Part(text: unescape(String(rest)), highlighted: highlighted)); break
            }
        }
        return out
    }
    public static func plain(_ snippet: String) -> String { parts(snippet).map(\.text).joined() }
    static func unescape(_ s: String) -> String {
        s.replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">").replacingOccurrences(of: "&amp;", with: "&")
    }
}

public struct OtsoServerClient {
    public typealias Transport = (URLRequest) async throws -> (Data, HTTPURLResponse)
    public let api: URL
    private let token: String
    private let transport: Transport

    public init(api: URL, token: String, transport: @escaping Transport = Network.send) { self.api = api; self.token = token; self.transport = transport }

    /// Finds the API from a server address with /.well-known/otso.
    public static func discover(_ server: URL, transport: @escaping Transport = Network.send) async throws -> URL {
        var request = URLRequest(url: server.appendingPathComponent(".well-known/otso"))
        request.timeoutInterval = 15
        let (data, response) = try await transport(request)
        guard response.statusCode == 200 else { throw OtsoError("No Otso server answered at \(server.host ?? server.absoluteString). Is Otso Search running, and is the address right?", status: response.statusCode) }
        guard let o = (try? JSONDecoder().decode(JSONValue.self, from: data))?.object?["otso"]?.object,
              (o["versions"]?.array ?? []).contains(where: { if case .number(let n) = $0 { return n == 1 }; return false }),
              let raw = o["api"]?.string, let api = try? WebURL.parse(raw)
        else { throw OtsoError("This server speaks a version of the Otso API this app doesn't. Update the app or Otso.") }
        // The API must live on the server that was paired, so the token never goes elsewhere.
        guard api.scheme == server.scheme, api.host == server.host, api.port == server.port else { throw OtsoError("The server pointed the app to a different address. Pair again with otso pair.") }
        return api
    }

    public func info() async throws -> OtsoServerInfo { try await get("") }

    /// `from` and `to` are months like 2024-03; `sort` is relevance (the default), newest or oldest.
    public func search(_ query: String, sources: [String] = [], from: String? = nil, to: String? = nil, sort: OtsoSort = .relevance, limit: Int = 50, offset: Int = 0) async throws -> OtsoSearchPage {
        var items = [URLQueryItem(name: "q", value: query), URLQueryItem(name: "limit", value: String(limit)), URLQueryItem(name: "offset", value: String(offset))]
        if !sources.isEmpty { items.append(URLQueryItem(name: "sources", value: sources.joined(separator: ","))) }
        if let from { items.append(URLQueryItem(name: "from", value: from)) }
        if let to { items.append(URLQueryItem(name: "to", value: to)) }
        if sort != .relevance { items.append(URLQueryItem(name: "sort", value: sort.rawValue)) }
        return try await get("search", items)
    }

    /// How many entries each month has, for a query.
    public func timeline(_ query: String, sources: [String] = []) async throws -> OtsoTimeline {
        var items = [URLQueryItem(name: "q", value: query)]
        if !sources.isEmpty { items.append(URLQueryItem(name: "sources", value: sources.joined(separator: ","))) }
        return try await get("timeline", items)
    }

    public func document(_ id: Int) async throws -> OtsoDocument { try await get("documents/\(id)") }

    /// The same day as `date` in the phone's time zone, in earlier years.
    public func onThisDay(_ date: Date = Date(), timeZone: TimeZone = .current, limit: Int = 20) async throws -> OtsoOnThisDay {
        try await get("on-this-day", OtsoServerClient.dayQuery(date, timeZone: timeZone) + [URLQueryItem(name: "limit", value: String(limit))])
    }

    /// One day in the phone's time zone, from its first record to its last.
    /// `offset` pages through a busy day. `latest` asks for the last `limit` records of the day instead of the first, and `around` for the `limit` nearest
    /// that moment; either way they come in the order they happened.
    public func day(_ date: Date = Date(), timeZone: TimeZone = .current, limit: Int = 200, offset: Int = 0, latest: Bool = false, around: Date? = nil) async throws -> OtsoDay {
        try await get("day", OtsoServerClient.dayQuery(date, timeZone: timeZone) + OtsoServerClient.dayEdges(date, timeZone: timeZone) + [URLQueryItem(name: "limit", value: String(limit))]
            + (offset > 0 ? [URLQueryItem(name: "offset", value: String(offset))] : [])
            + (latest ? [URLQueryItem(name: "latest", value: "1")] : [])
            + (around.map { [URLQueryItem(name: "around", value: String(Int($0.timeIntervalSince1970)))] } ?? []))
    }

    /// The day's two local midnights, so a day the clocks change on is 23 or 25 hours long.
    static func dayEdges(_ date: Date, timeZone: TimeZone) -> [URLQueryItem] {
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = timeZone
        let start = calendar.startOfDay(for: date)
        guard let end = calendar.date(byAdding: .day, value: 1, to: start) else { return [] }
        return [URLQueryItem(name: "start", value: String(Int(start.timeIntervalSince1970))),
                URLQueryItem(name: "end", value: String(Int(end.timeIntervalSince1970)))]
    }

    static func dayQuery(_ date: Date, timeZone: TimeZone) -> [URLQueryItem] {
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = timeZone
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        let day = String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
        return [URLQueryItem(name: "date", value: day), URLQueryItem(name: "tzOffset", value: String(timeZone.secondsFromGMT(for: date) / 60))]
    }

    public func sources() async throws -> [OtsoSource] {
        struct List: Decodable { var sources: [OtsoSource] }
        return try await (get("sources") as List).sources
    }

    @discardableResult
    public func setArchived(_ source: String, _ archived: Bool) async throws -> Bool {
        struct Result: Decodable { var archived: Bool }
        var request = self.request(path: "sources/\(source.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? source)/archived")
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["archived": archived])
        return try await (send(request) as Result).archived
    }

    /// Saves a note, link, photo or voice note into the archive. Reusing `id` for a retry never saves twice.
    /// A `media` attachment (an image or audio file) goes as a form, which needs `canCaptureMedia`.
    public func capture(id: UUID = UUID(), text: String? = nil, url: URL? = nil, title: String? = nil, date: Date = Date(), media: Attachment? = nil) async throws -> OtsoCapture {
        struct Result: Decodable { var capture: OtsoCapture }
        let clean = { (s: String?) in s.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 } }
        var body: [String: String] = ["id": id.uuidString.lowercased(), "date": ISO8601DateFormatter().string(from: date)]
        body["text"] = clean(text)
        body["title"] = clean(title)
        body["url"] = url?.absoluteString
        guard body["text"] != nil || body["url"] != nil || media != nil else { throw OtsoError("Write something, add a link, a photo or a recording to save.") }
        var request = self.request(path: "capture")
        request.httpMethod = "POST"
        if let media {
            guard media.mimeType.hasPrefix("image/") || media.mimeType.hasPrefix("audio/") else { throw OtsoError("Only photos and recordings can be captured.") }
            var form = Multipart()
            for (key, value) in body.sorted(by: { $0.key < $1.key }) { form.field(key, value) }
            form.file("file", media)
            form.finish()
            request.setValue("multipart/form-data; boundary=" + form.boundary, forHTTPHeaderField: "Content-Type")
            request.httpBody = form.data
            // A recording or a full-size photo can take a while over a slow connection.
            request.timeoutInterval = 120
        } else {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        }
        return try await (send(request) as Result).capture
    }

    /// The latest sync started from the API, or nil when none has run since the server started.
    public func syncStatus() async throws -> OtsoSyncRun? {
        struct Result: Decodable { var sync: OtsoSyncRun? }
        return try await (get("sync") as Result).sync
    }

    /// Starts `otso sync` on the Mac; an empty list syncs the sources chosen for that Mac.
    @discardableResult
    public func startSync(_ sources: [String] = []) async throws -> OtsoSyncRun {
        struct Result: Decodable { var sync: OtsoSyncRun }
        var request = self.request(path: "sync")
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = sources.isEmpty ? [:] : ["sources": sources]
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return try await (send(request) as Result).sync
    }

    public func schedule() async throws -> OtsoSchedule {
        struct Result: Decodable { var schedule: OtsoSchedule }
        return try await (get("schedule") as Result).schedule
    }

    /// Syncs every `minutes` (5 to 1440), or turns the schedule off with nil.
    @discardableResult
    public func setSchedule(everyMinutes minutes: Int?) async throws -> OtsoSchedule {
        struct Result: Decodable { var schedule: OtsoSchedule }
        var request = self.request(path: "schedule")
        request.httpMethod = "PUT"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let every: Any = minutes ?? NSNull()
        let body: [String: Any] = ["everyMinutes": every]
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        // Installing the launch agent runs the CLI on the Mac.
        request.timeoutInterval = 90
        return try await (send(request) as Result).schedule
    }

    /// Downloads the photo or recording saved with a capture.
    public func captureMedia(_ media: OtsoCapture.Media) async throws -> Data {
        guard media.url.hasPrefix("/api/v1/"), let base = URLComponents(url: api, resolvingAgainstBaseURL: false) else { throw OtsoError("This capture's file is somewhere the app won't fetch.") }
        var c = base; c.path = media.url; c.query = nil
        var r = request(path: ""); r.url = c.url
        r.setValue(nil, forHTTPHeaderField: "Accept")
        let (data, response) = try await transport(r)
        guard response.statusCode == 200 else { throw OtsoError("The file couldn't be fetched (HTTP \(response.statusCode)).", status: response.statusCode) }
        return data
    }

    private func request(path: String, _ items: [URLQueryItem] = []) -> URLRequest {
        var c = URLComponents(url: path.isEmpty ? api : api.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !items.isEmpty {
            c.queryItems = items
            // URLComponents leaves "+" alone, but servers read it as a space: a search for C++ would become "C".
            c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        var r = URLRequest(url: c.url!)
        r.timeoutInterval = 30
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        return r
    }

    private func get<T: Decodable>(_ path: String, _ items: [URLQueryItem] = []) async throws -> T { try await send(request(path: path, items)) }

    private func send<T: Decodable>(_ request: URLRequest) async throws -> T {
        let (data, response) = try await transport(request)
        guard (200..<300).contains(response.statusCode) else {
            let decoded = (try? JSONDecoder().decode(JSONValue.self, from: data))?.object?["error"]?.object
            let code = decoded?["code"]?.string
            let message: String
            switch (response.statusCode, code) {
            case (401, _): message = "Your Mac no longer accepts this phone. Pair again with otso pair."
            case (403, _): message = "This phone isn't allowed to do that. Pair again with more scopes."
            case (409, "busy"?): message = "A sync is already running on your Mac."
            case (503, _): message = "Otso Search couldn't read its index. Check the Mac that runs it."
            default: message = decoded?["message"]?.string.map { String($0.prefix(300)) } ?? "Otso Search returned HTTP \(response.statusCode)."
            }
            throw OtsoError(message, status: response.statusCode)
        }
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw OtsoError("Otso Search sent an answer this app couldn't read. Update the app or Otso.") }
    }
}
