import XCTest
@testable import OtsoKit

/// The same cases as the Android app's `DraftOrderTest.kt`, so every device puts drafts in the same places.
final class DraftOrderTests: XCTestCase {
    private static func id(_ n: Int) -> UUID { UUID(uuidString: String(format: "%08d-0000-4000-8000-000000000000", n))! }
    private func draft(_ n: Int, _ title: String, _ position: Double?, tags: String = "") -> Draft {
        var d = Draft(kind: .article)
        d.id = Self.id(n); d.title = title; d.position = position; d.tags = tags
        return d
    }
    /// Newest changes first, as the store loads them.
    private var drafts: [Draft] { [draft(1, "pears", 1000), draft(2, "Apples", 4000), draft(3, "Zucchini", 3000), draft(4, "bananas", 2000)] }
    private func order(_ drafts: [Draft], _ sort: DraftSort = .custom) -> [Int] {
        DraftOrder.arrange(drafts, by: sort).map { Int($0.id.uuidString.prefix(8))! }
    }
    private func placing(_ drafts: [Draft], _ changes: [UUID: Double]) -> [Draft] {
        drafts.map { var d = $0; d.position = changes[d.id] ?? d.position; return d }
    }
    private func move(_ drafts: [Draft], _ n: Int, _ above: Int?, _ below: Int?, now: Double = 5) -> [Draft] {
        placing(drafts, DraftOrder.moving(Self.id(n), above: above.map(Self.id), below: below.map(Self.id), in: DraftOrder.places(drafts), now: Date(timeIntervalSince1970: now)))
    }

    func testTheThreeOrders() {
        XCTAssertEqual(order(drafts, .updated), [1, 2, 3, 4])
        XCTAssertEqual(order(drafts, .alphabetical), [2, 4, 1, 3])
        XCTAssertEqual(order(drafts, .custom), [2, 3, 4, 1])
    }

    func testMovingChangesOneDraft() {
        XCTAssertEqual(DraftOrder.moving(Self.id(1), above: Self.id(2), below: Self.id(3), in: DraftOrder.places(drafts)), [Self.id(1): 3500])
        XCTAssertEqual(order(move(drafts, 1, 2, 3)), [2, 1, 3, 4])
        XCTAssertEqual(order(move(drafts, 2, 1, nil)), [3, 4, 1, 2])
        XCTAssertEqual(order(move(drafts, 4, nil, 2)), [4, 2, 3, 1])
    }

    func testADraftMadeAfterAMoveToTheTopGoesFirst() {
        XCTAssertEqual(order(move(drafts, 4, nil, 2) + [draft(5, "new", 5001)]), [5, 4, 2, 3, 1])
        XCTAssertTrue(DraftOrder.movingToTop(Self.id(2), in: DraftOrder.places(drafts)).isEmpty)
        XCTAssertEqual(Set(DraftOrder.movingToTop(Self.id(3), in: DraftOrder.places(drafts)).keys), [Self.id(3)])
    }

    func testMovingInAFilteredListStaysBesideTheDraftAbove() {
        // Only 2 and 1 show; 4 goes between them, and lands right below 2, above the hidden 3.
        XCTAssertEqual(order(move(drafts, 4, 2, 1)), [2, 4, 3, 1])
    }

    func testDraftsAtTheSamePlaceAreSpreadApart() {
        let same = (1...6).map { draft($0, "t", 1000) }
        XCTAssertEqual(order(move(same, 6, 1, 2)), [1, 6, 2, 3, 4, 5])
        let between = same + [draft(10, "top", 2000), draft(9, "end", 0)]
        XCTAssertEqual(order(move(between, 5, 2, 3)), [10, 1, 2, 5, 3, 4, 6, 9])
    }

    func testMovingBetweenTheSameTwoManyTimesKeepsTheOrder() {
        var list = drafts
        var expected = order(drafts)
        for _ in 0..<200 {
            let n = expected[2]
            list = move(list, n, expected[0], expected[1])
            expected = [expected[0], n, expected[1]] + expected.dropFirst(3)
            XCTAssertEqual(order(list), expected)
        }
    }

    func testADraftSavedBeforePositionsWereKeptStillLoads() throws {
        var old = try JSONSerialization.jsonObject(with: JSONEncoder().encode(draft(1, "a", 1000))) as! [String: Any]
        old["position"] = nil
        let read = try JSONDecoder().decode(Draft.self, from: JSONSerialization.data(withJSONObject: old))
        XCTAssertNil(read.position)
        XCTAssertEqual(read.place, (read.modified.timeIntervalSince1970 * 1000).rounded())
    }

    func testFilteringByTagsNeedsEveryPickedTag() {
        let tagged = [draft(1, "a", 0, tags: "Web, food"), draft(2, "b", 0, tags: "web"), draft(3, "c", 0)]
        XCTAssertEqual(tagged.filter { Tags.matches($0.tags, ["web"]) }.count, 2)
        XCTAssertEqual(tagged.filter { Tags.matches($0.tags, ["web", "Food"]) }.map(\.title), ["a"])
        XCTAssertEqual(tagged.filter { Tags.matches($0.tags, []) }.count, 3)
        XCTAssertEqual(Tags.active(["web", "gone"], in: tagged.flatMap { Tags.list($0.tags) }), ["web"])
    }

    func testTagsAreAddedOnceAndRanked() {
        XCTAssertEqual(Tags.add("#Web, slow travel, food", to: "web"), "web, slow travel, food")
        XCTAssertEqual(Tags.remove("WEB", from: "web, food"), "food")
        XCTAssertEqual(Tags.ranked(["web", "food", "Web", "https://p.example/", " "]), ["web", "food"])
        XCTAssertEqual(Tags.suggestions(for: "f", current: "web", known: ["web", "food", "slow food", "art"]), ["food", "slow food"])
    }
}
