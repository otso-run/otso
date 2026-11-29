import XCTest
@testable import OtsoKit

final class OtsoServerTests: XCTestCase {
    private let api = URL(string: "https://mac.example.ts.net:5180/api/v1")!
    private func reply(_ req: URLRequest, _ body: String, _ status: Int = 200) -> (Data, HTTPURLResponse) {
        (Data(body.utf8), HTTPURLResponse(url: req.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }

    func testPairingLinkParses() throws {
        let p = try OtsoPairing.parse(URL(string: "otso://pair?server=https%3A%2F%2Fmac.example.ts.net%3A5180&token=otso_abc-DEF_123&name=Phone")!)
        XCTAssertEqual(p.server.absoluteString, "https://mac.example.ts.net:5180")
        XCTAssertEqual(p.token, "otso_abc-DEF_123")
        XCTAssertEqual(p.name, "Phone")
        XCTAssertFalse(p.isInsecure)
    }

    func testPairingRejectsBadLinks() {
        XCTAssertThrowsError(try OtsoPairing.parse(URL(string: "otso://oauth?server=https%3A%2F%2Fa.example&token=otso_x")!))
        XCTAssertThrowsError(try OtsoPairing.parse(URL(string: "otso://pair?server=https%3A%2F%2Fa.example&token=secret")!))
        XCTAssertThrowsError(try OtsoPairing.parse(URL(string: "otso://pair?server=ftp%3A%2F%2Fa.example&token=otso_x")!))
        XCTAssertThrowsError(try OtsoPairing.parse(URL(string: "otso://pair?server=https%3A%2F%2Fa.example%2Fpath&token=otso_x")!))
        XCTAssertThrowsError(try OtsoPairing.parse(URL(string: "otso://pair?server=https%3A%2F%2Fu%3Ap%40a.example&token=otso_x")!))
    }

    func testDiscoveryRefusesAnotherHost() async {
        let server = URL(string: "https://mac.example.ts.net:5180")!
        do {
            _ = try await OtsoServerClient.discover(server, transport: { [self] req in reply(req, #"{"otso":{"versions":[1],"api":"https://evil.example/api/v1"}}"#) })
            XCTFail("A different host must be refused")
        } catch {}
        let found = try? await OtsoServerClient.discover(server, transport: { [self] req in
            XCTAssertEqual(req.url?.path, "/.well-known/otso")
            XCTAssertNil(req.value(forHTTPHeaderField: "Authorization"))
            return reply(req, #"{"otso":{"versions":[1],"api":"https://mac.example.ts.net:5180/api/v1"}}"#)
        })
        XCTAssertEqual(found, api)
    }

    func testSearchSendsTokenAndDecodesPage() async throws {
        let client = OtsoServerClient(api: api, token: "otso_t", transport: { [self] req in
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer otso_t")
            let q = URLComponents(url: req.url!, resolvingAgainstBaseURL: false)!.queryItems!
            XCTAssertEqual(req.url?.path, "/api/v1/search")
            XCTAssertEqual(q.first { $0.name == "q" }?.value, "tea & cake")
            XCTAssertEqual(q.first { $0.name == "sources" }?.value, "notes,safari")
            return reply(req, #"{"query":"tea & cake","results":[{"id":7,"source":"notes","type":"note","title":"Tea","snippet":"&lt;b&gt; <mark>tea</mark> &amp; cake","date":"2024-03-01T12:00:00.000Z","url":null}],"facets":[{"source":"notes","count":1}],"total":1,"nextOffset":null}"#)
        })
        let page = try await client.search("tea & cake", sources: ["notes", "safari"])
        XCTAssertEqual(page.total, 1)
        XCTAssertNil(page.nextOffset)
        XCTAssertEqual(page.results.first?.date, ISO8601DateFormatter().date(from: "2024-03-01T12:00:00Z"))
        XCTAssertEqual(OtsoSnippet.parts(page.results[0].snippet), [.init(text: "<b> ", highlighted: false), .init(text: "tea", highlighted: true), .init(text: " & cake", highlighted: false)])
    }

    func testSearchEncodesPlusSoServersDoNotReadASpace() async throws {
        let client = OtsoServerClient(api: api, token: "otso_t", transport: { [self] req in
            XCTAssertTrue(req.url!.absoluteString.contains("q=C%2B%2B"), req.url!.absoluteString)
            return reply(req, #"{"query":"C++","results":[],"facets":[],"total":0,"nextOffset":null}"#)
        })
        _ = try await client.search("C++")
    }

    func testOnThisDayUsesThePhonesDay() {
        let date = ISO8601DateFormatter().date(from: "2026-03-02T02:00:00Z")!
        let items = OtsoServerClient.dayQuery(date, timeZone: TimeZone(identifier: "America/New_York")!)
        XCTAssertEqual(items.first { $0.name == "date" }?.value, "2026-03-01")
        XCTAssertEqual(items.first { $0.name == "tzOffset" }?.value, "-300")
    }

    func testSourcesAndArchive() async throws {
        let client = OtsoServerClient(api: api, token: "otso_t", transport: { [self] req in
            if req.httpMethod == "PUT" {
                XCTAssertEqual(req.url?.path, "/api/v1/sources/safari-mac/archived")
                XCTAssertEqual(String(data: req.httpBody!, encoding: .utf8), #"{"archived":true}"#)
                return reply(req, #"{"name":"safari-mac","archived":true}"#)
            }
            return reply(req, #"{"sources":[{"name":"notes","total":3,"undated":0,"firstDate":"2020-01-01","lastDate":"2026-11-20","archived":false,"lastSync":{"at":"2026-11-28T10:00:00Z","ok":false,"error":"Timed out","device":"mini"}}]}"#)
        })
        let sources = try await client.sources()
        XCTAssertEqual(sources.first?.lastSync?.ok, false)
        XCTAssertEqual(sources.first?.lastSync?.error, "Timed out")
        XCTAssertEqual(sources.first?.quietDays(now: ISO8601DateFormatter().date(from: "2026-11-29T00:00:00Z")!), 9)
        let archived = try await client.setArchived("safari-mac", true)
        XCTAssertTrue(archived)
    }

    func testErrorsAreFriendlyAndCarryStatus() async {
        let client = OtsoServerClient(api: api, token: "otso_secret", transport: { [self] req in reply(req, #"{"error":{"code":"unauthorized","message":"otso_secret"}}"#, 401) })
        do { _ = try await client.info(); XCTFail() } catch let e as OtsoError {
            XCTAssertEqual(e.status, 401)
            XCTAssertFalse(e.message.contains("otso_secret"))
        } catch { XCTFail("\(error)") }
    }

    func testDocumentFlattensMetadata() throws {
        let doc = try JSONDecoder().decode(OtsoDocument.self, from: Data(#"{"id":1,"source":"notes","type":"note","title":"T","content":"Body","date":null,"url":"https://example.com/1","metadata":{"tags":["a","b"],"words":120,"pinned":true,"empty":""}}"#.utf8))
        XCTAssertEqual(doc.details, ["tags": "a, b", "words": "120", "pinned": "Yes"])
        XCTAssertNil(doc.date)
    }

    func testCaptureSendsIdAndDecodes() async throws {
        let id = UUID(uuidString: "6F1C2A9E-8D4B-4C1E-9A57-2F0B3D6E1A44")!
        let client = OtsoServerClient(api: api, token: "otso_t", transport: { [self] req in
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.url?.path, "/api/v1/capture")
            let body = try JSONSerialization.jsonObject(with: req.httpBody!) as! [String: String]
            XCTAssertEqual(body["id"], "6f1c2a9e-8d4b-4c1e-9a57-2f0b3d6e1a44")
            XCTAssertEqual(body["url"], "https://example.org/notes")
            XCTAssertEqual(body["text"], "Try 75% hydration")
            XCTAssertNil(body["title"])
            return reply(req, #"{"capture":{"id":"6f1c2a9e-8d4b-4c1e-9a57-2f0b3d6e1a44","source":"capture","type":"bookmark","title":null,"text":"Try 75% hydration","url":"https://example.org/notes","date":"2026-11-29T04:12:00.000Z"}}"#, 201)
        })
        let saved = try await client.capture(id: id, text: "  Try 75% hydration\n", url: URL(string: "https://example.org/notes"), title: "  ")
        XCTAssertEqual(saved.type, "bookmark")
        XCTAssertEqual(saved.url?.host, "example.org")
        XCTAssertNotNil(saved.date)
    }

    func testCaptureNeedsTextOrLink() async {
        let client = OtsoServerClient(api: api, token: "otso_t", transport: { _ in XCTFail("nothing to send"); throw URLError(.badURL) })
        do { _ = try await client.capture(text: "   "); XCTFail() } catch {}
    }
}
