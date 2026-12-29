import XCTest
@testable import OtsoKit

final class MarkdownStyleTests: XCTestCase {
    private func text(_ source: String, _ kind: MarkdownSpan.Kind) -> [String] {
        MarkdownStyle.spans(in: source).filter { $0.kind == kind }.map { (source as NSString).substring(with: $0.range) }
    }

    func testBoldAndItalicMarkTheirDelimiters() {
        let source = "Some **bold** and *soft* words"
        XCTAssertEqual(text(source, .strong), ["**bold**"])
        XCTAssertEqual(text(source, .emphasis), ["*soft*"])
        XCTAssertEqual(text(source, .marker), ["**", "**", "*", "*"])
    }

    func testHeadingMarksItsHashes() {
        let source = "Intro\n\n## A heading\n\nBody"
        XCTAssertEqual(text(source, .heading(2)), ["## A heading"])
        XCTAssertEqual(text(source, .marker), ["## "])
    }

    func testLinkFadesItsAddress() {
        let source = "See [the post](https://example.com/a) now"
        XCTAssertEqual(text(source, .link), ["[the post](https://example.com/a)"])
        XCTAssertEqual(text(source, .marker), ["[", "](https://example.com/a)"])
    }

    func testCodeQuotesAndLists() {
        let source = "> quoted\n\n- item\n\nUse `code` here\n\n```\nlet x = 1\n```"
        XCTAssertEqual(text(source, .quote), ["> quoted"])
        XCTAssertEqual(text(source, .code), ["`code`"])
        XCTAssertEqual(text(source, .codeBlock).count, 1)
        XCTAssertEqual(text(source, .marker), ["> ", "- ", "`", "`", "```", "```"])
    }

    func testOffsetsCountUTF16AfterEmoji() {
        let source = "😀 café **bold**"
        XCTAssertEqual(text(source, .strong), ["**bold**"])
    }

    /// cmark gives inline columns on a paragraph's later lines as if they were indented like its first,
    /// which is wrong for lazy lines after a list item or quote, and for indented continuation lines.
    func testLaterLinesOfAParagraphKeepTheirOwnIndent() {
        for (source, marks) in [
            ("- item\n**strong** x", ["- ", "**", "**"]),
            ("> quote\n**strong** x", ["> ", "**", "**"]),
            ("> quote\n>   **strong** x", ["> ", ">   ", "**", "**"]),
            ("para\n  **x**", ["**", "**"]),
            ("1. a\n   b **c**\nlazy **d**", ["1. ", "**", "**", "**", "**"]),
            ("  - x\n    - y\n**z**", ["- ", "- ", "**", "**"]),
            ("- item\n**strong*soft [site](https://a.example/)***", ["- ", "**", "*", "[", "](https://a.example/)", "*", "**"]),
        ] {
            XCTAssertEqual(text(source, .marker).sorted(), marks.sorted(), source)
        }
        XCTAssertEqual(text("- item\nlazy **bold** end", .strong), ["**bold**"])
        XCTAssertEqual(text("- item\nsee [it](https://a.example/)", .link), ["[it](https://a.example/)"])
    }

    /// cmark gives emphasis that closes together with its parent the parent's end; the markers stay apart.
    func testNestedEmphasisClosingTogether() {
        XCTAssertEqual(text("**a*b***", .emphasis), ["*b*"])
        XCTAssertEqual(text("**a*b***", .marker).sorted(), ["*", "*", "**", "**"])
        XCTAssertEqual(text("***a***", .strong), ["**a**"])
        XCTAssertEqual(text("***a***", .marker).sorted(), ["*", "*", "**", "**"])
        XCTAssertEqual(text("*a **b***", .strong), ["**b**"])
        XCTAssertEqual(text("~~gone~~ and ~one~", .strikethrough), ["~~gone~~", "~one~"])
        XCTAssertEqual(text("~~gone~~ and ~one~", .marker), ["~~", "~~", "~", "~"])
    }

    func testPlainTextHasNoSpans() {
        XCTAssertEqual(MarkdownStyle.spans(in: "Just words.\nMore words."), [])
        XCTAssertEqual(MarkdownStyle.spans(in: ""), [])
    }

    /// The syntax that is hidden while the caret is elsewhere.
    private func hidden(_ source: String) -> [String] {
        MarkdownStyle.spans(in: source).filter { $0.kind == .marker && $0.within != nil }.map { (source as NSString).substring(with: $0.range) }
    }

    func testSyntaxHidesOnlyWhereSomethingShowsInItsPlace() {
        XCTAssertEqual(hidden("## A **b** [c](https://example.com)").sorted(), ["## ", "**", "**", "[", "](https://example.com)"].sorted())
        XCTAssertEqual(hidden("[](https://example.com) and ![](https://example.com/a.jpg) here"), [])
        XCTAssertEqual(hidden("## "), [])
        XCTAssertEqual(hidden("- one\n1. two"), [], "A list keeps its bullets and numbers")
        XCTAssertEqual(hidden("> said\n>\n> more"), ["> ", ">", "> "])
        XCTAssertEqual(hidden("> "), [])
        XCTAssertEqual(hidden("```\nlet x = 1\n```"), ["```", "```"])
        XCTAssertEqual(hidden("```\nlet x = 1"), [], "A fence still being written shows")
        let bold = MarkdownStyle.spans(in: "a **b** c").filter { $0.kind == .marker }
        XCTAssertEqual(bold.map(\.within), [NSRange(location: 2, length: 5), NSRange(location: 2, length: 5)])
    }

    func testListItemsAndRules() {
        let source = "- one\n  - two\n1. three\n\n---\n\nend"
        XCTAssertEqual(text(source, .bullet), ["-", "-"])
        XCTAssertEqual(text(source, .itemStart), ["- ", "  - ", "1. "])
        XCTAssertEqual(text(source, .rule), ["---"])
    }

    private func figures(_ source: String) -> [(PostFigure, String)] {
        MarkdownStyle.spans(in: source).compactMap { span in
            guard case .figure(let figure) = span.kind else { return nil }
            XCTAssertEqual(span.within, span.range)
            return (figure, (source as NSString).substring(with: span.range))
        }
    }

    func testFiguresInAPost() {
        let video = #"<figure class="align-right narrow"><img src="https://example.com/a.mp4" alt="screen"></figure>"#
        let captioned = "<figure>\n<img src=\"https://example.com/b.webp\" alt=\"Says &quot;is:published&quot;\" width=\"600\" height=\"1200\">\n<figcaption>A <em>search</em> &amp; more</figcaption>\n</figure>"
        let source = "Words 😀 first.\n\n\(video)\n\nThen.\n\n---\n\n\(captioned)\nRight after.\n\n![one](https://example.com/1.jpg)\n![two](https://example.com/2.jpg)\n\nend"
        let found = figures(source)
        XCTAssertEqual(found.map(\.1), [video, captioned, "![one](https://example.com/1.jpg)", "![two](https://example.com/2.jpg)"])
        XCTAssertEqual(found[0].0.align, .narrow)
        XCTAssertTrue(found[0].0.isVideo)
        XCTAssertEqual(found[1].0.alt, "Says \"is:published\"")
        XCTAssertEqual(found[1].0.captionText, "A search & more")
        XCTAssertEqual(found[1].0.width, 600)
        XCTAssertEqual(found[2].0.alt, "one")
        XCTAssertEqual(text(source, .emphasis), [], "A caption's formatting belongs to the picture")
    }

    func testWhatIsNotAFigureStaysText() {
        for source in [
            "An ![inline](https://example.com/1.jpg) picture",
            #"<figure><img src="https://example.com/a.jpg" onload="x"></figure>"#,
            #"<figure class="wide"><img src="https://example.com/a.jpg"></figure>"#,
            #"<figure><img src="https://example.com/a.jpg"><img src="https://example.com/b.jpg"></figure>"#,
            "```\n<figure><img src=\"https://example.com/a.jpg\" alt=\"\"></figure>\n```",
            #"<figure><img src="https://example.com/a.jpg" alt=""#,
        ] { XCTAssertTrue(figures(source).isEmpty, source) }
    }

    func testFiguresAreWrittenBack() throws {
        for source in [
            #"<figure class="align-right"><img src="https://example.com/a.jpg?a=1&amp;b=2" alt="A &lt;b&gt;"><figcaption>See <a href="/x">this</a></figcaption></figure>"#,
            #"<figure><img src="https://example.com/a.jpg" alt="" width="10" height="20"></figure>"#,
            #"<img src="https://example.com/a.jpg" alt="x">"#,
            #"![a \[b\]](https://example.com/a.jpg)"#,
        ] { XCTAssertEqual(try XCTUnwrap(PostFigure(source)).source, source) }
        var image = try XCTUnwrap(PostFigure("![a](https://example.com/a.jpg)"))
        image.caption = "One\n\ntwo"
        XCTAssertEqual(image.source, #"<figure><img src="https://example.com/a.jpg" alt="a"><figcaption>One two</figcaption></figure>"#)
        image.caption = ""
        XCTAssertEqual(image.source, "![a](https://example.com/a.jpg)")
    }

    func testCharacterReferencesInAPicture() throws {
        var image = try XCTUnwrap(PostFigure(#"<img src="https://example.com/a.jpg?a=1&#38;b=2" alt="&#169; &#x2019; &amp;lt;">"#))
        XCTAssertEqual(image.src, "https://example.com/a.jpg?a=1&b=2")
        XCTAssertEqual(image.alt, "© ’ &lt;")
        image.alt = "New"
        XCTAssertEqual(image.source, #"<img src="https://example.com/a.jpg?a=1&amp;b=2" alt="New">"#)
        for source in [
            #"<img src="https://example.com/a.jpg" alt="&copy;">"#,
            ##"<img src="https://example.com/a.jpg" alt="&#150;">"##,
            "![&copy;](https://example.com/a.jpg)",
        ] { XCTAssertNil(PostFigure(source), source) }
    }

    func testEditingOnePictureKeepsTheNext() throws {
        let one = "![one](https://example.com/1.jpg)", two = "![two](https://example.com/2.jpg)"
        func edited(_ text: String, _ picture: String, _ change: (inout PostFigure) -> Void) throws -> String {
            var figure = try XCTUnwrap(PostFigure(picture))
            change(&figure)
            let edit = PostFigure.edit(text, (text as NSString).range(of: picture), to: figure)
            return (text as NSString).replacingCharacters(in: edit.range, with: edit.source)
        }
        func removed(_ text: String, _ picture: String) -> String {
            let edit = PostFigure.edit(text, (text as NSString).range(of: picture), to: nil)
            return (text as NSString).replacingCharacters(in: edit.range, with: edit.source)
        }
        let figure = #"<figure class="align-right"><img src="https://example.com/1.jpg" alt="one"></figure>"#
        let moved = try edited("\(one)\n\(two)\n\nend", one) { $0.align = .right }
        XCTAssertEqual(moved, "\(figure)\n\n\(two)\n\nend")
        XCTAssertEqual(figures(moved).map(\.1), [figure, two])
        XCTAssertEqual(try edited("\(one)\n\nend", one) { $0.align = .right }, "\(figure)\n\nend")
        XCTAssertEqual(try edited(one, one) { $0.align = .right }, figure)
        XCTAssertEqual(try edited("\(one)\n\(two)", one) { $0.alt = "new" }, "![new](https://example.com/1.jpg)\n\(two)")
        XCTAssertEqual(removed("a\n\n\(one)\n\nend", one), "a\n\nend")
        XCTAssertEqual(removed("\(one)\n\(two)\n\nend", two), "\(one)\n\nend")
        XCTAssertEqual(removed("\(one)\n\(two)\n\nend", one), "\(two)\n\nend")
    }

    func testHTMLTagsFormatTheirWords() {
        let source = "A <em>soft</em> and <strong>hard</strong> <a href=\"https://example.com/?a=1\">link</a>, `<b>no</b>`, 1 < 2 and <https://example.com>"
        XCTAssertEqual(text(source, .emphasis), ["<em>soft</em>"])
        XCTAssertEqual(text(source, .strong), ["<strong>hard</strong>"])
        XCTAssertTrue(text(source, .link).contains("<a href=\"https://example.com/?a=1\">link</a>"))
        XCTAssertTrue(hidden(source).contains("<a href=\"https://example.com/?a=1\">"))
        XCTAssertEqual(hidden("<em></em> <em>open\n\nclosed</em> <span>x</span>"), [])
        XCTAssertEqual(text("<ai by=\"Bot\">\n\nOne.\n\nTwo.\n\n</ai>", .aside).count, 1)
        XCTAssertEqual(hidden("<p>Hello <i>there</i></p>").sorted(), ["</i>", "</p>", "<i>", "<p>"])
    }
}
