import XCTest
@testable import OtsoKit

final class ReleaseNotesTests: XCTestCase {
    private let notes = ReleaseNotes.parse("""
    # Release notes

    Some words for people reading the file.

    ## 1.3

    - Third,
      on two lines.
    - Another.

    ## 1.2
    - Second.

    ## 1.1
    - First.
    """)

    private func shown(_ current: String, _ seen: String?) -> [String] {
        ReleaseNotes.unseen(notes, current: current, seen: seen).map(\.version)
    }

    func testReadsVersionsAndTheirItems() {
        XCTAssertEqual(notes.map(\.version), ["1.3", "1.2", "1.1"])
        XCTAssertEqual(notes[0].items, ["Third, on two lines.", "Another."])
        XCTAssertEqual(notes[1].items, ["Second."])
    }

    func testShowsEachVersionOnce() {
        XCTAssertEqual(shown("1.3", nil), ["1.3"])
        XCTAssertEqual(shown("1.3", "1.2"), ["1.3"])
        XCTAssertEqual(shown("1.3", "1.3"), [])
    }

    func testIncludesSkippedVersions() { XCTAssertEqual(shown("1.3", "1.1"), ["1.3", "1.2"]) }

    func testShowsOnlyItsOwnNotesAfterGoingBackOrFromAnUnknownVersion() {
        XCTAssertEqual(shown("1.2", "1.3"), ["1.2"])
        XCTAssertEqual(shown("1.3", "1.0"), ["1.3"])
    }

    func testShowsNothingForAVersionWithoutNotes() { XCTAssertEqual(shown("1.4", "1.3"), []) }
}
