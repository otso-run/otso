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

public struct OtsoEntry: Decodable, Identifiable, Equatable, Sendable {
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
}

public struct OtsoDocument: Decodable, Identifiable, Equatable, Sendable {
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
}

public struct OtsoFacet: Decodable, Equatable, Sendable { public var source: String; public var count: Int }

public struct OtsoSearchPage: Decodable, Equatable, Sendable {
    public var query: String
    public var results: [OtsoEntry]
    public var facets: [OtsoFacet]
    public var total: Int
    public var nextOffset: Int?
}

public struct OtsoDayYear: Decodable, Identifiable, Equatable, Sendable {
    public var year: Int
    public var count: Int
    public var entries: [OtsoEntry]
    public var id: Int { year }
}

public struct OtsoOnThisDay: Decodable, Equatable, Sendable {
    public var date: String
    public var years: [OtsoDayYear]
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
    public var total: Int
    public var undated: Int
    public var firstDate: String?
    public var lastDate: String?
    public var archived: Bool
    public var lastSync: LastSync?
    public var id: String { name }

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
}

/// A note or link saved into the archive's capture source, without publishing it.
public struct OtsoCapture: Decodable, Equatable, Sendable {
    public var id: String
    public var source: String
    public var type: String
    public var title: String?
    public var text: String?
    public var url: URL?
    public var date: Date?

    private enum CodingKeys: String, CodingKey { case id, source, type, title, text, url, date }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        source = try c.decode(String.self, forKey: .source)
        type = try c.decode(String.self, forKey: .type)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        text = try c.decodeIfPresent(String.self, forKey: .text)
        url = try c.decodeIfPresent(String.self, forKey: .url).flatMap(URL.init(string:))
        date = try c.decodeIfPresent(String.self, forKey: .date).flatMap(OtsoAPI.date)
    }
}

public enum OtsoAPI {
    private static let fractional: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
    private static let plain = ISO8601DateFormatter()
    static func date(_ s: String) -> Date? { fractional.date(from: s) ?? plain.date(from: s) }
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

    public func search(_ query: String, sources: [String] = [], limit: Int = 50, offset: Int = 0) async throws -> OtsoSearchPage {
        var items = [URLQueryItem(name: "q", value: query), URLQueryItem(name: "limit", value: String(limit)), URLQueryItem(name: "offset", value: String(offset))]
        if !sources.isEmpty { items.append(URLQueryItem(name: "sources", value: sources.joined(separator: ","))) }
        return try await get("search", items)
    }

    public func document(_ id: Int) async throws -> OtsoDocument { try await get("documents/\(id)") }

    /// The same day as `date` in the phone's time zone, in earlier years.
    public func onThisDay(_ date: Date = Date(), timeZone: TimeZone = .current, limit: Int = 20) async throws -> OtsoOnThisDay {
        try await get("on-this-day", OtsoServerClient.dayQuery(date, timeZone: timeZone) + [URLQueryItem(name: "limit", value: String(limit))])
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

    /// Saves a note or link into the archive. Reusing `id` for a retry never saves twice.
    public func capture(id: UUID = UUID(), text: String? = nil, url: URL? = nil, title: String? = nil, date: Date = Date()) async throws -> OtsoCapture {
        struct Result: Decodable { var capture: OtsoCapture }
        let clean = { (s: String?) in s.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 } }
        var body: [String: String] = ["id": id.uuidString.lowercased(), "date": ISO8601DateFormatter().string(from: date)]
        body["text"] = clean(text)
        body["title"] = clean(title)
        body["url"] = url?.absoluteString
        guard body["text"] != nil || body["url"] != nil else { throw OtsoError("Write something or add a link to save.") }
        var request = self.request(path: "capture")
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        return try await (send(request) as Result).capture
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
            case (503, _): message = "Otso Search couldn't read its index. Check the Mac that runs it."
            default: message = decoded?["message"]?.string.map { String($0.prefix(300)) } ?? "Otso Search returned HTTP \(response.statusCode)."
            }
            throw OtsoError(message, status: response.statusCode)
        }
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw OtsoError("Otso Search sent an answer this app couldn't read. Update the app or Otso.") }
    }
}
