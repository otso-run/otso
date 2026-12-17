import XCTest
@testable import OtsoKit

final class ListContinuationTests: XCTestCase {
    /// Presses Return at `|` and gives back the text with `|` where the caret ends up, or nil for a plain new line.
    private func press(_ marked: String) -> String? {
        let caret = (marked as NSString).range(of: "|").location
        let text = (marked as NSString).replacingCharacters(in: NSRange(location: caret, length: 1), with: "")
        guard let edit = ListContinuation.returnKey(in: text, selection: NSRange(location: caret, length: 0)) else { return nil }
        let result = (text as NSString).replacingCharacters(in: edit.range, with: edit.text) as NSString
        return result.replacingCharacters(in: NSRange(location: edit.caret, length: 0), with: "|")
    }

    func testBulletsContinueWithTheSameMarker() {
        XCTAssertEqual(press("- milk|"), "- milk\n- |")
        XCTAssertEqual(press("* eggs|"), "* eggs\n* |")
        XCTAssertEqual(press("+ flour|"), "+ flour\n+ |")
    }

    func testNumbersCount() {
        XCTAssertEqual(press("1. one\n2. two|"), "1. one\n2. two\n3. |")
        XCTAssertEqual(press("9) nine|"), "9) nine\n10) |")
    }

    func testIndentAndTaskBoxesCarryOver() {
        XCTAssertEqual(press("- top\n  - nested|"), "- top\n  - nested\n  - |")
        XCTAssertEqual(press("- [x] done|"), "- [x] done\n- [ ] |")
        XCTAssertEqual(press("- [ ] todo|"), "- [ ] todo\n- [ ] |")
    }

    func testQuotesContinue() {
        XCTAssertEqual(press("> a thought|"), "> a thought\n> |")
    }

    func testEmptyItemEndsTheList() {
        XCTAssertEqual(press("- milk\n- |"), "- milk\n|")
        XCTAssertEqual(press("1. one\n2. |\nafter"), "1. one\n|\nafter")
        XCTAssertEqual(press("- [ ] |"), "|")
    }

    func testReturnMidItemSplitsIt() {
        XCTAssertEqual(press("- milk| and eggs"), "- milk\n- | and eggs")
    }

    func testCodeBlocksAreLeftAlone() {
        XCTAssertNil(press("```yaml\n- name: example|\n```"))
        XCTAssertNil(press("~~~\n> not a quote|"))
        XCTAssertEqual(press("```\ncode\n```\n- after|"), "```\ncode\n```\n- after\n- |")
    }

    func testOrdinaryLinesAreLeftAlone() {
        XCTAssertNil(press("Just a sentence|"))
        XCTAssertNil(press("|- item"))
        XCTAssertNil(press("**bold**|"))
        XCTAssertNil(press("-no space|"))
        XCTAssertNil(ListContinuation.returnKey(in: "- item", selection: NSRange(location: 2, length: 3)))
    }
}
