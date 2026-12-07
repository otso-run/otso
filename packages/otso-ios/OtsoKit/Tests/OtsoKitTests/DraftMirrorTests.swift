import XCTest
@testable import OtsoKit

final class DraftMirrorTests: XCTestCase {
    private func note(_ content: String, title: String = "") -> Draft {
        var draft = Draft(kind: .note)
        draft.id = UUID(uuidString: "ABCDEF12-0000-0000-0000-000000000000")!
        draft.content = content; draft.title = title
        return draft
    }

    func testMarkdownHasQuotedFrontMatterAndBody() {
        var draft = note("Hello \"world\"\nSecond line", title: "A: title")
        draft.tags = "one, two"
        draft.fields = ["p3k-content-type": "text/markdown", "empty": ""]
        let markdown = DraftExport.markdown(draft)
        XCTAssertEqual(markdown, """
        ---
        type: note
        title: "A: title"
        tags: ["one", "two"]
        fields:
          "p3k-content-type": "text/markdown"
        ---

        Hello "world"
        Second line

        """)
    }

    func testPathsUseTitleOrKindAndShortID() {
        var draft = note("Body text that would otherwise rename the file")
        XCTAssertEqual(DraftExport.paths(draft, folder: "drafts").markdown, "drafts/note-abcdef12.md")
        draft.title = "Café Notes, Part 2!"
        XCTAssertEqual(DraftExport.paths(draft, folder: "").markdown, "cafe-notes-part-2-abcdef12.md")
        XCTAssertEqual(DraftMirror.normalize("/a//b/../ "), "a/b")
    }

    func testPlanWritesNewDraftThenNothingUntilItChanges() {
        var draft = note("First")
        draft.attachments = [Attachment(data: Data([1, 2]), filename: "photo.JPG", mimeType: "image/jpeg")]
        var mirror = DraftMirror(repository: "me/drafts", folder: "drafts")
        let steps = mirror.plan([draft])
        XCTAssertEqual(steps.count, 1)
        XCTAssertEqual(steps[0].writes.map(\.path).last, "drafts/note-abcdef12.md")
        XCTAssertTrue(steps[0].writes[0].path.hasPrefix("drafts/media/abcdef12-") && steps[0].writes[0].path.hasSuffix(".jpg"))
        for write in steps[0].writes { mirror.wrote(write.path, sha: "sha-" + write.path, for: draft.id) }
        mirror.finished(steps[0])
        XCTAssertEqual(mirror.plan([draft]), [])

        // An edit rewrites only the Markdown, not the photo.
        draft.content = "Second"
        let edit = mirror.plan([draft])
        XCTAssertEqual(edit.first?.writes.map(\.path), ["drafts/note-abcdef12.md"])
        XCTAssertEqual(edit.first?.removals.count, 0)
    }

    func testRenameAndDeleteRemoveOldFiles() {
        var draft = note("Words")
        var mirror = DraftMirror(repository: "me/drafts", folder: "")
        for step in mirror.plan([draft]) {
            for write in step.writes { mirror.wrote(write.path, sha: "old", for: draft.id) }
            mirror.finished(step)
        }
        draft.title = "Now titled"
        let rename = mirror.plan([draft])
        XCTAssertEqual(rename.first?.writes.map(\.path), ["now-titled-abcdef12.md"])
        XCTAssertEqual(rename.first?.removals.map(\.path), ["note-abcdef12.md"])

        let gone = mirror.plan([])
        XCTAssertEqual(gone.count, 1)
        XCTAssertTrue(gone[0].removesDraft)
        XCTAssertEqual(gone[0].removals.map(\.sha), ["old"])
        mirror.finished(gone[0])
        XCTAssertTrue(mirror.drafts.isEmpty)
    }

    func testRepositoryRequiresPushPermission() {
        let writable: JSONValue = .object(["full_name": .string("me/a"), "private": .bool(false), "permissions": .object(["push": .bool(true)])])
        let readOnly: JSONValue = .object(["full_name": .string("me/b"), "private": .bool(true), "permissions": .object(["push": .bool(false)])])
        XCTAssertEqual(GitHubRepository(api: writable), GitHubRepository(fullName: "me/a", isPrivate: false))
        XCTAssertNil(GitHubRepository(api: readOnly))
    }

    // MARK: Two-way sync

    private func pushed(_ start: DraftMirror, _ drafts: [Draft], at now: Date = Date(timeIntervalSince1970: 0)) -> DraftMirror {
        var mirror = start
        for step in mirror.plan(drafts) {
            for write in step.writes { mirror.wrote(write.path, sha: "sha-" + DraftExport.digest(String(decoding: write.data, as: UTF8.self)).prefix(8), for: step.id) }
            mirror.finished(step, at: now)
        }
        return mirror
    }

    private func titled(_ title: String, _ prefix: String) -> Draft {
        var draft = note(title, title: title)
        draft.id = UUID(uuidString: "\(prefix)-0000-0000-0000-000000000000")!
        return draft
    }

    func testParseReadsWhatMarkdownWrites() throws {
        var draft = note("Body with \"quotes\"\n\nand a paragraph", title: "Trip: day 1")
        draft.tags = "one, two"; draft.syndication = ["https://example.com/bsky"]; draft.published = "2026-12-01T10:00:00Z"; draft.remoteDraft = true
        draft.fields = ["p3k-content-type": "text/markdown"]
        draft.editURL = URL(string: "https://example.com/post/1"); draft.accountURL = URL(string: "https://example.com/")
        var leg = Leg(origin: "A", destination: "B"); leg.transitType = "train"; draft.legs = [leg]
        draft.attachments = [Attachment(data: Data([1]), filename: "x.png", mimeType: "image/png", alt: "A \"view\"")]
        let parsed = try XCTUnwrap(DraftExport.parse(DraftExport.markdown(draft), id: draft.id))
        var back = parsed.draft
        back.attachments[0].id = draft.attachments[0].id
        back.legs[0].id = draft.legs[0].id
        XCTAssertEqual(DraftExport.markdown(back), DraftExport.markdown(draft))
        XCTAssertEqual(parsed.files, DraftExport.paths(draft, folder: "").attachments)
        XCTAssertEqual(parsed.draft.content, "Body with \"quotes\"\n\nand a paragraph")
        XCTAssertNil(DraftExport.parse("no front matter"))
    }

    func testParseReadsTheTabletsFiles() throws {
        let file = "---\r\ntype: note\r\ntitle: \"Groceries\"\r\ntags: [\"list\"]\r\n---\r\n\r\n- eggs\r\n- milk\r\n"
        let parsed = try XCTUnwrap(DraftExport.parse(file))
        XCTAssertEqual(parsed.draft.title, "Groceries")
        XCTAssertEqual(parsed.draft.tags, "list")
        XCTAssertEqual(parsed.draft.content, "- eggs\n- milk")
        XCTAssertEqual(DraftExport.parse("---\ntype: checklist\n---\n")?.draft.kind, .note)
    }

    func testSocialTextEditedHereKeepsADraftRemovedElsewhere() {
        var a = titled("Alpha", "AAAAAAAA")
        let mirror = pushed(DraftMirror(repository: "me/drafts", folder: "drafts"), [a])
        var social = SocialCopy(); social.shared = ["Only here"]
        a.socialCopy = social
        XCTAssertFalse(mirror.unchanged(a))
        let pull = mirror.reconcile([:], drafts: [a], now: Date().addingTimeInterval(600))
        XCTAssertEqual(pull.deletions, [])
        XCTAssertEqual(pull.forget, [a.id])
    }

    func testAnIncompleteListingRemovesNothing() {
        let a = titled("Alpha", "AAAAAAAA")
        let mirror = pushed(DraftMirror(repository: "me/drafts", folder: "drafts"), [a])
        let later = Date().addingTimeInterval(600)
        XCTAssertEqual(mirror.reconcile([:], drafts: [a], now: later).deletions, [a.id])
        XCTAssertTrue(mirror.reconcile([:], drafts: [a], complete: false, now: later).deletions.isEmpty)
    }

    func testImportedDraftKeepsTheFilesName() {
        let id = DraftExport.id(importing: "drafts/groceries-1a2b3c4d.md")
        XCTAssertTrue(id.uuidString.hasPrefix("1A2B3C4D-"))
        var draft = Draft(kind: .note); draft.id = id; draft.title = "Groceries"
        XCTAssertEqual(DraftExport.paths(draft, folder: "drafts").markdown, "drafts/groceries-1a2b3c4d.md")
    }

    func testAnEditWithoutABaselineSendsEverything() throws {
        var draft = Draft(kind: .note); draft.content = "Hello"; draft.editURL = URL(string: "https://example.com/1")
        let value = try Payload.update(draft)
        XCTAssertEqual(Set(value.object?["replace"]?.object?.keys.map { $0 } ?? []), ["content"])
        XCTAssertEqual(value.object?["delete"], .array([.string("category"), .string("name"), .string("photo")]))
    }

    func testParseTakesEmptyFrontMatter() {
        XCTAssertEqual(DraftExport.parse("---\n---\nBody")?.draft.content, "Body")
        XCTAssertEqual(DraftExport.parse("---\n---")?.draft.content, "")
    }

    func testReconcileFindsNewChangedConflictingAndDeletedFiles() {
        let a = titled("Alpha", "AAAAAAAA"), b = titled("Beta", "BBBBBBBB"), c = titled("Gamma", "CCCCCCCC"), d = titled("Delta", "DDDDDDDD")
        let mirror = pushed(DraftMirror(repository: "me/drafts", folder: "drafts"), [a, b, c, d])
        func sha(_ x: Draft) -> String { mirror.drafts[x.id.uuidString]!.files[mirror.paths(for: x).markdown]! }
        let remote = [
            mirror.paths(for: a).markdown: sha(a),
            mirror.paths(for: b).markdown: "changed-there",
            mirror.paths(for: c).markdown: "changed-there",
            "drafts/2026-12-06-from-tablet-12345678.md": "new",
        ]
        var edited = c; edited.content = "C edited here"
        let later = Date(timeIntervalSince1970: 600)
        let pull = mirror.reconcile(remote, drafts: [a, b, edited, d], now: later)
        XCTAssertEqual(pull.imports, ["drafts/2026-12-06-from-tablet-12345678.md"])
        XCTAssertEqual(pull.updates, [b.id: mirror.paths(for: b).markdown])
        XCTAssertEqual(pull.conflicts, [mirror.paths(for: c).markdown])
        XCTAssertEqual(pull.deletions, [d.id])
        XCTAssertTrue(pull.forget.isEmpty)
        XCTAssertTrue(mirror.reconcile(remote, drafts: [a, b, edited, d], now: Date(timeIntervalSince1970: 1)).deletions.isEmpty)
        var changedD = d; changedD.content = "D edited"
        XCTAssertEqual(mirror.reconcile(remote, drafts: [a, b, c, changedD], now: later).forget, [d.id])
        var forgot = mirror; forgot.forget([d.id])
        XCTAssertEqual(forgot.plan([a, b, c, changedD]).filter { $0.id == d.id }.count, 1)
    }

    func testDraftReadFromRepositoryKeepsItsFilesAndIsNotSentBack() throws {
        let file = "---\ntype: photo\ntitle: \"From the tablet\"\nattachments:\n  - file: \"media/12345678-abcdabcd.png\"\n    type: \"image/png\"\n---\n\nHello\n"
        let parsed = try XCTUnwrap(DraftExport.parse(file))
        var draft = parsed.draft
        draft.attachments[0].data = Data([9])
        var mirror = DraftMirror(repository: "me/drafts", folder: "drafts")
        let path = "drafts/2026-12-06-from-the-tablet-12345678.md"
        mirror.read(draft, path: path, sha: "sha1", files: parsed.files, media: ["drafts/media/12345678-abcdabcd.png": "msha"])
        XCTAssertTrue(mirror.plan([draft]).isEmpty)
        let pull = mirror.reconcile([path: "sha1"], drafts: [draft])
        XCTAssertTrue(pull.imports.isEmpty && pull.updates.isEmpty && pull.conflicts.isEmpty)
        var edited = draft; edited.content = "Hello again"; edited.title = "Renamed"
        let steps = mirror.plan([edited])
        XCTAssertEqual(steps.count, 1)
        XCTAssertEqual(steps.first?.writes.map(\.path), [path])
        XCTAssertTrue(String(decoding: steps[0].writes[0].data, as: UTF8.self).contains("file: \"media/12345678-abcdabcd.png\""))
        XCTAssertTrue(steps[0].removals.isEmpty)
    }

    func testMirrorSavedBeforeReadingBackStillLoads() throws {
        let old = Data(#"{"repository":"me/drafts","folder":"drafts","drafts":{"X":{"digest":"d","files":{"a.md":"s"}}}}"#.utf8)
        let mirror = try JSONDecoder().decode(DraftMirror.self, from: old)
        XCTAssertEqual(mirror.drafts["X"]?.files, ["a.md": "s"])
        XCTAssertNil(mirror.drafts["X"]?.markdown)
    }

    func testDraftsAlreadyThereAfterSigningInAgainAreMatchedNotImported() {
        let draft = note("Kept", title: "Kept")
        let path = DraftExport.paths(draft, folder: "drafts").markdown
        let pull = DraftMirror(repository: "me/drafts", folder: "drafts").reconcile([path: "sha", "drafts/other-11111111.md": "x"], drafts: [draft])
        XCTAssertEqual(pull.matches, [draft.id: path])
        XCTAssertEqual(pull.imports, ["drafts/other-11111111.md"])
        var matched = DraftMirror(repository: "me/drafts", folder: "drafts")
        matched.wrote(path, sha: "sha", for: draft.id)
        XCTAssertEqual(matched.plan([draft]).first?.writes.map(\.path), [path])
        XCTAssertTrue(matched.reconcile([path: "sha"], drafts: [draft]).matches.isEmpty)
    }
}
