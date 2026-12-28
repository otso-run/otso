package run.otso.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.automerge.Document
import org.automerge.SyncState
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.file.Files

/** The hub's HTTP API, in memory, with Automerge doing the merging as the Durable Object does. */
class FakeHub : Transport {
    val docs = mutableMapOf<String, Document>()
    var token = "t"
    val requests = mutableListOf<String>()
    /** Merges of this draft fail, as when the connection drops mid-round. */
    var failing: String? = null
    /** Runs before a draft is read or merged, until it returns true: another device's change landing while a round runs. */
    var meanwhile: (suspend (String) -> Boolean)? = null

    override suspend fun send(request: HttpRequest): HttpResponse {
        requests += "${request.method} ${path(request.url)}"
        if (request.header("Authorization") != "Bearer $token") return HttpResponse(401, request.url)
        val parts = path(request.url).removePrefix("/v1/drafts").trim('/').split('/').filter { it.isNotEmpty() }
        if (parts.isEmpty()) {
            val list = docs.map { (id, doc) ->
                obj("id" to JsonPrimitive(id), "title" to JsonPrimitive(DraftDocs.read(doc, id)?.title.orEmpty()),
                    "modified" to JsonPrimitive(DraftDocs.modified(doc)), "deleted" to JsonPrimitive(DraftDocs.isDeleted(doc)),
                    "posted" to JsonPrimitive(if (DraftDocs.isPosted(doc)) 1 else 0),
                    "heads" to JsonArray(DraftDocs.heads(doc).map(::JsonPrimitive)))
            }
            return ok(request, obj("drafts" to JsonArray(list)).toString())
        }
        val id = parts[0].uppercase()
        if (request.method == "GET" || request.method == "POST") meanwhile?.let { hook -> meanwhile = null; if (!hook(id)) meanwhile = hook }
        val doc = docs[id]
        return when (request.method) {
            "GET" -> if (doc == null) HttpResponse(404, request.url) else HttpResponse(200, request.url, body = doc.save())
            "POST" -> {
                if (id == failing) return HttpResponse(503, request.url)
                val incoming = Document.load(request.body!!)
                val target = docs.getOrPut(id) { Document() }
                target.merge(incoming)
                // As the hub does: a posted draft stays deleted, whatever a device sends.
                if (DraftDocs.isPosted(target) && !DraftDocs.isDeleted(target)) DraftDocs.delete(target)
                HttpResponse(200, request.url, body = target.save())
            }
            "DELETE" -> { doc?.let { if (request.url.contains("posted")) DraftDocs.post(it) else DraftDocs.delete(it) }; HttpResponse(if (doc == null) 404 else 204, request.url) }
            else -> HttpResponse(405, request.url)
        }
    }
}

class DraftHubTest {
    private fun device(hub: FakeHub, token: String = "t") =
        DraftHubSync(DraftHub("https://hub.example/v1/drafts/", { token }, hub), FileDraftDocStore(Files.createTempDirectory("docs").toFile()))

    private val full = Draft(
        id = "0A1B2C3D-0000-4000-8000-000000000001", kind = PostKind.ARTICLE, title = "Trip notes", content = "Day one 😀\n\nDay two",
        target = "https://example.com/a", tags = "travel, notes", slug = "trip", visibility = "unlisted", channel = "blog",
        syndication = listOf("https://bsky.app", "https://mastodon.example"), location = "geo:1,2", published = "2026-12-15T10:00:00-05:00",
        remoteDraft = true, isHTML = false, fields = mapOf("rating" to "5", "summary" to "Short"),
        legs = listOf(Leg(transitType = "train", operatorName = "Amtrak", number = "171", origin = "NYP", destination = "BOS")),
        attachments = listOf(Attachment(id = "ABCDEF12-0000-4000-8000-000000000000", data = byteArrayOf(1, 2, 3), filename = "a.jpg",
            mimeType = "image/jpeg", alt = "A view", remoteURL = "https://example.com/media/a.jpg")),
        editURL = "https://example.com/posts/1", accountURL = "https://example.com/", modified = 1000, position = 1000.0,
    )

    @Test fun draftRoundTripsThroughItsDocument() {
        val doc = Document()
        assertTrue(DraftDocs.write(doc, full, now = 1000))
        val read = DraftDocs.read(doc, full.id, full)!!
        assertEquals(full, read)
        assertFalse("writing the same draft again changes nothing", DraftDocs.write(doc, full, now = 2000))
    }

    @Test fun metaUsesTheMarkdownFileKeys() {
        val meta = DraftDocs.meta(full)
        assertEquals(listOf("target", "tags", "slug", "published", "visibility", "channel", "location", "syndicate-to", "post-status", "fields",
            "legs", "attachments", "social-copy", "edits", "site"), meta.keys.toList())
        assertEquals(JsonPrimitive("media/0a1b2c3d-abcdef12.jpg"), ((meta["attachments"] as JsonArray)[0] as JsonObject)["file"])
    }

    @Test fun anotherDevicesAttachmentKeepsItsAddressAndFileName() {
        val doc = Document()
        DraftDocs.write(doc, full)
        val elsewhere = DraftDocs.read(doc, full.id)!!
        assertEquals(0, elsewhere.attachments[0].data.size)
        assertEquals("https://example.com/media/a.jpg", elsewhere.attachments[0].remoteURL)
        assertTrue(elsewhere.attachments[0].id.startsWith("ABCDEF12"))
        // Writing it back from that device leaves the attachment as it was.
        assertFalse(DraftDocs.write(doc, elsewhere))
    }

    @Test fun anAttachmentStillOnAnotherDeviceCantBePublished() {
        val doc = Document()
        DraftDocs.write(doc, full.copy(attachments = full.attachments.map { it.copy(remoteURL = null) }))
        val elsewhere = DraftDocs.read(doc, full.id)!!
        assertTrue(assertFails<OtsoException> { Payload.validate(elsewhere) }.message!!.contains("another device"))
    }

    @Test fun simultaneousTypingMerges() {
        val a = Document()
        DraftDocs.write(a, full.copy(content = "Hello world"))
        val b = a.fork()
        DraftDocs.write(a, full.copy(content = "Hello brave world"))
        DraftDocs.write(b, full.copy(content = "Hello world, again 😀"))
        a.merge(b)
        assertEquals("Hello brave world, again 😀", DraftDocs.read(a, full.id)!!.content)
    }

    @Test fun picturesAndFieldsChangedOnTwoDevicesBothStay() {
        fun picture(name: String, alt: String = "") = Attachment(id = "${name.uppercase().repeat(8)}-0000-4000-8000-000000000000",
            data = byteArrayOf(1), filename = "$name.jpg", mimeType = "image/jpeg", alt = alt)
        val base = full.copy(attachments = listOf(picture("a"), picture("b")), fields = mapOf("start" to "9", "end" to "10"))
        val a = Document()
        DraftDocs.write(a, base)
        val b = a.fork()
        DraftDocs.write(a, base.copy(attachments = listOf(picture("a", "Sea"), picture("b"), picture("c")), fields = mapOf("start" to "8", "end" to "10")))
        DraftDocs.write(b, base.copy(attachments = listOf(picture("a"), picture("b", "Hill"), picture("d")), fields = mapOf("start" to "9", "end" to "11")))
        a.merge(b)
        val read = DraftDocs.read(a, full.id)!!
        assertEquals(mapOf("start" to "8", "end" to "11"), read.fields)
        assertEquals(listOf("Sea", "Hill"), read.attachments.take(2).map { it.alt })
        assertEquals(4, read.attachments.size)
        // Removing and reordering is written in place, and writing it again changes nothing.
        val reordered = base.copy(attachments = listOf(picture("b", "Hill"), picture("a", "Sea")))
        assertTrue(DraftDocs.write(a, reordered))
        assertEquals(listOf("Hill", "Sea"), DraftDocs.read(a, full.id)!!.attachments.map { it.alt })
        assertFalse(DraftDocs.write(a, reordered))
    }

    @Test fun theSameMoveOnTwoDevicesLeavesOneOfEachPicture() {
        fun picture(name: String) = Attachment(id = "${name.uppercase().repeat(8)}-0000-4000-8000-000000000000",
            data = byteArrayOf(1), filename = "$name.jpg", mimeType = "image/jpeg")
        val a = Document()
        DraftDocs.write(a, full.copy(attachments = listOf(picture("a"), picture("b"))))
        val b = a.fork()
        val moved = full.copy(attachments = listOf(picture("b"), picture("a")))
        DraftDocs.write(a, moved)
        DraftDocs.write(b, moved)
        a.merge(b)
        assertEquals(listOf("b.jpg", "a.jpg"), DraftDocs.read(a, full.id, moved)!!.attachments.map { it.filename })
        // The next write tidies the extra entry out of the document.
        assertTrue(DraftDocs.write(a, moved))
        assertFalse(DraftDocs.write(a, moved))
    }

    @Test fun splicesNeverSplitAnEmoji() {
        val doc = Document()
        DraftDocs.write(doc, full.copy(content = "a😀b"))
        DraftDocs.write(doc, full.copy(content = "a😃b"))
        assertEquals("a😃b", DraftDocs.read(doc, full.id)!!.content)
        DraftDocs.write(doc, full.copy(content = "😃b!"))
        assertEquals("😃b!", DraftDocs.read(doc, full.id)!!.content)
    }

    @Test fun caretMovesWithTextInsertedBeforeIt() {
        assertEquals(9, TextDiff.moveCaret("abc def", "abc XXdef", 7))
        assertEquals(2, TextDiff.moveCaret("abc def", "abc defXX", 2))
        assertEquals(3, TextDiff.moveCaret("abc def", "abc", 5))
    }

    @Test fun hubAddressIsNormalized() {
        assertEquals("https://hub.example", DraftHub.normalize("hub.example/v1/drafts/"))
        val hub = DraftHub("https://hub.example", { "t" })
        assertEquals("wss://hub.example/v1/drafts/ABC/sync", hub.socketURL("ABC"))
    }

    @Test fun draftsReachEveryDeviceAndEditsMerge() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val tablet = device(hub)
        val draft = full.copy(content = "First line")
        assertEquals(DraftHubSync.Changes(emptyList(), emptyList()), phone.sync(listOf(draft)))

        val arrived = tablet.sync(emptyList()).saved.single()
        assertEquals("First line", arrived.content)

        // Both change it before syncing again.
        val phoneDraft = draft.copy(content = "First line\nfrom the phone")
        val tabletDraft = arrived.copy(content = "Typed on the tablet: First line", title = "Trip")
        tablet.sync(listOf(tabletDraft))
        val onPhone = phone.sync(listOf(phoneDraft)).saved.single()
        assertEquals("Typed on the tablet: First line\nfrom the phone", onPhone.content)
        assertEquals("Trip", onPhone.title)
        val onTablet = tablet.sync(listOf(tabletDraft)).saved.single()
        assertEquals(onPhone.content, onTablet.content)

        // Nothing changed: no merge request at all.
        hub.requests.clear()
        assertEquals(DraftHubSync.Changes(emptyList(), emptyList()), phone.sync(listOf(onPhone)))
        assertEquals(listOf("GET /v1/drafts"), hub.requests)
    }

    @Test fun draftsNewToTheHubKeepWhenTheyLastChanged() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val older = full.copy(id = "0A1B2C3D-0000-4000-8000-000000000001", modified = 1_000_000, position = null)
        val newer = older.copy(id = "0B1B2C3D-0000-4000-8000-000000000002", modified = 2_000_000)
        phone.sync(listOf(newer, older))
        val arrived = device(hub).sync(emptyList()).saved.associateBy { it.id }
        assertEquals(1_000_000L, arrived[older.id]!!.modified)
        assertEquals(2_000_000L, arrived[newer.id]!!.modified)
        // In the person's own order, drafts never moved stay newest first.
        assertEquals(1_000_000.0, DraftDocs.position(hub.docs[older.id]!!)!!, 0.0)
        assertEquals(2_000_000.0, DraftDocs.position(hub.docs[newer.id]!!)!!, 0.0)

        // An edit made afterwards counts from when it is made, and a time ahead of the clock doesn't.
        val before = System.currentTimeMillis()
        phone.sync(listOf(older.copy(content = "More"), newer))
        assertTrue(DraftDocs.modified(hub.docs[older.id]!!) >= before)
        val ahead = older.copy(id = "0C1B2C3D-0000-4000-8000-000000000003", modified = before + 86_400_000)
        phone.sync(listOf(ahead))
        assertTrue(DraftDocs.modified(hub.docs[ahead.id]!!) in before..System.currentTimeMillis())
    }

    /** A draft as another app may write it: no title, no created time, an empty `fields`, a kind of its own. */
    private fun foreign(now: Long) = Document().also { doc ->
        doc.startTransaction().use { tx ->
            val root = org.automerge.ObjectId.ROOT
            tx.set(root, "id", full.id)
            tx.set(root, "type", "note")
            tx.spliceText(tx.set(root, "body", org.automerge.ObjectType.TEXT), 0, 0, "Written on the phone")
            val meta = tx.set(root, "meta", org.automerge.ObjectType.MAP)
            tx.set(meta, "fields", org.automerge.ObjectType.MAP)
            tx.set(root, "modified", org.automerge.NewValue.integer(now))
            tx.commit()
        }
    }

    @Test fun syncingADraftFromAnotherAppIsNotAnEdit() = blocking {
        val hub = FakeHub()
        hub.docs[full.id] = foreign(5_000)
        val tablet = device(hub)
        val arrived = tablet.sync(emptyList()).saved.single()
        assertEquals(5_000L, arrived.modified)
        tablet.sync(listOf(arrived))
        tablet.sync(listOf(arrived))
        assertEquals(5_000L, DraftDocs.modified(hub.docs[full.id]!!))
        // Opening it in the composer isn't one either.
        tablet.open(arrived)
        assertEquals(5_000L, DraftDocs.modified(tablet.document(full.id)))
        // An empty title the other app left out isn't added, where it could replace one being typed there.
        assertNull(hub.docs[full.id]!!.get(org.automerge.ObjectId.ROOT, "title").orElse(null))
    }

    /**
     * A made-up draft edited apart on two devices, whose history makes Automerge fail when it is forked at its heads.
     * After that, the document couldn't be read or saved.
     */
    private fun unforkable(): Document = Document.load(java.util.Base64.getMimeDecoder().decode("""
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
    """))

    @Test fun datingADraftWhoseHistoryAutomergeCannotForkLeavesItUsable() {
        val doc = unforkable()
        val before = doc.save()
        assertTrue(DraftDocs.edited(doc) > 0)
        assertArrayEquals(before, doc.save())
        assertNotNull(DraftDocs.read(doc, "x"))
        // The composer can still open it for live editing.
        LiveDraft(DraftDocs.read(doc, "x")!!.id, doc) {}.connected()
    }

    @Test fun aDraftWhoseHistoryAutomergeCannotForkSyncs() = blocking {
        val hub = FakeHub()
        val doc = unforkable()
        val id = DraftDocs.read(doc, "x")!!.id
        hub.docs[id] = doc
        val phone = device(hub)
        val arrived = phone.sync(emptyList()).saved.single()
        assertEquals(id, arrived.id)
        val changed = arrived.copy(content = arrived.content + " and more", modified = arrived.modified + 1_000)
        phone.sync(listOf(changed))
        assertEquals(changed.content, DraftDocs.read(hub.docs[id]!!, id)?.content)
    }

    @Test fun aSyncDateLeftByAnotherAppIsPassedOver() = blocking {
        val hub = FakeHub()
        val doc = Document()
        DraftDocs.write(doc, full.copy(content = "One"), now = 1_000)
        DraftDocs.write(doc, full.copy(content = "One two"), now = 2_000)
        assertEquals(2_000L, DraftDocs.edited(doc))
        val stamp = { d: Document, at: Long -> d.startTransaction().use { tx -> tx.set(org.automerge.ObjectId.ROOT, "modified", org.automerge.NewValue.integer(at)); tx.commit() }; Unit }
        // Two devices each put the time they synced on it, at once, and one of them again later.
        val other = doc.fork()
        stamp(doc, 7_000)
        stamp(other, 8_000)
        doc.merge(other)
        assertEquals(8_000L, DraftDocs.modified(doc))
        assertEquals(2_000L, DraftDocs.edited(doc))
        stamp(doc, 9_000)
        assertEquals(2_000L, DraftDocs.edited(doc))
        hub.docs[full.id] = doc
        val tablet = device(hub)
        val arrived = tablet.sync(emptyList()).saved.single()
        assertEquals(2_000L, arrived.modified)
        // A device that already shows the sync date is put right.
        val applied = mutableListOf<DraftHubSync.Change>()
        tablet.sync(listOf(arrived.copy(modified = 9_000))) { applied += it; true }
        assertEquals(arrived, (applied.single() as DraftHubSync.Change.Save).draft)
        // A long history of real edits still ends at the last one, also when it is stored compressed.
        val long = List(400) { "word$it" }.joinToString(" ")
        DraftDocs.write(doc, full.copy(content = long), now = 10_000)
        stamp(doc, 11_000)
        assertEquals(10_000L, DraftDocs.edited(doc))
        assertEquals(10_000L, DraftDocs.edited(Document.load(doc.save())))
    }

    @Test fun ofEditsMadeApartTheLaterOneCounts() {
        for (late in listOf(true, false)) {
            val a = Document()
            DraftDocs.write(a, full.copy(content = "One"), now = 1_000)
            val b = a.fork()
            DraftDocs.write(a, full.copy(content = "One two"), now = if (late) 5_000 else 3_000)
            DraftDocs.write(b, full.copy(content = "Zero One"), now = if (late) 3_000 else 5_000)
            a.merge(b)
            assertEquals(5_000L, DraftDocs.modified(a))
            assertEquals(5_000L, DraftDocs.edited(a))
        }
    }

    @Test fun anEditThatLostToAnotherStillCounts() {
        // Both set the same property; whichever Automerge keeps, the later edit gives the date.
        for (late in listOf(true, false)) {
            val a = Document(byteArrayOf(1))
            DraftDocs.write(a, full.copy(visibility = "public"), now = 1_000)
            val b = a.fork(byteArrayOf(2))
            DraftDocs.write(a, full.copy(visibility = "unlisted"), now = if (late) 5_000 else 3_000)
            DraftDocs.write(b, full.copy(visibility = "private"), now = if (late) 3_000 else 5_000)
            a.merge(b)
            assertEquals(5_000L, DraftDocs.edited(a))
        }
    }

    @Test fun anEditSentLaterKeepsWhenItWasMade() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        phone.sync(listOf(full))
        // Written on the train, sent at home.
        val edited = full.copy(content = "Day three", modified = 50_000)
        phone.sync(listOf(edited), now = 90_000)
        assertEquals(50_000L, DraftDocs.modified(hub.docs[full.id]!!))
        assertEquals(50_000L, device(hub).sync(emptyList()).saved.single().modified)
    }

    @Test fun aCopyImportedFromTheSameFileTakesTheHubsDraftInstead() = blocking {
        val hub = FakeHub()
        // The iPhone sent its copy of a GitHub file; Android imported the same file under another id with the same 8-character start.
        val iphone = device(hub)
        val theirs = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Day one", attachments = emptyList())
        iphone.sync(listOf(theirs))
        val android = device(hub)
        val mine = theirs.copy(id = "ABCDEF12-0000-4000-8000-0000000000AA", content = "Day one\nDay two")
        val applied = mutableListOf<DraftHubSync.Change>()
        val changes = android.sync(listOf(mine)) { applied += it; true }
        val replace = applied.single() as DraftHubSync.Change.Replace
        assertEquals(theirs.id, replace.draft.id)
        assertEquals(mine.id, replace.previous.id)
        assertEquals(listOf(mine.id), changes.removed)
        // One draft on the hub. The hub's version stays, untouched; Android's is kept there as a deleted draft.
        assertEquals("Day one", DraftDocs.read(hub.docs[theirs.id]!!, theirs.id)!!.content)
        assertTrue(DraftDocs.isDeleted(hub.docs[mine.id]!!))
        assertEquals("Day one\nDay two", DraftDocs.read(hub.docs[mine.id]!!, mine.id)!!.content)
        assertEquals(1, hub.docs.values.count { !DraftDocs.isDeleted(it) })
        // It went up already deleted, in one request.
        assertTrue(hub.requests.none { it.startsWith("DELETE") })
        // The next round has nothing left to settle.
        assertEquals(DraftHubSync.Changes(emptyList(), emptyList()), android.sync(listOf(replace.draft)))
    }

    @Test fun anAdoptionRetriedAfterAnEditKeepsTheEditInHistory() = blocking {
        val hub = FakeHub()
        val theirs = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Day one", attachments = emptyList())
        device(hub).sync(listOf(theirs))
        val mine = theirs.copy(id = "ABCDEF12-0000-4000-8000-0000000000AA", content = "Day one\nDay two")
        hub.docs[mine.id] = Document().also { DraftDocs.write(it, mine, now = 2000); DraftDocs.delete(it, now = 2000) }
        // Edited here after the stopped round had sent the earlier words.
        val edited = mine.copy(content = "Day one\nDay two\nDay three")
        val changes = device(hub).sync(listOf(edited))
        assertEquals(listOf(mine.id), changes.removed)
        assertTrue(DraftDocs.isDeleted(hub.docs[mine.id]!!))
        assertEquals("Day one\nDay two\nDay three", DraftDocs.read(hub.docs[mine.id]!!, mine.id)!!.content)
    }

    @Test fun anAdoptionCutShortFinishesOnTheNextRound() = blocking {
        val hub = FakeHub()
        val theirs = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Day one", attachments = emptyList())
        device(hub).sync(listOf(theirs))
        val mine = theirs.copy(id = "ABCDEF12-0000-4000-8000-0000000000AA", content = "Day one\nDay two")
        // A round sent this device's version as history and stopped before the app took the hub's id.
        hub.docs[mine.id] = Document().also { DraftDocs.write(it, mine, now = 2000); DraftDocs.delete(it, now = 2000) }
        val posts = hub.requests.count { it.startsWith("POST") }
        val android = device(hub)
        val changes = android.sync(listOf(mine))
        assertEquals(listOf(mine.id), changes.removed)
        assertEquals("Day one", changes.saved.single().content)
        assertEquals(posts, hub.requests.count { it.startsWith("POST") })
        assertTrue(DraftDocs.isDeleted(hub.docs[mine.id]!!))
    }

    @Test fun copiesAlreadyOnTheHubBecomeOne() = blocking {
        val hub = FakeHub()
        // Two devices sent their copies of one GitHub file before they looked for copies.
        val older = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = emptyList())
        val newer = older.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words")
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        hub.docs[newer.id] = Document().also { DraftDocs.write(it, newer, now = 2000) }
        // A device that has both keeps the copy created first, with the newer copy's words.
        val tablet = device(hub)
        val both = tablet.sync(emptyList(), now = 3000).saved
        val changes = tablet.sync(both, now = 4000)
        assertEquals(listOf(newer.id), changes.removed)
        assertEquals("New words", changes.saved.single { it.id == older.id }.content)
        assertTrue(DraftDocs.isDeleted(hub.docs[newer.id]!!))
        assertEquals("New words", DraftDocs.read(hub.docs[older.id]!!, older.id)!!.content)
    }

    @Test fun twoDevicesMakingCopiesOneAtOnceWriteTheWordsOnce() = blocking {
        val hub = FakeHub()
        val older = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Hello world", attachments = emptyList())
        val newer = older.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "Hello brave world")
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        hub.docs[newer.id] = Document().also { DraftDocs.write(it, newer, now = 2000) }
        val phone = device(hub)
        val tablet = device(hub)
        val onPhone = phone.sync(emptyList(), now = 3000).saved
        val onTablet = tablet.sync(emptyList(), now = 3000).saved
        // The phone makes the copies one while the tablet's round is under way.
        hub.meanwhile = { phone.sync(onPhone, now = 4000); true }
        val changes = tablet.sync(onTablet, now = 5000)
        assertEquals("Hello brave world", DraftDocs.read(hub.docs[older.id]!!, older.id)!!.content)
        // The tablet took the phone's change too, not only the hub.
        assertEquals("Hello brave world", changes.saved.single { it.id == older.id }.content)
        assertTrue(DraftDocs.isDeleted(hub.docs[newer.id]!!))
    }

    @Test fun adoptingTheOlderCopyFirstStillKeepsTheNewestWords() = blocking {
        val hub = FakeHub()
        val older = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = emptyList())
        val newer = older.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words")
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        hub.docs[newer.id] = Document().also { DraftDocs.write(it, newer, now = 2000) }
        // This device's own unsynced copy of the same file adopts the older hub copy in the same round.
        val mine = older.copy(id = "ABCDEF12-0000-4000-8000-0000000000AA", content = "Phone words")
        val phone = device(hub)
        val first = phone.sync(listOf(mine), now = 3000)
        val here = (first.saved + listOf(mine)).filter { it.id !in first.removed }.distinctBy { it.id }
        phone.sync(here, now = 4000)
        assertEquals("New words", DraftDocs.read(hub.docs[older.id]!!, older.id)!!.content)
        assertTrue(DraftDocs.isDeleted(hub.docs[newer.id]!!))
    }

    @Test fun aCopyThatStaysEditedDuringTheRoundKeepsThatEdit() = blocking {
        val hub = FakeHub()
        val older = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = emptyList())
        val newer = older.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words")
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        hub.docs[newer.id] = Document().also { DraftDocs.write(it, newer, now = 2000) }
        val tablet = device(hub)
        val both = tablet.sync(emptyList(), now = 3000).saved
        // Someone types into the copy that stays after this round picked the newest copy.
        hub.meanwhile = { id ->
            (id == older.id).also { hit ->
                if (hit) DraftDocs.write(hub.docs[older.id]!!, older.copy(content = "Latest words"), now = 4500)
            }
        }
        val first = tablet.sync(both, now = 4000)
        assertEquals("Latest words", DraftDocs.read(hub.docs[older.id]!!, older.id)!!.content)
        assertFalse(DraftDocs.isDeleted(hub.docs[newer.id]!!))
        // The next round sees the copy that stays is now the newest and keeps its words.
        val here = (both.filter { b -> first.saved.none { it.id == b.id } } + first.saved).filter { it.id !in first.removed }
        tablet.sync(here, now = 5000)
        assertEquals("Latest words", DraftDocs.read(hub.docs[older.id]!!, older.id)!!.content)
        assertTrue(DraftDocs.isDeleted(hub.docs[newer.id]!!))
    }

    @Test fun aCopyEditedDuringTheRoundStillWinsTheNextRound() = blocking {
        val hub = FakeHub()
        val older = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = emptyList())
        val newer = older.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words")
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        hub.docs[newer.id] = Document().also { DraftDocs.write(it, newer, now = 2000) }
        val tablet = device(hub)
        val both = tablet.sync(emptyList(), now = 3000).saved
        // An offline device's edit to the newer copy, made at 2500, arrives as this device is about to delete it.
        var reads = 0
        hub.meanwhile = { id ->
            (id == newer.id && ++reads == 1).also { hit ->
                if (hit) DraftDocs.write(hub.docs[newer.id]!!, newer.copy(content = "New words, and more"), now = 2500)
            }
        }
        val first = tablet.sync(both, now = 4000)
        assertFalse(DraftDocs.isDeleted(hub.docs[newer.id]!!))
        val here = (both.filter { b -> first.saved.none { it.id == b.id } } + first.saved).filter { it.id !in first.removed }
        tablet.sync(here, now = 5000)
        assertEquals("New words, and more", DraftDocs.read(hub.docs[older.id]!!, older.id)!!.content)
        assertTrue(DraftDocs.isDeleted(hub.docs[newer.id]!!))
    }

    @Test fun aCopyWhoseSaveWasRefusedIsNotMerged() = blocking {
        val hub = FakeHub()
        val older = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = emptyList())
        val newer = older.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words")
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        hub.docs[newer.id] = Document().also { DraftDocs.write(it, newer, now = 2000) }
        val tablet = device(hub)
        val both = tablet.sync(emptyList(), now = 3000).saved
        DraftDocs.write(hub.docs[newer.id]!!, newer.copy(content = "Newest words"), now = 3500)
        // The app can't take the newer copy's change yet (it is open, say).
        tablet.sync(both, now = 4000) { !(it is DraftHubSync.Change.Save && it.draft.id == newer.id) }
        assertFalse(DraftDocs.isDeleted(hub.docs[newer.id]!!))
        assertEquals("Newest words", DraftDocs.read(hub.docs[newer.id]!!, newer.id)!!.content)
        assertEquals("Old words", DraftDocs.read(hub.docs[older.id]!!, older.id)!!.content)
    }

    @Test fun aPictureOnlyThisDeviceHasSurvivesCopiesMadeOneElsewhere() = blocking {
        val hub = FakeHub()
        val picture = Attachment(id = "CCCCCCCC-0000-4000-8000-000000000000", data = byteArrayOf(9), filename = "c.png", mimeType = "image/png")
        val newer = full.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words", attachments = listOf(picture), modified = 2000)
        val phone = device(hub)
        phone.sync(listOf(newer), now = 2000)
        // An older copy of the same file reaches the hub, and another device makes the two one.
        val older = newer.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = emptyList())
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        val tablet = device(hub)
        val both = tablet.sync(emptyList(), now = 3000).saved
        tablet.sync(both, now = 4000)
        assertTrue(DraftDocs.isDeleted(hub.docs[newer.id]!!))
        // The phone keeps the picture's bytes, moving them into the copy that stays.
        var mine = listOf(newer)
        repeat(3) {
            val r = phone.sync(mine, now = 5000L + it)
            mine = (mine.filter { d -> r.saved.none { it.id == d.id } } + r.saved).filter { it.id !in r.removed }
        }
        assertEquals(listOf(older.id), mine.map { it.id })
        assertEquals("New words", mine.single().content)
        assertEquals(listOf(9.toByte()), mine.single().attachments.single().data.toList())
    }

    // This device already has the copy that stays, but can't save into it yet (here: refused). The copy that went
    // keeps its picture until the one that stays has it.
    @Test fun aPictureWaitsUntilTheCopyThatStaysHasIt() = blocking {
        val hub = FakeHub()
        val picture = Attachment(id = "CCCCCCCC-0000-4000-8000-000000000000", data = byteArrayOf(9), filename = "c.png", mimeType = "image/png")
        val newer = full.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words", attachments = listOf(picture), modified = 2000)
        val phone = device(hub)
        phone.sync(listOf(newer), now = 2000)
        val older = newer.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = emptyList())
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        // The phone gets the older copy while the newer one is open, so it doesn't make them one itself.
        var mine = listOf(newer) + phone.sync(listOf(newer), open = newer.id, now = 2500).saved
        assertEquals(setOf(older.id, newer.id), mine.map { it.id }.toSet())
        val tablet = device(hub)
        val both = tablet.sync(emptyList(), now = 3000).saved
        tablet.sync(both, now = 4000)
        assertTrue(DraftDocs.isDeleted(hub.docs[newer.id]!!))
        suspend fun round(at: Long, apply: suspend (DraftHubSync.Change) -> Boolean) {
            val r = phone.sync(mine, now = at, apply = apply)
            mine = (mine.filter { d -> r.saved.none { it.id == d.id } } + r.saved.associateBy { it.id }.values).filter { it.id !in r.removed }
        }
        repeat(3) { round(5000L + it) { c -> !(c is DraftHubSync.Change.Save && c.draft.id == older.id) } }
        assertEquals(listOf(9.toByte()), mine.single { it.id == newer.id }.attachments.single().data.toList())
        repeat(3) { round(6000L + it) { true } }
        assertEquals(listOf(older.id), mine.map { it.id })
        assertEquals(listOf(9.toByte()), mine.single().attachments.single().data.toList())
    }

    // The copy that stays lists the picture here without its bytes, and a newer version of it on the hub doesn't list
    // the picture at all. Filling in the bytes before that version comes in isn't enough: the copy that went keeps the
    // picture until the copy that stays, as accepted, has it.
    @Test fun aPictureIsKeptWhenTheHubsVersionOfTheCopyThatStaysDropsIt() = blocking {
        val hub = FakeHub()
        val picture = Attachment(id = "CCCCCCCC-0000-4000-8000-000000000000", data = byteArrayOf(9), filename = "c.png", mimeType = "image/png")
        val newer = full.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words", attachments = listOf(picture), modified = 2000)
        val phone = device(hub)
        phone.sync(listOf(newer), now = 2000)
        val older = newer.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = listOf(picture.copy(data = byteArrayOf())))
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        var mine = listOf(newer) + phone.sync(listOf(newer), open = newer.id, now = 2500).saved
        assertTrue(mine.single { it.id == older.id }.attachments.single().data.isEmpty())
        // Another device drops the picture from the older copy, and deletes the newer one.
        DraftDocs.write(hub.docs[older.id]!!, older.copy(content = "New words", attachments = emptyList()), now = 3000)
        DraftDocs.delete(hub.docs[newer.id]!!, now = 3000)
        repeat(3) {
            val r = phone.sync(mine, now = 5000L + it)
            mine = (mine.filter { d -> r.saved.none { it.id == d.id } } + r.saved.associateBy { it.id }.values).filter { it.id !in r.removed }
        }
        assertEquals(listOf(older.id), mine.map { it.id })
        assertEquals(listOf(9.toByte()), mine.single().attachments.single().data.toList())
    }

    @Test fun aCopyEditedElsewhereDuringTheRoundIsNotDeleted() = blocking {
        val hub = FakeHub()
        val older = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Old words", attachments = emptyList())
        val newer = older.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "New words")
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        hub.docs[newer.id] = Document().also { DraftDocs.write(it, newer, now = 2000) }
        val tablet = device(hub)
        val both = tablet.sync(emptyList(), now = 3000).saved
        // Someone types into the newer copy on another device just as the tablet is about to delete it.
        var reads = 0
        hub.meanwhile = { id ->
            (id == newer.id && ++reads == 1).also { hit ->
                if (hit) DraftDocs.write(hub.docs[newer.id]!!, newer.copy(content = "New words, and more"), now = 4500)
            }
        }
        tablet.sync(both, now = 4000)
        assertFalse(DraftDocs.isDeleted(hub.docs[newer.id]!!))
        assertEquals("New words, and more", DraftDocs.read(hub.docs[newer.id]!!, newer.id)!!.content)
    }

    @Test fun anAdoptedCopyKeepsAPictureOnlyThisDeviceHas() = blocking {
        val hub = FakeHub()
        val theirs = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Edited on the tablet", attachments = emptyList())
        device(hub).sync(listOf(theirs))
        val picture = Attachment(id = "BBBBBBBB-0000-4000-8000-000000000000", data = byteArrayOf(4), filename = "b.png", mimeType = "image/png")
        val mine = theirs.copy(id = "ABCDEF12-0000-4000-8000-0000000000AA", content = "Day one", attachments = listOf(picture))
        val adopted = device(hub).sync(listOf(mine)).saved.single()
        assertEquals("Edited on the tablet", adopted.content)
        assertEquals(listOf(4.toByte()), adopted.attachments.single().data.toList())
    }

    @Test fun theNewestOfThreeCopiesWinsAndKeepsItsPictureBytes() = blocking {
        val hub = FakeHub()
        val base = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "One", attachments = emptyList())
        val picture = Attachment(id = "12345678-0000-4000-8000-000000000000", data = byteArrayOf(7, 7), filename = "p.jpg", mimeType = "image/jpeg")
        val copies = listOf(base, base.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "Two"),
            base.copy(id = "ABCDEF12-0000-4000-8000-000000000003", content = "Three", attachments = listOf(picture)))
        copies.forEachIndexed { i, d -> hub.docs[d.id] = Document().also { DraftDocs.write(it, d, now = 1000L * (i + 1)) } }
        val tablet = device(hub)
        // This device has every copy, the third with its picture's bytes (not uploaded yet).
        val here = tablet.sync(emptyList(), now = 5000).saved.map { d -> copies.single { it.id == d.id }.let { c -> d.copy(attachments = c.attachments) } }
        val changes = tablet.sync(here, now = 6000)
        val kept = changes.saved.single { it.id == base.id }
        assertEquals("Three", kept.content)
        assertEquals(listOf(7.toByte(), 7.toByte()), kept.attachments.single().data.toList())
        assertEquals(setOf(copies[1].id, copies[2].id), changes.removed.toSet())
    }

    @Test fun aPictureOnlyAnOlderCopyHasStaysWithTheDraft() = blocking {
        val hub = FakeHub()
        val base = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "One", attachments = emptyList())
        val picture = Attachment(id = "12345678-0000-4000-8000-000000000000", data = byteArrayOf(9), filename = "p.jpg", mimeType = "image/jpeg")
        val copies = listOf(base, base.copy(id = "ABCDEF12-0000-4000-8000-000000000002", content = "Two", attachments = listOf(picture)),
            base.copy(id = "ABCDEF12-0000-4000-8000-000000000003", content = "Three"))
        copies.forEachIndexed { i, d -> hub.docs[d.id] = Document().also { DraftDocs.write(it, d, now = 1000L * (i + 1)) } }
        // The hub only has the picture's name: its bytes are on this device, in the second copy, which goes.
        val tablet = device(hub)
        val here = tablet.sync(emptyList(), now = 5000).saved.map { d -> copies.single { it.id == d.id }.let { c -> d.copy(attachments = c.attachments) } }
        val changes = tablet.sync(here, now = 6000)
        val kept = changes.saved.single { it.id == base.id }
        assertEquals("Three", kept.content)
        assertEquals(listOf(9.toByte()), kept.attachments.single().data.toList())
    }

    @Test fun theCopyThatStaysGetsPictureBytesFromACopyThatGoes() = blocking {
        val hub = FakeHub()
        val picture = Attachment(id = "12345678-0000-4000-8000-000000000000", data = byteArrayOf(5), filename = "p.jpg", mimeType = "image/jpeg")
        val older = full.copy(id = "ABCDEF12-0000-4000-8000-000000000001", content = "Words", attachments = listOf(picture))
        val newer = older.copy(id = "ABCDEF12-0000-4000-8000-000000000002")
        hub.docs[older.id] = Document().also { DraftDocs.write(it, older, now = 1000) }
        hub.docs[newer.id] = Document().also { DraftDocs.write(it, newer, now = 2000) }
        val tablet = device(hub)
        // Only the copy that goes has the picture's bytes here.
        val here = tablet.sync(emptyList(), now = 3000).saved.map { d -> if (d.id == newer.id) d.copy(attachments = listOf(picture)) else d }
        val changes = tablet.sync(here, now = 4000)
        assertEquals(listOf(newer.id), changes.removed)
        assertEquals(listOf(5.toByte()), changes.saved.single { it.id == older.id }.attachments.single().data.toList())
    }

    @Test fun aRoundSkipsDraftsUnchangedHereAndOnTheHub() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val drafts = (1..3).map { full.copy(id = "${it}A1B2C3D-0000-4000-8000-00000000000$it", content = "Draft $it", attachments = emptyList()) }
        phone.sync(drafts)
        phone.sync(drafts)
        // Nothing changed: the round only lists the hub.
        hub.requests.clear()
        assertEquals(DraftHubSync.Changes(emptyList(), emptyList()), phone.sync(drafts))
        assertEquals(listOf("GET /v1/drafts"), hub.requests)
        // Another device's change still comes in.
        val tablet = device(hub)
        val there = tablet.sync(emptyList()).saved.single { it.id == drafts[0].id }
        tablet.sync(listOf(there.copy(content = "Changed elsewhere")))
        assertEquals("Changed elsewhere", phone.sync(drafts).saved.single().content)
    }

    @Test fun deletionsReachEveryDeviceUnlessChangedSince() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val tablet = device(hub)
        phone.sync(listOf(full))
        val copy = tablet.sync(emptyList()).saved.single()

        phone.deleted(full.id)
        phone.sync(emptyList())
        assertTrue(DraftDocs.isDeleted(hub.docs.getValue(full.id)))
        assertEquals(listOf(full.id), tablet.sync(listOf(copy)).removed)

        // A deleted draft that was changed on another device in the meantime comes back everywhere.
        val other = full.copy(id = "0A1B2C3D-0000-4000-8000-000000000002")
        phone.sync(listOf(other))
        val otherOnTablet = tablet.sync(emptyList()).saved.single()
        phone.deleted(other.id)
        phone.sync(emptyList())
        val kept = tablet.sync(listOf(otherOnTablet.copy(content = "Still writing"))).saved
        assertTrue(kept.isEmpty() || kept.single().content == "Still writing")
        assertFalse(DraftDocs.isDeleted(hub.docs.getValue(other.id)))
        assertEquals("Still writing", phone.sync(emptyList()).saved.single().content)
    }

    @Test fun aPostedDraftStaysGoneWhenADeviceThatHadntHeardChangedIt() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val tablet = device(hub)
        phone.sync(listOf(full))
        val copy = tablet.sync(emptyList()).saved.single()

        // Posted on the phone; the tablet opens the draft and types before it hears.
        phone.deleted(full.id, posted = true)
        phone.sync(emptyList())
        assertTrue(hub.requests.contains("DELETE /v1/drafts/${full.id}"))
        assertTrue(DraftDocs.isPosted(hub.docs.getValue(full.id)))
        assertNull(tablet.open(copy.copy(content = "Still writing")))
        val round = tablet.sync(listOf(copy.copy(content = "Still writing")))
        assertEquals(listOf(full.id), round.removed)
        assertTrue(round.saved.isEmpty())
        // The hub keeps what the tablet typed in its history, and the draft deleted.
        val doc = hub.docs.getValue(full.id)
        assertTrue(DraftDocs.isDeleted(doc))
        assertEquals("Still writing", DraftDocs.read(doc, full.id)!!.content)
        // The phone doesn't get it back.
        assertEquals(DraftHubSync.Changes(emptyList(), emptyList()), phone.sync(emptyList()))
    }

    @Test fun writingIntoAPostedDraftDoesntBringItBack() {
        val doc = Document()
        DraftDocs.write(doc, full)
        DraftDocs.post(doc)
        assertTrue(DraftDocs.write(doc, full.copy(content = "More")))
        assertTrue(DraftDocs.isDeleted(doc))
        DraftDocs.revive(doc)
        assertTrue(DraftDocs.isDeleted(doc))
        // A plain delete still comes back when the draft changes.
        val other = Document()
        DraftDocs.write(other, full)
        DraftDocs.delete(other)
        DraftDocs.write(other, full.copy(content = "More"))
        assertFalse(DraftDocs.isDeleted(other))
    }

    @Test fun aDraftKeptAfterAnotherDeviceDeletedItKeepsThatDevicesLastEdits() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val tablet = device(hub)
        phone.sync(listOf(full))
        val copy = tablet.sync(emptyList()).saved.single()
        // The phone adds a paragraph, then deletes the draft.
        phone.sync(listOf(full.copy(content = full.content + "\n\nDay three")))
        phone.deleted(full.id)
        phone.sync(emptyList())
        // The tablet, behind, had changed only the title.
        tablet.sync(listOf(copy.copy(title = "Trip notes, final")))
        val kept = DraftDocs.read(hub.docs.getValue(full.id), full.id)!!
        assertFalse(DraftDocs.isDeleted(hub.docs.getValue(full.id)))
        assertEquals("Trip notes, final", kept.title)
        assertEquals(full.content + "\n\nDay three", kept.content)
    }

    @Test fun aCopyThatIsBehindNeverUndoesOtherDevicesEdits() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val tablet = device(hub)
        val draft = full.copy(content = "One")
        phone.sync(listOf(draft))
        val onTablet = tablet.sync(emptyList()).saved.single()
        tablet.sync(listOf(onTablet.copy(content = "One two")))

        // The phone's copy changed while the round ran, so the app turns the merged draft away...
        val refused = phone.sync(listOf(draft)) { false }
        assertTrue(refused.saved.isEmpty())
        // ...and the next round, still with the old copy, merges again instead of undoing "two".
        val merged = phone.sync(listOf(draft.copy(content = "Zero. One"))).saved.single()
        assertEquals("Zero. One two", merged.content)
        assertEquals("Zero. One two", DraftDocs.read(hub.docs.getValue(draft.id), draft.id)!!.content)
    }

    @Test fun draftsMergedBeforeAFailureAreKept() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val tablet = device(hub)
        val first = full.copy(content = "First")
        // Another file's draft: ids that start alike would be copies of one file.
        val second = full.copy(id = "1A1B2C3D-0000-4000-8000-000000000002", content = "Second")
        phone.sync(listOf(first, second))
        val copies = tablet.sync(emptyList()).saved.associateBy { it.id }
        tablet.sync(listOf(copies.getValue(first.id).copy(content = "First, edited"), copies.getValue(second.id)))

        hub.failing = second.id
        val applied = mutableListOf<Draft>()
        assertFails<OtsoException> { blocking { phone.sync(listOf(first, second.copy(content = "Second, edited"))) { applied += (it as DraftHubSync.Change.Save).draft; true } } }
        assertEquals("First, edited", applied.single().content)

        hub.failing = null
        phone.sync(listOf(applied.single(), second.copy(content = "Second, edited")))
        assertEquals("First, edited", DraftDocs.read(hub.docs.getValue(first.id), first.id)!!.content)
        assertEquals("Second, edited", DraftDocs.read(hub.docs.getValue(second.id), second.id)!!.content)
    }

    @Test fun openingADraftBringsInWhatOtherDevicesWrote() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        val tablet = device(hub)
        phone.sync(listOf(full.copy(content = "Start")))
        val onTablet = tablet.sync(emptyList()).saved.single()
        tablet.sync(listOf(onTablet.copy(content = "Start, from the tablet")))
        // The tablet's change reached the phone's document, but not yet its copy of the draft.
        phone.sync(listOf(full.copy(content = "Start"))) { false }
        val opened = phone.open(full.copy(content = "Typed: Start"))
        assertEquals("Typed: Start, from the tablet", opened?.content)
    }

    @Test fun aDraftClearedInTheComposerIsOnlyDeletedOnceClosed() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        phone.sync(listOf(full))
        val live = phone.document(full.id)
        phone.deleted(full.id)
        phone.sync(emptyList(), open = full.id)
        assertFalse(DraftDocs.isDeleted(hub.docs.getValue(full.id)))
        assertEquals(full.title, DraftDocs.read(live, full.id)!!.title) // still usable
        phone.sync(emptyList())
        assertTrue(DraftDocs.isDeleted(hub.docs.getValue(full.id)))
    }

    @Test fun anEditSurvivesAFailedPushAndARestart() = blocking {
        val hub = FakeHub()
        val folder = Files.createTempDirectory("docs").toFile()
        fun phone() = DraftHubSync(DraftHub("https://hub.example", { "t" }, hub), FileDraftDocStore(folder))
        phone().sync(listOf(full.copy(content = "Hello")))
        hub.failing = full.id
        assertFails<OtsoException> { blocking { phone().sync(listOf(full.copy(content = "Hello world"))) } }
        hub.failing = null
        // A new instance, as after the app restarts, with the edit still in the saved draft.
        phone().sync(listOf(full.copy(content = "Hello world")))
        assertEquals("Hello world", DraftDocs.read(hub.docs.getValue(full.id), full.id)!!.content)
    }

    @Test fun theComposerNeverUndoesChangesThatReachedItsDocumentAnotherWay() {
        val doc = Document()
        DraftDocs.write(doc, full.copy(content = "Hello"))
        val live = LiveDraft(full.id, doc) {}
        // A background round merges another device's edit into the same document.
        val other = doc.fork()
        DraftDocs.write(other, full.copy(content = "Hello there"))
        doc.merge(other)
        // The composer still shows "Hello", and the person types.
        val shown = live.edit(full.copy(content = "Oh, Hello"))
        assertEquals("Oh, Hello there", shown?.content)
        assertEquals("Oh, Hello there", DraftDocs.read(doc, full.id)!!.content)
        // A snapshot holds exactly what the composer saved.
        assertEquals("Oh, Hello there", DraftDocs.read(Document.load(live.snapshot(shown!!)), full.id)!!.content)
    }

    @Test fun anUntouchedOpenComposerKeepsAnotherDevicesDeletion() {
        val doc = Document()
        DraftDocs.write(doc, full.copy(content = "Hello"))
        val live = LiveDraft(full.id, doc) {}
        // Another device publishes it, and the deletion reaches this document.
        val other = doc.fork()
        DraftDocs.delete(other)
        doc.merge(other)
        // The composer shows what arrived and saves it unchanged, as it does on its own.
        val shown = live.edit(full.copy(content = "Hello")) ?: full.copy(content = "Hello")
        live.edit(shown)
        assertTrue(DraftDocs.isDeleted(doc))
        assertTrue(DraftDocs.isDeleted(Document.load(live.snapshot(shown))))
        // Typing something new brings it back.
        live.edit(shown.copy(content = "Hello again"))
        assertFalse(DraftDocs.isDeleted(doc))
    }

    @Test fun importingADraftKeepsTheDocumentAComposerAlreadyShares() = blocking {
        val hub = FakeHub()
        device(hub).sync(listOf(full))
        val tablet = device(hub)
        // A composer on the tablet opened this draft just after the round looked at what was open.
        val shared = tablet.document(full.id)
        val live = LiveDraft(full.id, shared) {}
        tablet.sync(emptyList())
        assertTrue(shared === tablet.document(full.id))
        assertEquals(full.content, DraftDocs.read(shared, full.id)!!.content)
        // The composer's session still works on it.
        live.connected()
        live.close()
    }

    @Test fun cursorsFollowTheTextAsItChanges() {
        val doc = Document()
        DraftDocs.write(doc, full.copy(content = "Hello world"))
        val phone = LiveDraft(full.id, doc) {}
        val tablet = LiveDraft(full.id, doc.fork()) {}
        // The phone's caret is before "world".
        val frame = phone.presence("Palma", 6)!!
        assertNull("an unmoved caret sends nothing", phone.presence("Palma", 6))
        // The hub adds the socket's peer and relays it.
        val relayed = frame.dropLast(1) + ",\"peer\":\"p1\"}"
        assertTrue(tablet.heard(relayed))
        assertEquals(listOf(LiveDraft.OtherCursor("p1", "Palma", 6)), tablet.cursors())
        // Text typed before the caret moves it along with "world".
        tablet.edit(full.copy(content = "Oh, Hello world"))
        assertEquals(10, tablet.cursors().single().offset)
        // Gone, it's dropped; other text frames are ignored.
        assertFalse(tablet.heard("""{"type":"chat"}"""))
        assertTrue(tablet.heard("""{"type":"presence","peer":"p1","gone":true}"""))
        assertTrue(tablet.cursors().isEmpty())
    }

    @Test fun aDeadSocketsCaretIsNotAnotherDevice() {
        val doc = Document()
        DraftDocs.write(doc, full.copy(content = "Hello world"))
        val live = LiveDraft(full.id, doc) {}
        val twin = LiveDraft(full.id, doc.fork()) {}
        val ghost = live.presence("Pixel", 6)!!.dropLast(1) + ",\"peer\":\"old\"}"
        live.forgetCursors()
        assertFalse("the hub still shows where this device was", live.heard(ghost))
        assertTrue(live.cursors().isEmpty())
        assertTrue("another device of the same name shows", live.heard(twin.presence("Pixel", 2)!!.dropLast(1) + ",\"peer\":\"twin\"}"))
        assertEquals(listOf(LiveDraft.OtherCursor("twin", "Pixel", 2)), live.cursors())
    }

    @Test fun aCaretAtTheEndGoesAsAnIndex() {
        val doc = Document()
        DraftDocs.write(doc, full.copy(content = "Hi 👋"))
        val live = LiveDraft(full.id, doc) {}
        val frame = parseJson(live.presence("Pixel", 5)!!).obj!!
        assertNull("no character to hold on to at the end", frame["cursor"])
        assertEquals("counted in code points", 4.0, frame["index"].num!!, 0.0)
        assertTrue(live.heard("""{"type":"presence","peer":"x","name":"iPhone","index":4}"""))
        assertEquals(5, live.cursors().single().offset)
        live.forgetCursors()
        assertTrue(live.cursors().isEmpty())
        assertNotNull("a new socket hears it again", live.presence("Pixel", 5))
    }

    @Test fun theOpenDraftIsLeftToTheLiveSession() = blocking {
        val hub = FakeHub()
        val phone = device(hub)
        phone.sync(listOf(full), open = full.id)
        assertTrue(hub.docs.isEmpty())
    }

    @Test fun refusedTokenAsksToSignIn() = blocking {
        val hub = FakeHub()
        assertFails<DraftHubSignIn> { blocking { device(hub, token = "old").sync(listOf(full)) } }
        Unit
    }

    @Test fun liveSessionsSeeEachOthersTyping() {
        // The hub's side: one document, a sync state per socket, relaying as the Durable Object does.
        val room = Document()
        val states = mutableMapOf<String, SyncState>()
        val sessions = mutableMapOf<String, LiveDraft>()
        val latest = mutableMapOf<String, Draft?>()
        fun relay(from: String) {
            for ((peer, state) in states) {
                while (true) {
                    val message = room.generateSyncMessage(state).orElse(null) ?: break
                    latest[peer] = sessions.getValue(peer).receive(message, latest[peer]) ?: latest[peer]
                }
            }
        }
        fun connect(name: String, doc: Document) {
            states[name] = SyncState()
            sessions[name] = LiveDraft(full.id, doc) { message -> room.receiveSyncMessage(states.getValue(name), message); relay(name) }
            sessions.getValue(name).connected()
            relay(name)
        }
        val phoneDoc = Document()
        DraftDocs.write(phoneDoc, full.copy(content = "Dictated"))
        connect("phone", phoneDoc)
        connect("tablet", Document())
        assertEquals("Dictated", latest["tablet"]?.content)

        sessions.getValue("tablet").edit(latest.getValue("tablet")!!.copy(content = "Typed. Dictated"))
        assertEquals("Typed. Dictated", latest["phone"]?.content)
        sessions.getValue("phone").edit(latest.getValue("phone")!!.copy(content = "Typed. Dictated more"))
        assertEquals("Typed. Dictated more", latest["tablet"]?.content)
        assertTrue(sessions.getValue("phone").inSync)
    }
}
