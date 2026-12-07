import XCTest
@testable import OtsoKit

final class OtsoArchiveCacheTests: XCTestCase {
    private var folder: URL!
    override func setUp() { folder = FileManager.default.temporaryDirectory.appendingPathComponent("otso-cache-\(UUID().uuidString)") }
    override func tearDown() { try? FileManager.default.removeItem(at: folder) }

    private func page(_ query: String) throws -> OtsoSearchPage {
        try JSONDecoder().decode(OtsoSearchPage.self, from: Data(#"{"query":"\#(query)","results":[{"id":7,"source":"notes","type":"note","title":"Tea","snippet":"<mark>tea</mark> &amp; cake","date":"2024-03-01T12:00:00.000Z","url":"https://example.com/tea"}],"facets":[{"source":"notes","count":1}],"total":1,"nextOffset":null}"#.utf8))
    }

    func testSearchRoundTripsInTheAPIShape() throws {
        let cache = OtsoArchiveCache(directory: folder)
        let saved = try page("Tea")
        cache.saveSearch(saved)
        let back = try XCTUnwrap(cache.search("  tea "))
        XCTAssertEqual(back.value, saved)
        XCTAssertEqual(back.value.results[0].date, saved.results[0].date)
        XCTAssertEqual(back.value.results[0].url?.host, "example.com")
        XCTAssertNil(cache.search("coffee"))
    }

    func testOldestSearchesGo() throws {
        var cache = OtsoArchiveCache(directory: folder)
        cache.maxSearches = 2
        let start = Date(timeIntervalSince1970: 1_000_000)
        for (i, q) in ["a", "b", "c"].enumerated() { cache.saveSearch(try page(q), now: start.addingTimeInterval(Double(i))) }
        XCTAssertNil(cache.search("a"))
        XCTAssertEqual(cache.savedSearches(), ["c", "b"])
    }

    func testOnThisDayIsOnlyForItsDay() throws {
        let cache = OtsoArchiveCache(directory: folder)
        let utc = TimeZone(identifier: "UTC")!
        cache.saveOnThisDay(.sample)
        let day = ISO8601DateFormatter().date(from: "2026-11-29T12:00:00Z")!
        XCTAssertEqual(cache.onThisDay(for: day, timeZone: utc)?.value, .sample)
        XCTAssertNil(cache.onThisDay(for: day.addingTimeInterval(86_400), timeZone: utc))
        XCTAssertEqual(OtsoOnThisDay.sample.highlight?.year, 2019)
        XCTAssertEqual(OtsoOnThisDay.sample.highlight?.entry.title, "Prospect Park, first snow")
    }

    func testDocumentsKeepTheirDetailsAndClearForgetsAll() throws {
        let cache = OtsoArchiveCache(directory: folder)
        let doc = try JSONDecoder().decode(OtsoDocument.self, from: Data(#"{"id":1,"source":"notes","type":"note","title":"T","content":"Body","date":null,"url":null,"metadata":{"tags":["a","b"],"words":120}}"#.utf8))
        cache.saveDocument(doc)
        XCTAssertEqual(cache.document(1)?.value, doc)
        XCTAssertEqual(cache.document(1)?.value.details["tags"], "a, b")
        cache.clear()
        XCTAssertNil(cache.document(1))
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
    }
}
