import XCTest
@testable import OtsoKit

final class PostLinksTests: XCTestCase {
    private func post(_ slug: String, _ name: String = "", text: String = "", draft: Bool = false) -> Post {
        var post = Post(url: URL(string: "https://example.com/\(slug)")!, kind: .note)
        post.name = name; post.text = text; post.isDraft = draft
        return post
    }

    private var links: PostLinks {
        PostLinks([post("bread-2", "More about bread"), post("bread", "Bread and butter"), post("cafe", "Café notes"),
                   post("walk", text: "Walked along the canal with a loaf of bread"), post("wip", "Bread draft", draft: true), post("photo")])
    }

    func testNamesThatStartWithWhatWasTypedComeFirst() {
        XCTAssertEqual(links.matching("bread").map(\.url.lastPathComponent), ["bread", "bread-2", "walk"])
        XCTAssertEqual(links.matching("cafe").map(\.url.lastPathComponent), ["cafe"])
        XCTAssertEqual(links.matching("").count, 4)
        XCTAssertTrue(links.matching("nothing like it").isEmpty)
    }

    func testFindsTheLinkBeingTyped() {
        XCTAssertEqual(PostLinks.query(in: "See [[bre", caret: 9)?.name, "bre")
        XCTAssertEqual(PostLinks.query(in: "[[", caret: 2)?.name, "")
        XCTAssertEqual(PostLinks.query(in: "[[bread|this", caret: 12)?.label, "this")
        for text in ["[bre", "[[bread]] and", "![[bre", "if [[ -f", "[[one\ntwo"] {
            XCTAssertNil(PostLinks.query(in: text, caret: text.utf16.count), text)
        }
        XCTAssertNil(PostLinks.query(in: "[[", caret: 1))
    }

    func testPickingAPostWritesALink() throws {
        let text = "👋🏽 [[bre]] now", caret = (text as NSString).range(of: "bre").location + 3
        let pick = try XCTUnwrap(links.suggestions(in: text, caret: caret, markdown: true).first)
        XCTAssertEqual(pick.title, "Bread and butter")
        XCTAssertEqual(pick.detail, "/bread")
        XCTAssertEqual(pick.edit.applied(to: text), "👋🏽 [Bread and butter](https://example.com/bread) now")
        XCTAssertEqual(pick.edit.caret, "👋🏽 [Bread and butter](https://example.com/bread)".utf16.count)
        XCTAssertEqual(links.suggestions(in: text, caret: caret, markdown: false).first?.edit.applied(to: text), "👋🏽 https://example.com/bread now")
        XCTAssertEqual(links.suggestions(in: "[[bre|this", caret: 10, markdown: true).first?.edit.applied(to: "[[bre|this"), "[this](https://example.com/bread)")
    }

    func testClosingTheBracketsOnAnExactNameLinksIt() {
        let text = "[[café NOTES]]"
        XCTAssertEqual(links.closed(in: text, caret: text.utf16.count, markdown: true)?.applied(to: text), "[Café notes](https://example.com/cafe)")
        XCTAssertNil(links.closed(in: "[[bread]]", caret: 9, markdown: true))
        XCTAssertNil(links.closed(in: "[[]]", caret: 4, markdown: true))
        XCTAssertNil(PostLinks([post("a", "Same"), post("b", "Same")]).closed(in: "[[Same]]", caret: 8, markdown: true))
    }

    func testLabels() {
        XCTAssertEqual(PostLinks.markdown("a [b]", "https://example.com/x_(y)"), "[a \\[b\\]](https://example.com/x_%28y%29)")
        XCTAssertEqual(PostLinks.label(post("a", text: "Short  one\nsecond line")), "Short one")
        let label = PostLinks.label(post("a", text: String(repeating: "word ", count: 40)))
        XCTAssertTrue(label.count <= 61 && label.hasSuffix("word…"), label)
    }

    func testSuggestsPeopleOnEveryNetwork() throws {
        let follows = [FollowedAccount(service: .bluesky, handle: "alice.example", name: "Alice"), FollowedAccount(service: .mastodon, handle: "ali@social.example", name: "Ali")]
        let help = WritingHelp(links: links, follows: follows, markdown: true)
        let text = "🎉 with @ali today", caret = (text as NSString).range(of: "@ali").location + 4
        let found = help.suggestions(in: text, caret: caret)
        XCTAssertEqual(found.map(\.detail), ["@ali@social.example", "@alice.example"])
        XCTAssertEqual(found.last?.edit.applied(to: text), "🎉 with @alice.example today")
        XCTAssertEqual(found.last?.edit.caret, "🎉 with @alice.example ".utf16.count)
        XCTAssertTrue(help.suggestions(in: "@alice.example", caret: 14).isEmpty)
        XCTAssertTrue(help.suggestions(in: "me@ali", caret: 6).isEmpty)
        XCTAssertEqual(help.suggestions(in: "[[bre", caret: 5).first?.title, "Bread and butter")
    }
}
