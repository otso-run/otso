import XCTest
import Automerge
import OtsoKit
@testable import OtsoDrafts

final class PresenceTests: XCTestCase {
    private func note(_ text: String) -> Draft {
        var draft = Draft(kind: .note)
        draft.id = UUID(uuidString: "6F1C2D3E-0000-4000-8000-000000000001")!
        draft.content = text
        return draft
    }

    func testCursorsAreWrittenAsTheOtherAppsWriteThem() throws {
        XCTAssertEqual(CursorText.encode("s"), [1, 1])
        XCTAssertEqual(CursorText.encode("e"), [1, 2])
        // Rust automerge's to_bytes for counter 300, actor ab cd, moving after its character.
        XCTAssertEqual(CursorText.encode("300@abcd"), [1, 3, 2, 0xab, 0xcd, 0xac, 0x02, 2])
        XCTAssertEqual(CursorText.encode("-3@ABCD"), [1, 3, 2, 0xab, 0xcd, 3, 1])
        XCTAssertEqual(CursorText.decode([1, 3, 2, 0xab, 0xcd, 0xac, 0x02, 2]), "300@abcd")
        XCTAssertEqual(CursorText.decode([1, 3, 2, 0xab, 0xcd, 3, 1]), "-3@abcd")
        XCTAssertEqual(CursorText.decode([1, 1]), "s")
        for bad in ["", "@ab", "3@", "3@abc", "3@zz", "x3@ab", "-", "3"] { XCTAssertNil(CursorText.encode(bad), bad) }
        XCTAssertNil(CursorText.decode([0, 1]))
        XCTAssertNil(CursorText.decode([1, 3, 2, 0xab]))
    }

    func testACursorMadeHereIsFoundAgainAfterTheTextChanges() throws {
        let doc = Document()
        try DraftDocs.write(doc, note("Hello 👋 there"))
        // The caret before "there": 9 UTF-16 units in, 8 code points.
        let at = DraftDocs.cursor(doc, offset: 9)
        XCTAssertEqual(at.index, 8)
        let text = try XCTUnwrap(at.cursor)
        XCTAssertNotNil(text.range(of: #"^[0-9]+@[0-9a-f]+$"#, options: .regularExpression), text)
        XCTAssertEqual(CursorText.cursor(text)?.description, try doc.cursor(obj: bodyId(doc), position: 8).description)

        try DraftDocs.write(doc, note("Oh! Hello 👋 there"))
        XCTAssertEqual(DraftDocs.offset(doc, cursor: text, index: 8), 13)
        // At the very end there is no character to point at.
        XCTAssertNil(DraftDocs.cursor(doc, offset: 100).cursor)
        XCTAssertEqual(DraftDocs.cursor(doc, offset: 100).index, 17)
    }

    func testACursorThisDocumentDoesntHaveFallsBackToItsIndex() throws {
        let doc = Document()
        try DraftDocs.write(doc, note("Hello 👋 there"))
        XCTAssertEqual(DraftDocs.offset(doc, cursor: "5@0123456789abcdef0123456789abcdef", index: 7), 8)
        XCTAssertEqual(DraftDocs.offset(doc, cursor: "nonsense", index: 99), 14)
        XCTAssertNil(DraftDocs.offset(doc, cursor: nil, index: nil))
    }

    func testPresenceFrames() throws {
        let sent = Presence.message(name: "iPhone", cursor: "4@ab", index: 4)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent.utf8)) as? [String: Any])
        XCTAssertEqual(object["type"] as? String, "presence")
        XCTAssertEqual(object["name"] as? String, "iPhone")
        XCTAssertEqual(object["cursor"] as? String, "4@ab")
        XCTAssertEqual(object["index"] as? Int, 4)
        XCTAssertNil((try JSONSerialization.jsonObject(with: Data(Presence.message(name: "Mac", cursor: nil, index: 0).utf8)) as? [String: Any])?["cursor"])

        XCTAssertEqual(Presence.parse(#"{"type":"presence","peer":"p1","name":"Light Phone","cursor":"4@ab","index":4}"#),
                       Presence(peer: "p1", name: "Light Phone", cursor: "4@ab", index: 4))
        XCTAssertEqual(Presence.parse(#"{"type":"presence","peer":"p1","gone":true}"#)?.gone, true)
        XCTAssertEqual(Presence.parse(#"{"type":"presence","peer":"p1","index":true}"#)?.index, nil)
        XCTAssertEqual(Presence.parse(#"{"type":"presence","peer":"p1","index":2.5}"#)?.index, nil)
        XCTAssertEqual(Presence.parse(#"{"type":"presence","peer":"p1"}"#)?.name, "Another device")
        XCTAssertNil(Presence.parse(#"{"type":"changed","peer":"p1"}"#))
        XCTAssertNil(Presence.parse(#"{"type":"presence"}"#))
        XCTAssertNil(Presence.parse("not json"))
    }

    @MainActor
    func testOneDevicesCaretStaysOnItsCharacterOnAnother() throws {
        // Two devices with the same draft, as after a live session's first exchange.
        let phoneDoc = Document()
        try DraftDocs.write(phoneDoc, note("Dictated words"))
        let tabletDoc = phoneDoc.fork()
        let phone = LiveDraft(id: note("").id, doc: phoneDoc) { _ in }
        let tablet = LiveDraft(id: note("").id, doc: tabletDoc) { _ in }

        // The phone's caret is before "words".
        let frame = phone.presence(caret: 9, in: "Dictated words", name: "iPhone")
        var heard = try XCTUnwrap(Presence.parse(frame.replacingOccurrences(of: "{", with: #"{"peer":"phone","#, options: .anchored)))
        XCTAssertEqual(tablet.place(heard, in: "Dictated words"), 9)

        // The tablet types at the start; the phone's caret moves with "words".
        _ = try tablet.edit(note("New. Dictated words"))
        XCTAssertEqual(tablet.place(heard, in: "New. Dictated words"), 14)
        // Typing the tablet shows but hasn't written yet is allowed for too.
        XCTAssertEqual(tablet.place(heard, in: "Yes. New. Dictated words"), 19)

        // Without a usable cursor the index is used.
        heard.cursor = nil
        XCTAssertEqual(tablet.place(heard, in: "New. Dictated words"), 9)
    }

    private func bodyId(_ doc: Document) throws -> ObjId {
        guard case .Object(let id, .Text)? = try doc.get(obj: .ROOT, key: "body") else { throw XCTSkip("no body text") }
        return id
    }
}
