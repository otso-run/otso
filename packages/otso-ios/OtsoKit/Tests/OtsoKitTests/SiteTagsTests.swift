import XCTest
@testable import OtsoKit

final class SiteTagsTests: XCTestCase {
    private let me = URL(string: "https://example.com/")!
    private func client(_ answer: @escaping ([String: String], URL) -> (Data, HTTPURLResponse)) -> MicropubClient {
        MicropubClient(endpoint: URL(string: "https://example.com/micropub")!, token: "t", transport: { request in
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!.queryItems ?? []
            return answer(Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { $1 }), request.url!)
        })
    }

    func testCategoryQueryComesFirst() async throws {
        let tags = try await client { query, url in
            XCTAssertEqual(query["q"], "category")
            return reply(url, #"{"categories":["web",{"name":"Food"},"Web","https://p.example/"]}"#)
        }.siteTags(me: me, web: noPages)
        XCTAssertEqual(tags, ["web", "Food"])
    }

    func testPublicTagListWorksWithATokenThatMayOnlyPost() async throws {
        let tags = try await client { query, url in
            XCTAssertEqual(query["q"], "category")
            return reply(url, "{}", status: 400)
        }.siteTags(me: me, web: { request in
            XCTAssertEqual(request.url?.absoluteString, "https://example.com/tags.json")
            return reply(request.url!, #"["garden","web","Garden"]"#)
        })
        XCTAssertEqual(tags, ["garden", "web"])
    }

    func testPostsAreReadWhenTheSiteListsNoTags() async throws {
        let tags = try await client { query, url in
            if query["q"] == "category" { return reply(url, "{}", status: 400) }
            XCTAssertEqual(query["properties[]"], "category")
            if query["after"] == nil {
                return reply(url, #"{"items":[{"properties":{"url":["https://example.com/1"],"category":["art"]}},{"properties":{"category":["web","art"]}}],"paging":{"after":"x"}}"#)
            }
            return reply(url, #"{"items":[{"properties":{"category":["Web"]}},{"properties":{"category":["web","food"]}}]}"#)
        }.siteTags(me: me, web: noPages)
        XCTAssertEqual(tags, ["web", "art", "food"])
    }

    func testTagsAreKeptForADayAndSurviveAFailedFetch() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("site-tags.json")
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let kept = SiteTags(file: file), start = Date(timeIntervalSince1970: 1_000)
        XCTAssertTrue(kept.isDue(me, now: start))
        _ = try await kept.refresh(me, client: client { _, url in reply(url, #"{"categories":["web"]}"#) }, now: start, web: noPages)
        XCTAssertEqual(SiteTags(file: file).load(me), ["web"])
        XCTAssertFalse(kept.isDue(me, now: start + SiteTags.day))
        let later = start + SiteTags.day + 1
        XCTAssertTrue(kept.isDue(me, now: later))
        do {
            _ = try await kept.refresh(me, client: client { _, url in reply(url, "{}", status: 500) }, now: later, web: noPages)
            XCTFail("A failing site has no tags to keep")
        } catch {}
        XCTAssertEqual(kept.load(me), ["web"])
        XCTAssertEqual(kept.load(URL(string: "https://other.example/")!), [])
        kept.clear()
        XCTAssertEqual(kept.load(me), [])
    }

    func testAFeedReadToItsEndMayMissPosts() {
        var library = Library()
        XCTAssertFalse(library.hasEveryPost)
        library.replace(with: [], source: .feed)
        XCTAssertTrue(library.isComplete)
        XCTAssertFalse(library.hasEveryPost)
        library.replace(with: [], source: .micropub, complete: false)
        XCTAssertFalse(library.hasEveryPost)
        library.replace(with: [], source: .micropub)
        XCTAssertTrue(library.hasEveryPost)
    }
}

private func reply(_ url: URL, _ body: String, status: Int = 200) -> (Data, HTTPURLResponse) {
    (Data(body.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
}

/// The site's public pages: none of the addresses asked for exist.
private func noPages(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) { reply(request.url!, "Not found", status: 404) }
