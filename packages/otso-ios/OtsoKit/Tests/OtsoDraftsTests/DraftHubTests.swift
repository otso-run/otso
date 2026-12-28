import XCTest
import Automerge
import OtsoKit
@testable import OtsoDrafts

/// The hub's HTTP API, in memory, with Automerge doing the merging as the Durable Object does.
final class FakeHub: @unchecked Sendable {
    private let lock = NSLock()
    private var _docs: [UUID: Document] = [:]
    var token = "t"
    var requests: [String] = []
    /// Merges of this draft fail, as when the connection drops mid-round.
    var failing: UUID?

    var docs: [UUID: Document] { lock.lock(); defer { lock.unlock() }; return _docs }
    /// A draft that another device sent earlier.
    func seed(_ id: UUID, _ doc: Document) { lock.lock(); defer { lock.unlock() }; _docs[id] = doc }

    func handle(_ request: URLRequest) throws -> (Data, HTTPURLResponse) {
        lock.lock(); defer { lock.unlock() }
        let url = request.url!
        let method = request.httpMethod ?? "GET"
        requests.append("\(method) \(url.path)")
        func respond(_ status: Int, _ body: Data = Data()) -> (Data, HTTPURLResponse) {
            (body, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        guard request.value(forHTTPHeaderField: "Authorization") == "Bearer \(token)" else { return respond(401) }
        let parts = url.path.replacingOccurrences(of: "/v1/drafts", with: "").split(separator: "/")
        guard let first = parts.first else {
            let list: [JSONValue] = _docs.map { id, doc in
                .object(["id": .string(id.uuidString), "title": .string(DraftDocs.read(doc, id: id)?.title ?? ""),
                         "modified": .number(Double(DraftDocs.modified(doc))), "deleted": .bool(DraftDocs.isDeleted(doc)),
                         "posted": .number(DraftDocs.isPosted(doc) ? 1 : 0),
                         "heads": .array(DraftDocs.heads(doc).map(JSONValue.string))])
            }
            return respond(200, try JSONValue.object(["drafts": .array(list)]).encoded())
        }
        let id = UUID(uuidString: String(first))!
        let doc = _docs[id]
        switch method {
        case "GET": return doc.map { respond(200, $0.save()) } ?? respond(404)
        case "POST":
            if id == failing { return respond(503) }
            let incoming = try Document(request.httpBody!)
            let target = doc ?? Document()
            try target.merge(other: incoming)
            // As the hub does: a posted draft stays deleted, whatever a device sends.
            if DraftDocs.isPosted(target), !DraftDocs.isDeleted(target) { try DraftDocs.delete(target) }
            _docs[id] = target
            return respond(200, target.save())
        case "DELETE":
            guard let doc else { return respond(404) }
            if url.query?.contains("posted") == true { try DraftDocs.post(doc) } else { try DraftDocs.delete(doc) }
            return respond(204)
        default: return respond(405)
        }
    }
}

@MainActor
final class DraftHubTests: XCTestCase {
    private func folder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("docs-" + UUID().uuidString)
    }

    private func device(_ hub: FakeHub, token: String = "t", folder: URL? = nil) -> DraftHubSync {
        let client = DraftHub(url: "https://hub.example/v1/drafts/", token: { token }, transport: { try hub.handle($0) })
        return DraftHubSync(hub: client, store: FileDraftDocStore(folder: folder ?? self.folder()))
    }

    private let full: Draft = {
        var d = Draft(kind: .article)
        d.id = UUID(uuidString: "0A1B2C3D-0000-4000-8000-000000000001")!
        d.title = "Trip notes"; d.content = "Day one 😀\n\nDay two"
        d.target = "https://example.com/a"; d.tags = "travel, notes"; d.slug = "trip"; d.visibility = "unlisted"; d.channel = "blog"
        d.syndication = ["https://bsky.app", "https://mastodon.example"]; d.location = "geo:1,2"; d.published = "2026-12-15T10:00:00-05:00"
        d.remoteDraft = true; d.fields = ["rating": "5", "summary": "Short"]
        var leg = Leg(origin: "NYP", destination: "BOS"); leg.transitType = "train"; leg.operatorName = "Amtrak"; leg.number = "171"
        d.legs = [leg]
        var photo = Attachment(data: Data([1, 2, 3]), filename: "a.jpg", mimeType: "image/jpeg", alt: "A view")
        photo.id = UUID(uuidString: "ABCDEF12-0000-4000-8000-000000000000")!
        photo.remoteURL = URL(string: "https://example.com/media/a.jpg")
        d.attachments = [photo]
        var social = SocialCopy(); social.shared = ["First post", "Second"]; social.linkBack = false
        d.socialCopy = social
        d.editURL = URL(string: "https://example.com/posts/1"); d.accountURL = URL(string: "https://example.com/")
        d.modified = Date(timeIntervalSince1970: 1); d.position = 1000
        return d
    }()

    private func copy(_ draft: Draft, _ change: (inout Draft) -> Void) -> Draft { var d = draft; change(&d); return d }

    func testDraftRoundTripsThroughItsDocument() throws {
        let doc = Document()
        XCTAssertTrue(try DraftDocs.write(doc, full, now: Date(timeIntervalSince1970: 1)))
        XCTAssertEqual(DraftDocs.read(doc, id: full.id, local: full), full)
        XCTAssertFalse(try DraftDocs.write(doc, full, now: Date(timeIntervalSince1970: 2)), "writing the same draft again changes nothing")
    }

    func testMovingADraftIsNotAnEditAndMergesWithTyping() throws {
        let a = Document()
        var draft = Draft(kind: .note); draft.content = "One"
        try DraftDocs.write(a, draft, now: Date(timeIntervalSince1970: 1))
        XCTAssertEqual(DraftDocs.read(a, id: draft.id)?.position, 1000, "a draft that was never moved goes where it was made")
        let b = a.fork()
        let moved = copy(try XCTUnwrap(DraftDocs.read(b, id: draft.id))) { $0.position = 9000.5 }
        XCTAssertTrue(try DraftDocs.write(b, moved, now: Date(timeIntervalSince1970: 3)))
        XCTAssertEqual(DraftDocs.modified(b), 1000)
        // Another device types meanwhile.
        try DraftDocs.write(a, copy(draft) { $0.content = "One two" }, now: Date(timeIntervalSince1970: 2))
        try a.merge(other: b)
        let read = try XCTUnwrap(DraftDocs.read(a, id: draft.id))
        XCTAssertEqual(read.content, "One two")
        XCTAssertEqual(read.position, 9000.5)
        // A copy from before positions were kept doesn't clear it.
        XCTAssertFalse(try DraftDocs.write(a, copy(draft) { $0.content = "One two" }))
    }

    func testMetaUsesTheMarkdownFileKeys() {
        let meta = DraftDocs.meta(full)
        XCTAssertEqual(Set(meta.keys), ["target", "tags", "slug", "published", "visibility", "channel", "location", "syndicate-to", "post-status",
                                        "fields", "legs", "attachments", "social-copy", "edits", "site"])
        XCTAssertEqual(meta["attachments"]?.array?.first?.object?["file"], .string("media/0a1b2c3d-abcdef12.jpg"))
        XCTAssertEqual(meta["social-copy"]?.object?["shared"], .array([.string("First post"), .string("Second")]))
    }

    func testSocialTextIsAlwaysWrittenSoClearingItReachesOtherDevices() throws {
        let doc = Document()
        try DraftDocs.write(doc, full)
        XCTAssertEqual(DraftDocs.read(doc, id: full.id)?.socialCopy?.shared, ["First post", "Second"])
        let cleared = copy(full) { $0.socialCopy = nil }
        XCTAssertEqual(DraftDocs.meta(cleared)["social-copy"], .object([:]))
        try DraftDocs.write(doc, cleared)
        XCTAssertNil(DraftDocs.read(doc, id: full.id, local: full)?.socialCopy)
        // A device that doesn't know social text leaves the key out, and this device keeps its own.
        let meta = try XCTUnwrap(try doc.get(obj: .ROOT, key: "meta"))
        guard case .Object(let id, _) = meta else { return XCTFail() }
        try doc.delete(obj: id, key: "social-copy")
        XCTAssertEqual(DraftDocs.read(doc, id: full.id, local: full)?.socialCopy, full.socialCopy)
    }

    func testAnotherDevicesAttachmentKeepsItsAddressAndFileName() throws {
        let doc = Document()
        try DraftDocs.write(doc, full)
        let elsewhere = try XCTUnwrap(DraftDocs.read(doc, id: full.id))
        XCTAssertEqual(elsewhere.attachments[0].data.count, 0)
        XCTAssertEqual(elsewhere.attachments[0].remoteURL?.absoluteString, "https://example.com/media/a.jpg")
        XCTAssertTrue(elsewhere.attachments[0].id.uuidString.hasPrefix("ABCDEF12"))
        // Writing it back from that device leaves the attachment as it was.
        XCTAssertFalse(try DraftDocs.write(doc, elsewhere))
    }

    func testAnAttachmentStillOnAnotherDeviceCantBePublished() throws {
        let doc = Document()
        try DraftDocs.write(doc, copy(full) { $0.attachments[0].remoteURL = nil })
        let elsewhere = try XCTUnwrap(DraftDocs.read(doc, id: full.id))
        XCTAssertThrowsError(try Payload.validate(elsewhere)) { XCTAssertTrue($0.localizedDescription.contains("another device")) }
    }

    func testSimultaneousTypingMerges() throws {
        let a = Document()
        try DraftDocs.write(a, copy(full) { $0.content = "Hello world" })
        let b = a.fork()
        try DraftDocs.write(a, copy(full) { $0.content = "Hello brave world" })
        try DraftDocs.write(b, copy(full) { $0.content = "Hello world, again 😀" })
        try a.merge(other: b)
        XCTAssertEqual(DraftDocs.read(a, id: full.id)?.content, "Hello brave world, again 😀")
    }

    func testFieldsAndPicturesChangedOnTwoDevicesBothKeepTheirChange() throws {
        let a = Document()
        try DraftDocs.write(a, full)
        let b = a.fork()
        try DraftDocs.write(a, copy(full) { $0.fields["summary"] = "Longer"; $0.attachments[0].alt = "A wide view" })
        var second = Attachment(data: Data([4]), filename: "b.png", mimeType: "image/png")
        second.id = UUID(uuidString: "12345678-0000-4000-8000-000000000000")!
        try DraftDocs.write(b, copy(full) { $0.fields["rating"] = "4"; $0.attachments.append(second) })
        try a.merge(other: b)
        let merged = try XCTUnwrap(DraftDocs.read(a, id: full.id))
        XCTAssertEqual(merged.fields, ["rating": "4", "summary": "Longer"])
        XCTAssertEqual(merged.attachments.map(\.alt), ["A wide view", ""])
        XCTAssertEqual(merged.attachments.count, 2)
    }

    func testEmojiSurviveEdits() throws {
        let doc = Document()
        try DraftDocs.write(doc, copy(full) { $0.content = "a😀b" })
        try DraftDocs.write(doc, copy(full) { $0.content = "a😃b" })
        XCTAssertEqual(DraftDocs.read(doc, id: full.id)?.content, "a😃b")
        try DraftDocs.write(doc, copy(full) { $0.content = "😃b!" })
        XCTAssertEqual(DraftDocs.read(doc, id: full.id)?.content, "😃b!")
    }

    func testCaretMovesWithTextInsertedBeforeIt() {
        XCTAssertEqual(TextDiff.moveCaret("abc def", "abc XXdef", 7), 9)
        XCTAssertEqual(TextDiff.moveCaret("abc def", "abc defXX", 2), 2)
        XCTAssertEqual(TextDiff.moveCaret("abc def", "abc", 5), 3)
    }

    func testHubAddressIsNormalizedAndSocketsSignInWithASubprotocol() {
        XCTAssertEqual(DraftHub.normalize("hub.example/v1/drafts/"), "https://hub.example")
        let hub = DraftHub(url: "https://hub.example", token: { "t?k/e+n" })
        XCTAssertEqual(hub.socketURL(full.id)?.absoluteString, "wss://hub.example/v1/drafts/\(full.id.uuidString)/sync")
        XCTAssertEqual(hub.eventsURL()?.absoluteString, "wss://hub.example/v1/drafts/events")
        // base64url of "t?k/e+n", as bearerProtocol in @otso/drafts-hub/protocol writes it.
        XCTAssertEqual(hub.socketProtocols, ["otso-drafts", "otso.bearer.dD9rL2Urbg"])
    }

    func testDraftsReachEveryDeviceAndEditsMerge() async throws {
        let hub = FakeHub()
        let phone = device(hub), tablet = device(hub)
        let draft = copy(full) { $0.content = "First line" }
        let none = try await phone.sync([draft])
        XCTAssertEqual(none, DraftHubSync.Changes())

        let arrived = try await tablet.sync([]).saved
        XCTAssertEqual(arrived.map(\.content), ["First line"])

        // Both change it before syncing again.
        let phoneDraft = copy(draft) { $0.content = "First line\nfrom the phone" }
        let tabletDraft = copy(arrived[0]) { $0.content = "Typed on the tablet: First line"; $0.title = "Trip" }
        _ = try await tablet.sync([tabletDraft])
        let onPhone = try await phone.sync([phoneDraft]).saved
        XCTAssertEqual(onPhone.first?.content, "Typed on the tablet: First line\nfrom the phone")
        XCTAssertEqual(onPhone.first?.title, "Trip")
        let onTablet = try await tablet.sync([tabletDraft]).saved
        XCTAssertEqual(onTablet.first?.content, onPhone.first?.content)

        // Nothing changed: no merge request at all.
        hub.requests.removeAll()
        let again = try await phone.sync(onPhone)
        XCTAssertEqual(again, DraftHubSync.Changes())
        XCTAssertEqual(hub.requests, ["GET /v1/drafts"])
    }

    func testDraftsNewToTheHubKeepWhenTheyLastChanged() async throws {
        let hub = FakeHub()
        let phone = device(hub), tablet = device(hub)
        let older = copy(full) { $0.modified = Date(timeIntervalSince1970: 1000); $0.position = nil }
        let newer = copy(older) {
            $0.id = UUID(uuidString: "0B1B2C3D-0000-4000-8000-000000000002")!
            $0.modified = Date(timeIntervalSince1970: 2000)
        }
        let now = Date(timeIntervalSince1970: 9000)
        _ = try await phone.sync([newer, older], now: now)
        let arrived = try await tablet.sync([], now: now).saved
        XCTAssertEqual(arrived.first { $0.id == older.id }?.modified, older.modified)
        XCTAssertEqual(arrived.first { $0.id == newer.id }?.modified, newer.modified)
        // In the person's own order, drafts never moved stay newest first.
        XCTAssertEqual(DraftDocs.position(hub.docs[older.id]!), 1_000_000)
        XCTAssertEqual(DraftDocs.position(hub.docs[newer.id]!), 2_000_000)

        // An edit made afterwards counts from when it is made, and a time ahead of the clock doesn't.
        _ = try await phone.sync([copy(older) { $0.content = "More" }, newer], now: now)
        XCTAssertEqual(DraftDocs.modified(hub.docs[older.id]!), 9_000_000)
        let ahead = copy(older) { $0.id = UUID(uuidString: "0C1B2C3D-0000-4000-8000-000000000003")!; $0.modified = Date(timeIntervalSince1970: 99_000) }
        _ = try await phone.sync([ahead], now: now)
        XCTAssertEqual(DraftDocs.modified(hub.docs[ahead.id]!), 9_000_000)
    }

    /// A draft as another app may write it: no title, no created time, an empty `fields`.
    private func foreign(_ now: Int64) throws -> Document {
        let doc = Document()
        try doc.put(obj: .ROOT, key: "id", value: .String(full.id.uuidString))
        try doc.put(obj: .ROOT, key: "type", value: .String("note"))
        try doc.updateText(obj: try doc.putObject(obj: .ROOT, key: "body", ty: .Text), value: "Written on the tablet")
        let meta = try doc.putObject(obj: .ROOT, key: "meta", ty: .Map)
        _ = try doc.putObject(obj: meta, key: "fields", ty: .Map)
        try doc.put(obj: .ROOT, key: "modified", value: .Int(now))
        return doc
    }

    private func seconds(_ time: Double) -> Date { Date(timeIntervalSince1970: time) }

    func testSyncingADraftFromAnotherAppIsNotAnEdit() async throws {
        let hub = FakeHub()
        hub.seed(full.id, try foreign(5_000))
        let phone = device(hub)
        let first = try await phone.sync([]).saved
        let arrived = try XCTUnwrap(first.first)
        XCTAssertEqual(arrived.modified, seconds(5))
        _ = try await phone.sync([arrived])
        _ = try await phone.sync([arrived])
        XCTAssertEqual(DraftDocs.modified(hub.docs[full.id]!), 5_000)
        // Opening it in the composer isn't one either.
        _ = try phone.open(arrived)
        XCTAssertEqual(DraftDocs.modified(phone.document(full.id)), 5_000)
        // An empty title the other app left out isn't added, where it could replace one being typed there.
        XCTAssertNil(try hub.docs[full.id]!.get(obj: .ROOT, key: "title"))
    }

    func testRewritingADeletedDraftInThisAppsFormDoesNotBringItBack() throws {
        let doc = try foreign(5_000)
        let read = try XCTUnwrap(DraftDocs.read(doc, id: full.id))
        try DraftDocs.delete(doc, now: seconds(6))
        try DraftDocs.write(doc, read, now: seconds(7))
        XCTAssertTrue(DraftDocs.isDeleted(doc))
        XCTAssertEqual(DraftDocs.modified(doc), 6_000)
    }

    func testASyncDateLeftByAnotherAppIsPassedOver() async throws {
        let hub = FakeHub()
        let doc = Document()
        try DraftDocs.write(doc, copy(full) { $0.content = "One" }, now: seconds(1))
        try DraftDocs.write(doc, copy(full) { $0.content = "One two" }, now: seconds(2))
        XCTAssertEqual(DraftDocs.edited(doc), 2_000)
        func stamp(_ doc: Document, _ at: Int64) throws {
            try doc.put(obj: .ROOT, key: "modified", value: .Int(at))
            doc.commitWith(timestamp: seconds(Double(at) / 1000))
        }
        // Two devices each put the time they synced on it, at once, and one of them again later.
        let other = doc.fork()
        try stamp(doc, 7_000)
        try stamp(other, 8_000)
        try doc.merge(other: other)
        XCTAssertEqual(DraftDocs.modified(doc), 8_000)
        XCTAssertEqual(DraftDocs.edited(doc), 2_000)
        try stamp(doc, 9_000)
        XCTAssertEqual(DraftDocs.edited(doc), 2_000)
        hub.seed(full.id, doc)
        let phone = device(hub)
        let first = try await phone.sync([]).saved
        let arrived = try XCTUnwrap(first.first)
        XCTAssertEqual(arrived.modified, seconds(2))
        // A device that already shows the sync date is put right, once.
        var applied: [Draft] = []
        for held in [copy(arrived) { $0.modified = seconds(9) }, arrived] {
            _ = try await phone.sync([held]) { change in
                if case .save(let draft, _) = change { applied.append(draft) }
                return true
            }
        }
        XCTAssertEqual(applied, [arrived])
    }

    func testHistoryIsReadFromTheEncodedChanges() throws {
        let doc = Document()
        try DraftDocs.write(doc, copy(full) { $0.content = "One" }, now: seconds(1))
        let other = doc.fork()
        // Long enough that Automerge compresses the change.
        let long = (0..<400).map { "Line \($0) of a long draft 👋🏽" }.joined(separator: "\n")
        try DraftDocs.write(doc, copy(full) { $0.content = long }, now: seconds(2))
        try DraftDocs.write(other, copy(full) { $0.title = "Elsewhere" }, now: seconds(3))
        try doc.merge(other: other)
        try DraftDocs.write(doc, copy(full) { $0.content = "Short again" }, now: seconds(4))
        let history = try DraftHistory.parents(doc.encodeChangesSince(heads: []))
        XCTAssertEqual(Set(history.keys), Set(doc.getHistory()))
        for (hash, parents) in history { XCTAssertEqual(parents, Set(doc.change(hash: hash)!.deps)) }
        XCTAssertTrue(history.values.contains { $0.count == 2 })
    }

    func testHistoryThatCannotBeReadThrows() throws {
        let doc = Document()
        try DraftDocs.write(doc, full, now: seconds(1))
        let changes = try doc.encodeChangesSince(heads: [])
        XCTAssertThrowsError(try DraftHistory.parents(changes.dropLast(5)))
        XCTAssertThrowsError(try DraftHistory.parents(changes.prefix(6)))
        XCTAssertThrowsError(try DraftHistory.parents(Data(repeating: 0xff, count: 40)))
        XCTAssertEqual(try DraftHistory.parents(Data()), [:])
    }

    func testDatingADraftLeavesItsDocumentAlone() throws {
        let doc = Document()
        try DraftDocs.write(doc, full, now: seconds(1))
        for i in 2..<60 { try DraftDocs.write(doc, copy(full) { $0.content = String(repeating: "word ", count: i) }, now: seconds(Double(i))) }
        // A sync date on top, to be passed over.
        try doc.put(obj: .ROOT, key: "modified", value: .Int(90_000))
        doc.commitWith(timestamp: seconds(90))
        let before = doc.save()
        XCTAssertEqual(DraftDocs.edited(doc), 59_000)
        XCTAssertEqual(doc.save(), before)
    }

    /// A made-up draft edited apart on two devices, whose history makes Automerge 0.7.2 fail inside `forkAt(heads:)`
    /// ("MissingOps"). Saving the document after that stopped the app.
    func testDatingADraftWhoseHistoryAutomergeCannotForkLeavesItUsable() throws {
        let saved = try XCTUnwrap(Data(base64Encoded: """
            hW9KgzwH+b0A2gcCEFRR9jNATvWhj9Ge8ganHhsQhlTpO29B//QFkaJOed0oqAEZx1RMfM/Y+IkQk3x6+7cfWiwpc1krt5IWxsVSkBTGdgcBBQMFEwcjBkAG
            QwRWAg4BBQIOETYTbRVMITYjdjQEQhNWP1fUAYABNYEBC4MBKn4BAAQBfgEABAF8DSo2OwIDfwECAgMBfQABAgMBAgAEAQYHAA3vAAEADQQD5gAEAwp+qgGt
            AQAPAgAAAQIAAAF/AQMAAwF/AAcBfwADAQ8ACAEHAH8BAwALAX8ACgEEAAYBAgAIAQIAfwEABQANAgB4DgFxEQFuBQ8CAX/cAAIBfKJ/IwE8AgF8QgFbbwIB
            fxIJAX8ABAF/HwcBf1oCAX8AAwF+1ACsfwIBc1oBxwA0TAE1AUoBt38oIwUBfgM2AgF/nX8DAX8pBQF9UgEvBwF9SgFTAAN+eAB8BGJvZHkHY3JlYXRlZAJp
            ZARtZXRhBghtb2RpZmllZH0IcG9zaXRpb24FdGl0bGUEdHlwZQBqfwtzb2NpYWwtY29weQIEdGFncwACBQF/AAgBBgB/AQMADAF/AAIBCgB/AQQACQECAH8B
            AwACAQMACgF/AAsBAwAHAX8ACQECAAYBcQQIdQkDKjY6AgN8235/7ACgfwUBfnIPAgF/3AADAX1EATwDAXpCP51/bwESCQF+IGEDAX8fCAF8WgEmWwIBfdQA
            Aax/AgF0WscANAFMNQECSQFeIwUBfgM2AgF+Apx/AgF/KQYBflIvBwF3AkkBUwKfAQN+Aw1qAwJ/BAIBfwAHAX8E6wABfwACAgIBfAAkxgQABiR9hQEARgUW
            AkYDFnsmFkY2Rg8WfyYEFn0mFiYGFn1GNkYgFgJGBBZ/JgQWe0Y2RhYmCxYDAAIW6AdERTQ4NkZGOS05MkRGLTQ5RDYtQjg1OS1GMzFBM0UzNzQ4RTHoB7gX
            iCfwLtg2wD7m69pUCSkQQG5vdGV4dHdvePCfkYvwn4+9c29uw6kg8J+nkeKAjfCfmoB0d29veGVvbmV0YS0gCnjDqWZjYWbDqSDDqWxvbmVvbvCfp5HigI3w
            n5qAZW5jZyAKc2VldHcgaGVydHdvZW9vbm0KYy0gLSBpdGXwn5GL8J+PvWFmYWbDqW0KaXTwn6eR4oCN8J+agGXDqW0Kb24gaXQteCB0enoEAAUBBQADAQUA
            fwEOAAIBfwAFAQUABQEIAH8BBwB/AQIAfwEHAAkBBQALAX8ACwF+AAEDAH8ACAF/ACwBfgABejc2OgIDQwIBfUdgJAUBfgI4AwF7Rj0BBQIHAXxJAToCDwF8
            RjuJf/4ABQ==
            """, options: .ignoreUnknownCharacters))
        let doc = try Document(saved)
        let before = doc.save()
        XCTAssertGreaterThan(DraftDocs.edited(doc), 0)
        XCTAssertEqual(doc.save(), before)
        XCTAssertNotNil(DraftDocs.read(doc, id: UUID()))
    }

    func testOfEditsMadeApartTheLaterOneCounts() throws {
        for late in [true, false] {
            let a = Document()
            try DraftDocs.write(a, copy(full) { $0.content = "One" }, now: seconds(1))
            let b = a.fork()
            try DraftDocs.write(a, copy(full) { $0.content = "One two" }, now: seconds(late ? 5 : 3))
            try DraftDocs.write(b, copy(full) { $0.content = "Zero One" }, now: seconds(late ? 3 : 5))
            try a.merge(other: b)
            XCTAssertEqual(DraftDocs.modified(a), 5_000)
            XCTAssertEqual(DraftDocs.edited(a), 5_000)
        }
    }

    func testAnEditThatLostToAnotherStillCounts() throws {
        // Both set the same property; whichever Automerge keeps, the later edit gives the date.
        for late in [true, false] {
            let a = Document()
            try DraftDocs.write(a, copy(full) { $0.visibility = "public" }, now: seconds(1))
            let b = a.fork()
            try DraftDocs.write(a, copy(full) { $0.visibility = "unlisted" }, now: seconds(late ? 5 : 3))
            try DraftDocs.write(b, copy(full) { $0.visibility = "private" }, now: seconds(late ? 3 : 5))
            try a.merge(other: b)
            XCTAssertEqual(DraftDocs.edited(a), 5_000)
        }
    }

    func testAnEditSentLaterKeepsWhenItWasMade() async throws {
        let hub = FakeHub()
        let phone = device(hub), tablet = device(hub)
        _ = try await phone.sync([full])
        // Written on the train, sent at home.
        _ = try await phone.sync([copy(full) { $0.content = "Day three"; $0.modified = seconds(50) }], now: seconds(90))
        XCTAssertEqual(DraftDocs.modified(hub.docs[full.id]!), 50_000)
        let arrived = try await tablet.sync([]).saved
        XCTAssertEqual(arrived.first?.modified, seconds(50))
    }

    func testDeletionsReachEveryDeviceUnlessChangedSince() async throws {
        let hub = FakeHub()
        let phone = device(hub), tablet = device(hub)
        _ = try await phone.sync([full])
        let copied = try await tablet.sync([]).saved[0]

        phone.deleted(full.id)
        _ = try await phone.sync([])
        XCTAssertTrue(DraftDocs.isDeleted(hub.docs[full.id]!))
        let removed = try await tablet.sync([copied]).removed
        XCTAssertEqual(removed, [full.id])

        // A deleted draft that was changed on another device in the meantime comes back everywhere.
        let other = copy(full) { $0.id = UUID(uuidString: "0A1B2C3D-0000-4000-8000-000000000002")! }
        _ = try await phone.sync([other])
        let otherOnTablet = try await tablet.sync([]).saved[0]
        phone.deleted(other.id)
        _ = try await phone.sync([])
        _ = try await tablet.sync([copy(otherOnTablet) { $0.content = "Still writing" }])
        XCTAssertFalse(DraftDocs.isDeleted(hub.docs[other.id]!))
        let back = try await phone.sync([]).saved
        XCTAssertEqual(back.map(\.content), ["Still writing"])
    }

    func testAPostedDraftStaysGoneWhenADeviceThatHadntHeardChangedIt() async throws {
        let hub = FakeHub()
        let phone = device(hub), tablet = device(hub)
        _ = try await phone.sync([full])
        let copied = try await tablet.sync([]).saved[0]

        // Posted on the phone; the tablet types into the draft before it hears.
        phone.deleted(full.id, posted: true)
        _ = try await phone.sync([])
        XCTAssertTrue(DraftDocs.isPosted(hub.docs[full.id]!))
        let round = try await tablet.sync([copy(copied) { $0.content = "Still writing" }])
        XCTAssertEqual(round.removed, [full.id])
        XCTAssertTrue(round.saved.isEmpty)
        // The hub keeps what the tablet typed in its history, and the draft deleted.
        XCTAssertTrue(DraftDocs.isDeleted(hub.docs[full.id]!))
        XCTAssertEqual(DraftDocs.read(hub.docs[full.id]!, id: full.id)?.content, "Still writing")
        // The phone doesn't get it back.
        let back = try await phone.sync([])
        XCTAssertEqual(back, DraftHubSync.Changes())
    }

    func testWritingIntoAPostedDraftDoesntBringItBack() throws {
        let doc = Document()
        try DraftDocs.write(doc, full)
        try DraftDocs.post(doc)
        XCTAssertTrue(try DraftDocs.write(doc, copy(full) { $0.content = "More" }))
        XCTAssertTrue(DraftDocs.isDeleted(doc))
        try DraftDocs.revive(doc)
        XCTAssertTrue(DraftDocs.isDeleted(doc))
        // A plain delete still comes back when the draft changes.
        let other = Document()
        try DraftDocs.write(other, full)
        try DraftDocs.delete(other)
        try DraftDocs.write(other, copy(full) { $0.content = "More" })
        XCTAssertFalse(DraftDocs.isDeleted(other))
    }

    func testACopyThatIsBehindNeverUndoesOtherDevicesEdits() async throws {
        let hub = FakeHub()
        let phone = device(hub), tablet = device(hub)
        let draft = copy(full) { $0.content = "One" }
        _ = try await phone.sync([draft])
        let onTablet = try await tablet.sync([]).saved[0]
        _ = try await tablet.sync([copy(onTablet) { $0.content = "One two" }])

        // The phone's copy changed while the round ran, so the app turns the merged draft away...
        let refused = try await phone.sync([draft]) { _ in false }
        XCTAssertTrue(refused.saved.isEmpty)
        // ...and the next round, still with the old copy, merges again instead of undoing "two".
        let merged = try await phone.sync([copy(draft) { $0.content = "Zero. One" }]).saved
        XCTAssertEqual(merged.first?.content, "Zero. One two")
        XCTAssertEqual(DraftDocs.read(hub.docs[draft.id]!, id: draft.id)?.content, "Zero. One two")
    }

    func testAnEditSurvivesAFailedPushAndARestart() async throws {
        let hub = FakeHub()
        let saved = folder()
        _ = try await device(hub, folder: saved).sync([copy(full) { $0.content = "Hello" }])
        hub.failing = full.id
        do { _ = try await device(hub, folder: saved).sync([copy(full) { $0.content = "Hello world" }]); XCTFail() } catch {}
        hub.failing = nil
        // A new instance, as after the app restarts, with the edit still in the saved draft.
        _ = try await device(hub, folder: saved).sync([copy(full) { $0.content = "Hello world" }])
        XCTAssertEqual(DraftDocs.read(hub.docs[full.id]!, id: full.id)?.content, "Hello world")
    }

    /// The same file imported from a GitHub folder on two devices: the ids share their first 8 characters only.
    private func importedCopy(_ draft: Draft, _ rest: String) -> Draft {
        copy(draft) { $0.id = UUID(uuidString: String(draft.id.uuidString.prefix(8)) + rest)! }
    }

    func testACopyImportedOnAnotherDeviceTakesTheHubsIDInsteadOfBecomingASecondDraft() async throws {
        let hub = FakeHub()
        let tablet = device(hub), phone = device(hub)
        let onTablet = importedCopy(full, "-1111-4111-8111-111111111111")
        let onPhone = importedCopy(full, "-2222-4222-8222-222222222222")
        _ = try await tablet.sync([onTablet])
        var replaced: [(Draft, Draft)] = []
        let changes = try await phone.sync([onPhone]) { change in
            if case .replace(let draft, let previous) = change { replaced.append((draft, previous)) }
            return true
        }
        XCTAssertEqual(hub.docs.count, 1)
        XCTAssertEqual(changes.removed, [onPhone.id])
        XCTAssertEqual(changes.saved.map(\.id), [onTablet.id])
        XCTAssertEqual(replaced.first?.1.id, onPhone.id)
        // This device's photo bytes stay with the draft.
        XCTAssertEqual(changes.saved.first?.attachments.first?.data, Data([1, 2, 3]))
        // Nothing more to do on the next round.
        let again = try await phone.sync(changes.saved)
        XCTAssertEqual(again, DraftHubSync.Changes())
    }

    func testAnAdoptedCopyKeepsAPhotoOnlyThisDeviceHas() async throws {
        let hub = FakeHub()
        let tablet = device(hub), phone = device(hub)
        let onTablet = importedCopy(copy(full) { $0.content = "Edited on the tablet" }, "-1111-4111-8111-111111111111")
        _ = try await tablet.sync([onTablet])
        var photo = Attachment(data: Data([4]), filename: "b.png", mimeType: "image/png")
        photo.id = UUID(uuidString: "BBBBBBBB-0000-4000-8000-000000000000")!
        let onPhone = importedCopy(copy(full) { $0.attachments.append(photo) }, "-2222-4222-8222-222222222222")
        let changes = try await phone.sync([onPhone])
        let adopted = try XCTUnwrap(changes.saved.first)
        XCTAssertEqual(adopted.content, "Edited on the tablet")
        XCTAssertEqual(adopted.attachments.map(\.data), [Data([1, 2, 3]), Data([4])])
    }

    func testAdoptingAHubDraftLeavesItUnchangedAndKeepsThisDevicesVersionInHistory() async throws {
        let hub = FakeHub()
        let tablet = device(hub), phone = device(hub)
        let onTablet = importedCopy(copy(full) { $0.content = "Edited on the tablet" }, "-1111-4111-8111-111111111111")
        _ = try await tablet.sync([onTablet], now: Date(timeIntervalSince1970: 10))
        let before = DraftDocs.heads(hub.docs[onTablet.id]!)
        let onPhone = importedCopy(copy(full) { $0.content = "Edited on the phone" }, "-2222-4222-8222-222222222222")
        let changes = try await phone.sync([onPhone], now: Date(timeIntervalSince1970: 20))
        XCTAssertEqual(changes.saved.map(\.content), ["Edited on the tablet"])
        XCTAssertEqual(changes.removed, [onPhone.id])
        // Nothing was written into the hub's draft, so devices adopting it at once can't double its words.
        XCTAssertEqual(DraftDocs.heads(hub.docs[onTablet.id]!), before)
        // The phone's version is in the hub's history, under its own id, deleted.
        let mine = try XCTUnwrap(hub.docs[onPhone.id])
        XCTAssertTrue(DraftDocs.isDeleted(mine))
        XCTAssertEqual(DraftDocs.read(mine, id: onPhone.id)?.content, "Edited on the phone")
    }

    func testAnAdoptionThatStoppedAfterKeepingThisDevicesVersionFinishesOnTheNextRound() async throws {
        let hub = FakeHub()
        let tablet = device(hub), phone = device(hub)
        let onTablet = importedCopy(copy(full) { $0.content = "Edited on the tablet" }, "-1111-4111-8111-111111111111")
        _ = try await tablet.sync([onTablet], now: Date(timeIntervalSince1970: 10))
        let before = DraftDocs.heads(hub.docs[onTablet.id]!)
        // The phone kept its version on the hub, deleted, then stopped before taking the hub's id.
        let onPhone = importedCopy(copy(full) { $0.content = "Edited on the phone" }, "-2222-4222-8222-222222222222")
        let history = Document()
        try DraftDocs.write(history, onPhone, now: Date(timeIntervalSince1970: 20))
        try DraftDocs.delete(history, now: Date(timeIntervalSince1970: 20))
        hub.seed(onPhone.id, history)
        let changes = try await phone.sync([onPhone], now: Date(timeIntervalSince1970: 30))
        XCTAssertEqual(changes.saved.map(\.content), ["Edited on the tablet"])
        XCTAssertEqual(changes.removed, [onPhone.id])
        XCTAssertEqual(DraftDocs.heads(hub.docs[onTablet.id]!), before)
        XCTAssertEqual(DraftDocs.heads(hub.docs[onPhone.id]!), DraftDocs.heads(history))
    }

    func testAnAdoptionRetriedAfterAnEditHereKeepsThatEditInHistory() async throws {
        let hub = FakeHub()
        let tablet = device(hub), phone = device(hub)
        let onTablet = importedCopy(copy(full) { $0.content = "Edited on the tablet" }, "-1111-4111-8111-111111111111")
        _ = try await tablet.sync([onTablet], now: Date(timeIntervalSince1970: 10))
        let onPhone = importedCopy(copy(full) { $0.content = "Edited on the phone" }, "-2222-4222-8222-222222222222")
        // The first try sent the phone's version, then the draft changed here, so the phone refused the replacement.
        _ = try await phone.sync([onPhone], now: Date(timeIntervalSince1970: 20)) { _ in false }
        XCTAssertTrue(DraftDocs.isDeleted(hub.docs[onPhone.id]!))
        let edited = copy(onPhone) { $0.content = "Edited on the phone, then more" }
        let changes = try await phone.sync([edited], now: Date(timeIntervalSince1970: 30))
        XCTAssertEqual(changes.saved.map(\.content), ["Edited on the tablet"])
        let history = try XCTUnwrap(hub.docs[onPhone.id])
        XCTAssertTrue(DraftDocs.isDeleted(history))
        XCTAssertEqual(DraftDocs.read(history, id: onPhone.id)?.content, "Edited on the phone, then more")
    }

    func testAdoptingAnOlderCopyDoesNotMakeItsWordsWinOverANewerOne() async throws {
        let hub = FakeHub()
        let copies = [("-1111-4111-8111-111111111111", "Older words", 10.0), ("-2222-4222-8222-222222222222", "Newer words", 20)]
        for (rest, words, time) in copies {
            let draft = importedCopy(copy(full) { $0.content = words }, rest)
            let doc = Document()
            try DraftDocs.write(doc, draft, now: Date(timeIntervalSince1970: time))
            hub.seed(draft.id, doc)
        }
        // This device imported the same file too, and adopts the older hub copy.
        let phone = device(hub)
        let mine = importedCopy(copy(full) { $0.content = "Words here" }, "-3333-4333-8333-333333333333")
        let first = try await phone.sync([mine], now: Date(timeIntervalSince1970: 30))
        let older = importedCopy(full, copies[0].0).id
        XCTAssertEqual(DraftDocs.modified(hub.docs[older]!), 10_000)
        var held: [UUID: Draft] = [:]
        func take(_ changes: DraftHubSync.Changes) {
            for draft in changes.saved { held[draft.id] = draft }
            for id in changes.removed { held[id] = nil }
        }
        take(first)
        // The next rounds pull the newer copy and make the copies one.
        take(try await phone.sync(Array(held.values), now: Date(timeIntervalSince1970: 40)))
        take(try await phone.sync(Array(held.values), now: Date(timeIntervalSince1970: 50)))
        XCTAssertEqual(DraftDocs.read(hub.docs[older]!, id: older)?.content, "Newer words")
        XCTAssertEqual(hub.docs.values.filter { !DraftDocs.isDeleted($0) }.count, 1)
    }

    func testCopiesAlreadyOnTheHubBecomeOne() async throws {
        let hub = FakeHub()
        let phone = device(hub)
        let first = importedCopy(full, "-1111-4111-8111-111111111111")
        let second = importedCopy(full, "-2222-4222-8222-222222222222")
        // Both reached the hub before devices matched copies.
        _ = try await phone.sync([first, second])
        XCTAssertEqual(hub.docs.count, 2)
        let changes = try await phone.sync([first, second])
        XCTAssertEqual(changes.removed, [second.id])
        XCTAssertTrue(DraftDocs.isDeleted(hub.docs[second.id]!))
        XCTAssertFalse(DraftDocs.isDeleted(hub.docs[first.id]!))
        // Another device with both copies removes the same one.
        let tablet = device(hub)
        let pulled = try await tablet.sync([]).saved
        XCTAssertEqual(pulled.map(\.id), [first.id])
    }

    func testANewerCopyOnTheHubIsKeptWhenCopiesBecomeOne() async throws {
        let hub = FakeHub()
        let phone = device(hub)
        let first = importedCopy(full, "-1111-4111-8111-111111111111")
        let second = importedCopy(full, "-2222-4222-8222-222222222222")
        _ = try await phone.sync([first, second], now: Date(timeIntervalSince1970: 10))
        // The second copy was edited later, then both are synced.
        let edited = copy(second) { $0.content = "Newer words" }
        _ = try await phone.sync([first, edited], now: Date(timeIntervalSince1970: 20))
        XCTAssertEqual(DraftDocs.read(hub.docs[first.id]!, id: first.id)?.content, "Newer words")
        XCTAssertTrue(DraftDocs.isDeleted(hub.docs[second.id]!))
    }

    func testTheNewestOfSeveralCopiesIsKeptWhenCopiesBecomeOne() async throws {
        let hub = FakeHub()
        let copies = [("-1111-4111-8111-111111111111", "Oldest", 10.0), ("-2222-4222-8222-222222222222", "Middle", 20),
                      ("-3333-4333-8333-333333333333", "Newest", 30)]
        for (rest, words, time) in copies {
            let draft = importedCopy(copy(full) { $0.content = words }, rest)
            let doc = Document()
            try DraftDocs.write(doc, draft, now: Date(timeIntervalSince1970: time))
            hub.seed(draft.id, doc)
        }
        let phone = device(hub)
        let pulled = try await phone.sync([], now: Date(timeIntervalSince1970: 40))
        XCTAssertEqual(pulled.saved.count, 3)
        _ = try await phone.sync(pulled.saved, now: Date(timeIntervalSince1970: 50))
        let kept = importedCopy(full, copies[0].0).id
        XCTAssertEqual(DraftDocs.read(hub.docs[kept]!, id: kept)?.content, "Newest")
        XCTAssertEqual(hub.docs.values.filter { !DraftDocs.isDeleted($0) }.count, 1)
    }

    func testACopyThatReturnedToTheKeptVersionLastIsNotUndoneByAnOlderOne() async throws {
        let hub = FakeHub()
        let copies = [("-1111-4111-8111-111111111111", "Same", 10.0), ("-2222-4222-8222-222222222222", "Other", 20),
                      ("-3333-4333-8333-333333333333", "Same", 30)]
        for (rest, words, time) in copies {
            let draft = importedCopy(copy(full) { $0.content = words }, rest)
            let doc = Document()
            try DraftDocs.write(doc, draft, now: Date(timeIntervalSince1970: time))
            hub.seed(draft.id, doc)
        }
        let phone = device(hub)
        let pulled = try await phone.sync([], now: Date(timeIntervalSince1970: 40))
        _ = try await phone.sync(pulled.saved, now: Date(timeIntervalSince1970: 50))
        let kept = importedCopy(full, copies[0].0).id
        XCTAssertEqual(DraftDocs.read(hub.docs[kept]!, id: kept)?.content, "Same")
        XCTAssertEqual(hub.docs.values.filter { !DraftDocs.isDeleted($0) }.count, 1)
    }

    func testAPhotoBothCopiesShareKeepsTheBytesOnlyTheKeptOneHas() async throws {
        let hub = FakeHub()
        let phone = device(hub)
        let first = importedCopy(full, "-1111-4111-8111-111111111111")
        // The second copy came from another device: same photo, no bytes here.
        let second = importedCopy(copy(full) { $0.attachments[0].data = Data() }, "-2222-4222-8222-222222222222")
        _ = try await phone.sync([first, second], now: Date(timeIntervalSince1970: 10))
        let edited = copy(second) { $0.content = "Newer words" }
        let changes = try await phone.sync([first, edited], now: Date(timeIntervalSince1970: 20))
        let kept = try XCTUnwrap(changes.saved.last { $0.id == first.id })
        XCTAssertEqual(kept.content, "Newer words")
        XCTAssertEqual(kept.attachments.map(\.data), [Data([1, 2, 3])])
    }

    func testMatchingCopiesKeepTheBytesOnlyTheRemovedCopyHas() async throws {
        let hub = FakeHub()
        let phone = device(hub)
        // The kept copy came from another device without the photo's bytes; the other copy has them.
        let first = importedCopy(copy(full) { $0.attachments[0].data = Data() }, "-1111-4111-8111-111111111111")
        let second = importedCopy(full, "-2222-4222-8222-222222222222")
        _ = try await phone.sync([first, second], now: Date(timeIntervalSince1970: 10))
        let changes = try await phone.sync([first, second], now: Date(timeIntervalSince1970: 20))
        XCTAssertEqual(changes.removed, [second.id])
        let kept = try XCTUnwrap(changes.saved.last { $0.id == first.id })
        XCTAssertEqual(kept.attachments.map(\.data), [Data([1, 2, 3])])
    }

    func testAPhotoOnlyOnTheOlderRemovedCopyIsKeptWhenCopiesBecomeOne() async throws {
        let hub = FakeHub()
        let phone = device(hub)
        var photo = Attachment(data: Data([4]), filename: "b.png", mimeType: "image/png")
        photo.id = UUID(uuidString: "BBBBBBBB-0000-4000-8000-000000000000")!
        // The kept copy has a photo not uploaded anywhere; the other copy was edited later without it.
        let first = importedCopy(copy(full) { $0.attachments.append(photo) }, "-1111-4111-8111-111111111111")
        let second = importedCopy(full, "-2222-4222-8222-222222222222")
        _ = try await phone.sync([first, second], now: Date(timeIntervalSince1970: 10))
        let edited = copy(second) { $0.content = "Newer words" }
        let changes = try await phone.sync([first, edited], now: Date(timeIntervalSince1970: 20))
        XCTAssertEqual(changes.removed, [second.id])
        let kept = try XCTUnwrap(changes.saved.last { $0.id == first.id })
        XCTAssertEqual(kept.content, "Newer words")
        XCTAssertEqual(kept.attachments.map(\.data), [Data([1, 2, 3]), Data([4])])
    }

    func testAPhotoOnlyAnotherDeviceHasSurvivesThatDeviceRemovingItsCopy() async throws {
        let hub = FakeHub()
        let tablet = device(hub), phone = device(hub)
        var photo = Attachment(data: Data([4]), filename: "b.png", mimeType: "image/png")
        photo.id = UUID(uuidString: "BBBBBBBB-0000-4000-8000-000000000000")!
        let first = importedCopy(full, "-1111-4111-8111-111111111111")
        let second = importedCopy(copy(full) { $0.attachments.append(photo) }, "-2222-4222-8222-222222222222")
        _ = try await tablet.sync([first, second], now: Date(timeIntervalSince1970: 10))
        // The phone has both copies, without the photo's bytes, and makes them one.
        let pulled = try await phone.sync([], now: Date(timeIntervalSince1970: 20)).saved
        _ = try await phone.sync(pulled, now: Date(timeIntervalSince1970: 30))
        XCTAssertTrue(DraftDocs.isDeleted(hub.docs[second.id]!))
        // The tablet, the only device with the photo, keeps it in the copy that stays.
        let changes = try await tablet.sync([first, second], now: Date(timeIntervalSince1970: 40))
        XCTAssertEqual(changes.removed, [second.id])
        let kept = try XCTUnwrap(changes.saved.last { $0.id == first.id })
        XCTAssertEqual(kept.attachments.map(\.data), [Data([1, 2, 3]), Data([4])])
        XCTAssertTrue(DraftDocs.isDeleted(hub.docs[second.id]!))
    }

    func testAPhotoOnlyOnTheNewerCopyKeepsItsBytesWhenCopiesBecomeOne() async throws {
        let hub = FakeHub()
        let phone = device(hub)
        let first = importedCopy(full, "-1111-4111-8111-111111111111")
        let second = importedCopy(full, "-2222-4222-8222-222222222222")
        _ = try await phone.sync([first, second], now: Date(timeIntervalSince1970: 10))
        // A photo added to the second copy here, not uploaded anywhere yet.
        var photo = Attachment(data: Data([4]), filename: "b.png", mimeType: "image/png")
        photo.id = UUID(uuidString: "BBBBBBBB-0000-4000-8000-000000000000")!
        let edited = copy(second) { $0.attachments.append(photo) }
        let changes = try await phone.sync([first, edited], now: Date(timeIntervalSince1970: 20))
        XCTAssertEqual(changes.removed, [second.id])
        let kept = try XCTUnwrap(changes.saved.last { $0.id == first.id })
        XCTAssertEqual(kept.attachments.map(\.data), [Data([1, 2, 3]), Data([4])])
    }

    /// Counts the files a round reads and writes.
    private final class CountingStore: DraftDocStore {
        let inner: FileDraftDocStore
        var touched = 0
        init(_ folder: URL) { inner = FileDraftDocStore(folder: folder) }
        func load(_ id: UUID) -> Data? { touched += 1; return inner.load(id) }
        func save(_ id: UUID, _ document: Data) { touched += 1; inner.save(id, document) }
        func synced(_ id: UUID) -> Set<String>? { touched += 1; return inner.synced(id) }
        func setSynced(_ id: UUID, _ heads: Set<String>) { touched += 1; inner.setSynced(id, heads) }
        func base(_ id: UUID) -> Data? { touched += 1; return inner.base(id) }
        func setBase(_ id: UUID, _ document: Data) { touched += 1; inner.setBase(id, document) }
        func pendingDeletes() -> Set<UUID> { inner.pendingDeletes() }
        func setPendingDelete(_ id: UUID, _ pending: Bool) { inner.setPendingDelete(id, pending) }
        func setPendingPost(_ id: UUID) { inner.setPendingPost(id) }
        func pendingPosted(_ id: UUID) -> Bool { inner.pendingPosted(id) }
        func remove(_ id: UUID) { inner.remove(id) }
    }

    func testARoundWithNothingNewTouchesNoFiles() async throws {
        let hub = FakeHub()
        let store = CountingStore(folder())
        let client = DraftHub(url: "https://hub.example/v1/drafts/", token: { "t" }, transport: { try hub.handle($0) })
        let phone = DraftHubSync(hub: client, store: store)
        let other = copy(full) { $0.id = UUID(uuidString: "99999999-0000-4000-8000-000000000009")!; $0.title = "Other" }
        _ = try await phone.sync([full, other])
        _ = try await phone.sync([full, other])
        store.touched = 0
        hub.requests = []
        let changes = try await phone.sync([full, other])
        XCTAssertEqual(changes, DraftHubSync.Changes())
        XCTAssertEqual(store.touched, 0)
        XCTAssertEqual(hub.requests, ["GET /v1/drafts"])
        // A change here still goes.
        _ = try await phone.sync([copy(full) { $0.content = "Changed" }, other])
        XCTAssertEqual(DraftDocs.read(hub.docs[full.id]!, id: full.id)?.content, "Changed")
    }

    func testTheOpenDraftIsLeftToTheLiveSession() async throws {
        let hub = FakeHub()
        _ = try await device(hub).sync([full], open: full.id)
        XCTAssertTrue(hub.docs.isEmpty)
    }

    func testRefusedTokenAsksToSignIn() async {
        do { _ = try await device(FakeHub(), token: "old").sync([full]); XCTFail() }
        catch { XCTAssertTrue(error is DraftHubSignIn) }
    }

    func testTheComposerNeverUndoesChangesThatReachedItsDocumentAnotherWay() throws {
        let doc = Document()
        try DraftDocs.write(doc, copy(full) { $0.content = "Hello" })
        let live = LiveDraft(id: full.id, doc: doc) { _ in }
        // A background round merges another device's edit into the same document.
        let other = doc.fork()
        try DraftDocs.write(other, copy(full) { $0.content = "Hello there" })
        try doc.merge(other: other)
        // The composer still shows "Hello", and the person types.
        let shown = try live.edit(copy(full) { $0.content = "Oh, Hello" })
        XCTAssertEqual(shown?.content, "Oh, Hello there")
        XCTAssertEqual(DraftDocs.read(doc, id: full.id)?.content, "Oh, Hello there")
        XCTAssertEqual(DraftDocs.read(try Document(try live.snapshot(shown!)), id: full.id)?.content, "Oh, Hello there")
    }

    func testLiveSessionsSeeEachOthersTyping() throws {
        // The hub's side: one document, a sync state per socket, relaying as the Durable Object does.
        let room = Document()
        var states: [String: SyncState] = [:]
        var sessions: [String: LiveDraft] = [:]
        var latest: [String: Draft] = [:]
        func relay() throws {
            for (peer, state) in states {
                while let message = room.generateSyncMessage(state: state) {
                    if let draft = try sessions[peer]!.receive(message, local: latest[peer]) { latest[peer] = draft }
                }
            }
        }
        func connect(_ name: String, _ doc: Document) throws {
            states[name] = SyncState()
            sessions[name] = LiveDraft(id: full.id, doc: doc) { message in
                try? room.receiveSyncMessage(state: states[name]!, message: message)
                try? relay()
            }
            sessions[name]!.connected()
            try relay()
        }
        let phoneDoc = Document()
        try DraftDocs.write(phoneDoc, copy(full) { $0.content = "Dictated" })
        try connect("phone", phoneDoc)
        try connect("tablet", Document())
        XCTAssertEqual(latest["tablet"]?.content, "Dictated")

        _ = try sessions["tablet"]!.edit(copy(latest["tablet"]!) { $0.content = "Typed. Dictated" })
        XCTAssertEqual(latest["phone"]?.content, "Typed. Dictated")
        _ = try sessions["phone"]!.edit(copy(latest["phone"]!) { $0.content = "Typed. Dictated more" })
        XCTAssertEqual(latest["tablet"]?.content, "Typed. Dictated more")
    }
}
