package run.otso.lightphone

import org.automerge.AmValue
import org.automerge.Document
import org.automerge.ObjectId
import org.automerge.ObjectType
import run.otso.core.ContentFormat
import run.otso.core.DraftDocs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class DraftTextTest {
    private val id = "0F8C2B7A-1234-4C55-9ABC-0123456789AB"

    @Test
    fun newDraftHasTheHubsShape() {
        val doc = Document()
        DraftText.create(doc, id, now = 1_000)
        DraftText.setBody(doc, "Hello", now = 2_000)
        val summary = DraftText.summary(doc, id)!!
        assertEquals("Hello", summary.body)
        assertEquals("article", summary.kind)
        assertEquals(2_000, summary.modified)
        assertEquals("Hello", summary.heading)
        assertTrue(doc.get(ObjectId.ROOT, "meta").get() is AmValue.Map)
    }

    @Test
    fun newDraftsTakeTheTypeChosen() {
        val doc = Document()
        DraftText.create(doc, id, ContentFormat.PLAIN, "photo")
        assertEquals("photo", DraftText.summary(doc, id)!!.kind)
        assertEquals(ContentFormat.PLAIN, DraftDocs.read(doc, id)!!.format)
        // An article has no plain text, so it starts as Markdown.
        val article = Document()
        DraftText.create(article, id, ContentFormat.PLAIN, "article")
        assertEquals(ContentFormat.MARKDOWN, DraftDocs.read(article, id)!!.format)
    }

    @Test
    fun theListKnowsADraftsTagsAndPlace() {
        val doc = Document()
        DraftText.create(doc, id, now = 1_000)
        assertEquals(emptyList(), DraftText.summary(doc, id)!!.tags)
        DraftText.setMeta(doc, "tags", listOf("web", " slow travel "), now = 2_000)
        assertEquals(listOf("web", "slow travel"), DraftText.summary(doc, id)!!.tags)
        // A draft that was never moved sits where it was made, not where it last changed.
        assertEquals(1_000.0, DraftText.summary(doc, id)!!.position)
        assertFalse(DraftDocs.isPlaced(doc))
        DraftDocs.place(doc, 5_000.5)
        assertEquals(5_000.5, DraftText.summary(doc, id)!!.position)
        assertEquals(2_000, DraftText.summary(doc, id)!!.modified)
        assertTrue(DraftDocs.isPlaced(doc))
    }

    @Test
    fun typingOnTwoDevicesMerges() {
        val phone = Document()
        DraftText.create(phone, id)
        DraftText.setBody(phone, "The quick fox")
        val other = phone.fork()
        DraftText.setBody(phone, "The quick brown fox")
        DraftText.setBody(other, "The quick fox jumps")
        phone.merge(other)
        assertEquals("The quick brown fox jumps", DraftText.body(phone))
    }

    @Test
    fun editsLeaveOtherAppsFieldsAlone() {
        val doc = Document()
        DraftText.create(doc, id)
        doc.startTransaction().use { tx ->
            val meta = (tx.get(ObjectId.ROOT, "meta").get() as AmValue.Map).id
            val tags = tx.set(meta, "tags", ObjectType.LIST)
            tx.insert(tags, 0, "travel")
            tx.set(meta, "social-copy", ObjectType.MAP)
            tx.commit()
        }
        DraftText.setTitle(doc, "Trip")
        DraftText.setBody(doc, "Notes")
        val meta = (doc.get(ObjectId.ROOT, "meta").get() as AmValue.Map).id
        assertTrue(doc.get(meta, "tags").isPresent)
        assertTrue(doc.get(meta, "social-copy").isPresent)
        assertEquals("Trip", DraftText.summary(doc, id)!!.heading)
    }

    @Test
    fun noChangeWritesNothing() {
        val doc = Document()
        DraftText.create(doc, id)
        DraftText.setBody(doc, "Same")
        val heads = doc.heads.size
        assertFalse(DraftText.setBody(doc, "Same"))
        assertEquals(heads, doc.heads.size)
    }

    @Test
    fun emojiSplicesByCodePoint() {
        val doc = Document()
        DraftText.create(doc, id)
        DraftText.setBody(doc, "a😀b")
        DraftText.setBody(doc, "a😀xb")
        assertEquals("a😀xb", DraftText.body(doc))
    }

    @Test
    fun typingRevivesADeletedDraft() {
        val doc = Document()
        DraftText.create(doc, id)
        DraftText.setBody(doc, "x")
        doc.startTransaction().use { tx -> tx.set(ObjectId.ROOT, "deleted", true); tx.commit() }
        assertNull(DraftText.summary(doc, id))
        DraftText.setBody(doc, "xy")
        assertEquals("xy", DraftText.summary(doc, id)!!.body)
    }

    @Test
    fun cursorsFollowTheirCharacterAcrossDevices() {
        val phone = Document()
        DraftText.create(phone, id)
        DraftText.setBody(phone, "Hi 👋 there")
        val (cursor, index) = DraftText.cursorAt(phone, 6) // before "there", after the emoji's two chars
        assertEquals(5, index)
        val other = phone.fork()
        DraftText.setBody(other, "Oh, Hi 👋 there")
        assertEquals(10, DraftText.offsetOf(other, cursor, index))
        // The end of the text goes as a position alone.
        val (end, at) = DraftText.cursorAt(phone, DraftText.body(phone).length)
        assertNull(end)
        assertEquals(DraftText.body(phone).length, DraftText.offsetOf(phone, null, at))
    }

    @Test
    fun postSettingsAreWrittenOneKeyAtATimeAndReadByTheOtherApps() {
        val doc = Document()
        DraftText.create(doc, id)
        DraftText.setBody(doc, "Hello")
        DraftText.setMeta(doc, "tags", listOf(" indieweb", "", "notes "))
        DraftText.setMeta(doc, "slug", "hello")
        DraftText.setMeta(doc, "syndicate-to", listOf("https://bsky.app/profile/example.com"))
        // Another device's setting, which the phone never writes.
        val other = doc.fork()
        other.startTransaction().use { tx ->
            val meta = (tx.get(ObjectId.ROOT, "meta").get() as AmValue.Map).id
            tx.set(meta, "social-copy", ObjectType.MAP)
            tx.commit()
        }
        doc.merge(other)
        DraftText.setMeta(doc, "slug", "")
        val draft = run.otso.core.DraftDocs.read(doc, id)!!
        assertEquals("indieweb, notes", draft.tags)
        assertEquals("", draft.slug)
        assertEquals(listOf("https://bsky.app/profile/example.com"), draft.syndication)
        val meta = (doc.get(ObjectId.ROOT, "meta").get() as AmValue.Map).id
        assertTrue(doc.get(meta, "social-copy").get() is AmValue.Map)
        val heads = doc.heads.toList()
        DraftText.setMeta(doc, "tags", listOf("indieweb", "notes"))
        assertEquals(heads, doc.heads.toList())
    }

    @Test
    fun socialTextIsKeptAsTheOtherAppsReadIt() {
        val doc = Document()
        DraftText.create(doc, id)
        DraftText.setBody(doc, "Hello")
        val copy = run.otso.core.SocialCopy(shared = listOf("One", "Two"), linkBack = false)
        DraftText.setSocialCopy(doc, copy)
        assertEquals(copy, run.otso.core.DraftDocs.read(doc, id)!!.socialCopy)
        DraftText.setSocialCopy(doc, run.otso.core.SocialCopy(separate = true))
        assertNull(run.otso.core.DraftDocs.read(doc, id)!!.socialCopy)
        val meta = (doc.get(ObjectId.ROOT, "meta").get() as AmValue.Map).id
        assertTrue(doc.get(meta, "social-copy").get() is AmValue.Map)
    }

    @Test
    fun newDraftsAreMarkdownAndTheFormatCanChange() {
        val doc = Document()
        DraftText.create(doc, id)
        DraftText.setBody(doc, "# Hi")
        assertEquals(run.otso.core.ContentFormat.MARKDOWN, run.otso.core.DraftDocs.read(doc, id)!!.format)
        DraftText.setFormat(doc, run.otso.core.ContentFormat.PLAIN)
        val plain = run.otso.core.DraftDocs.read(doc, id)!!
        assertEquals(run.otso.core.ContentFormat.PLAIN, plain.format)
        assertTrue(plain.fields.isEmpty())
        DraftText.setFormat(doc, run.otso.core.ContentFormat.HTML)
        assertTrue(run.otso.core.DraftDocs.read(doc, id)!!.isHTML)
        DraftText.setFormat(doc, run.otso.core.ContentFormat.MARKDOWN)
        val back = run.otso.core.DraftDocs.read(doc, id)!!
        assertEquals(run.otso.core.ContentFormat.MARKDOWN, back.format)
        assertFalse(back.isHTML)
        // A plain-text draft made where that's the setting stays plain.
        val other = Document()
        DraftText.create(other, id, run.otso.core.ContentFormat.PLAIN, "note")
        DraftText.setBody(other, "x")
        assertEquals(run.otso.core.ContentFormat.PLAIN, run.otso.core.DraftDocs.read(other, id)!!.format)
    }
}
