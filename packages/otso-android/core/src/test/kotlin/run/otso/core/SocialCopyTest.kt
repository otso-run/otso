package run.otso.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.automerge.Document
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Ported from OtsoKit's SocialCopyTests, SocialTextTests and SyndicationThreadTests. */
class SocialCopyTest {
    private val bluesky = "https://example.com/syndication/bluesky"
    private val mastodon = "https://example.com/syndication/mastodon"

    private fun support(): ThreadSupport = ServerConfig.parse(parseJson(
        """{"syndication-thread":{"property":"syndication-thread","max-posts":20,"limits":{"bluesky":{"characters":300},"mastodon":{"characters":1000}},"target-properties":{"$bluesky":"syndication-thread-bluesky","$mastodon":"syndication-thread-mastodon"},"link-placeholder":"{link}"}}"""
    )).thread!!

    private fun strings(e: Any?) = (e as? JsonArray)?.map { (it as JsonPrimitive).content }
    private fun props(d: Draft, thread: ThreadSupport? = support()) = Payload.create(d, thread = thread)["properties"] as JsonObject

    @Test fun readsThreadSupportFromConfig() {
        val config = ServerConfig.parse(parseJson(
            """{"syndicate-to":[{"uid":"$bluesky","name":"Bluesky","service":{"name":"Bluesky"},"user":{"url":"https://bsky.app/profile/me.example"}}],"syndication-thread":{"max-posts":20,"max-photos-per-post":4,"limits":{"bluesky":{"characters":300,"link-length":"actual"},"mastodon":{"characters":500,"link-length":23}}}}"""
        ))
        val support = config.thread!!
        assertEquals(20, support.maxPosts)
        assertEquals(300, support.limit(SocialService.BLUESKY))
        assertEquals(500, support.limit(SocialService.MASTODON))
        assertEquals("Bluesky", config.targets[0].service)
        assertEquals("https://bsky.app/profile/me.example", config.targets[0].user)
        assertNull(ServerConfig.parse(parseJson("""{"syndicate-to":[]}""")).thread)
    }

    @Test fun readsTargetPropertiesAndTheInstanceLimit() {
        val support = support()
        assertEquals("syndication-thread-bluesky", support.targetProperties[bluesky])
        assertEquals("{link}", support.linkPlaceholder)
        assertEquals(1000, support.limit(SocialService.MASTODON))
        assertTrue(support.separates(listOf(bluesky, mastodon)))
        assertFalse(support.separates(listOf(bluesky, "https://example.com/syndication/other")))
        assertFalse(ThreadSupport().separates(listOf(bluesky)))
    }

    @Test fun anEmptyCopyLeavesTheTextToTheServer() {
        val d = Draft(kind = PostKind.NOTE, content = "Hello", syndication = listOf(bluesky), socialCopy = SocialCopy(shared = listOf("", "  ")))
        val p = props(d)
        assertNull(p["syndication-thread"])
        assertNull(p["syndication-thread-bluesky"])
    }

    @Test fun sharedTextGoesToEveryNetworkWithTheLinkBack() {
        val d = Draft(kind = PostKind.NOTE, content = "Hello", syndication = listOf(bluesky, mastodon), socialCopy = SocialCopy(shared = listOf("One ", "Two")))
        assertEquals(listOf("One", "Two\n\n{link}"), strings(props(d)["syndication-thread"]))
        // Without the link back, and to a server that doesn't fill one in, the text goes as written.
        assertEquals(listOf("One", "Two"), strings(props(d.copy(socialCopy = d.socialCopy!!.copy(linkBack = false)))["syndication-thread"]))
        assertEquals(listOf("One", "Two"), strings(props(d, ThreadSupport())["syndication-thread"]))
        // A server without thread support gets only the targets.
        assertNull(props(d, null)["syndication-thread"])
    }

    @Test fun eachNetworkGetsItsOwnTextOrTheDefault() {
        val copy = SocialCopy(separate = true, targets = mapOf(bluesky to listOf("Short"), mastodon to listOf("")), linkBack = false)
        val d = Draft(kind = PostKind.NOTE, content = "Hello", syndication = listOf(bluesky, mastodon), socialCopy = copy)
        val p = props(d)
        assertEquals(listOf("Short"), strings(p["syndication-thread-bluesky"]))
        assertNull(p["syndication-thread-mastodon"])
        assertNull(p["syndication-thread"])
        // A network that isn't chosen sends nothing.
        assertNull(props(d.copy(syndication = listOf(mastodon)))["syndication-thread-bluesky"])
    }

    @Test fun anEmptyPostInsideAThreadIsRefused() {
        val d = Draft(kind = PostKind.NOTE, content = "Hello", syndication = listOf(bluesky), socialCopy = SocialCopy(shared = listOf("One", "", "Three")))
        assertTrue(runCatching { props(d) }.exceptionOrNull() is OtsoException)
    }

    @Test fun oldDraftsWithoutSocialTextStillDecode() {
        val json = Json { ignoreUnknownKeys = true }
        val text = json.encodeToString(Draft.serializer(), Draft(kind = PostKind.NOTE, content = "x")).replace(Regex(",?\"socialCopy\":null"), "")
        assertNull(json.decodeFromString(Draft.serializer(), text).socialCopy)
        // A fixed time: a default one is left out of the JSON and read back as a new "now".
        val written = Draft(kind = PostKind.NOTE, socialCopy = SocialCopy(shared = listOf("Hi")), modified = 1)
        assertEquals(written, json.decodeFromString(Draft.serializer(), json.encodeToString(Draft.serializer(), written)))
    }

    @Test fun countsAsEachNetworkDoes() {
        val text = "Hi 👋🏽 @alice@example.social https://example.com/a/very/long/path/that/goes/on"
        assertEquals(SocialText.graphemes(text), SocialText.count(text, SocialService.BLUESKY))
        assertEquals(SocialText.graphemes("Hi 👋🏽 @alice ") + 23, SocialText.count(text, SocialService.MASTODON))
        assertEquals(1, SocialText.count("👋🏽", SocialService.BLUESKY))
    }

    @Test fun countsTheLinkBackOnTheLastPost() {
        val link = SocialText.likelyLink("https://example.com/")
        assertTrue(link.startsWith("https://example.com/2026/"))
        assertEquals(4 + link.length, SocialText.count("Hi", SocialService.BLUESKY, link))
        // Mastodon counts any link as 23.
        assertEquals(4 + 23, SocialText.count("Hi", SocialService.MASTODON, link))
        assertEquals(2, SocialText.count(" Hi ", SocialService.BLUESKY, null))
        assertEquals(5 + 2 + 23, SocialText.defaultCount("", "Hello", link, SocialService.MASTODON))
    }

    @Test fun recognisesNetworks() {
        assertEquals(SocialService.BLUESKY, SocialService.of(SyndicationTarget(bluesky, "Bluesky")))
        assertEquals(SocialService.MASTODON, SocialService.of(SyndicationTarget(mastodon, "Mastodon")))
        assertEquals(SocialService.MASTODON, SocialService.of(SyndicationTarget("https://hachyderm.io/@me", "@me")))
        assertEquals(SocialService.BLUESKY, SocialService.of(SyndicationTarget("x", "Me", user = "https://bsky.app/profile/me.example")))
        assertNull(SocialService.of(SyndicationTarget("https://www.flickr.com/", "Flickr")))
    }

    @Test fun summaryCountsTheSiteTextOrTheLongestWrittenPost() {
        val targets = listOf(SyndicationTarget(bluesky, "Bluesky"), SyndicationTarget(mastodon, "Mastodon"), SyndicationTarget("flickr", "Flickr"))
        val counter = SocialCounter(support(), "https://e.com/p")
        val d = Draft(kind = PostKind.NOTE, content = "Hello", syndication = listOf(bluesky, mastodon, "flickr"))
        val chosen = SocialDestination.chosen(d.syndication, targets)
        assertEquals(listOf(bluesky, mastodon), chosen.map { it.uid })
        assertEquals((5 + 2 + 15) to 300, counter.summary(d, chosen[0]))
        val written = d.copy(socialCopy = SocialCopy(shared = listOf("One two three", "Four")))
        // The longest post; the last one counts the link back.
        assertEquals((4 + 2 + 15) to 300, counter.summary(written, chosen[0]))
        assertEquals(13 to 300, counter.summary(written.copy(socialCopy = written.socialCopy!!.copy(linkBack = false)), chosen[0]))
        assertEquals(listOf("Hello"), counter.split("Hello", linking = true, list = chosen))
    }

    @Test fun splitsAtParagraphsThenSentencesThenWords() {
        val fits = { s: String -> s.length <= 40 }
        assertEquals(listOf("Short one.\n\nShort two."), ThreadSplitter.split("Short one.\n\nShort two.", fits = fits))
        assertEquals(listOf("First paragraph is here.", "Second paragraph is here too."), ThreadSplitter.split("First paragraph is here.\n\nSecond paragraph is here too.", fits = fits))
        assertEquals(listOf("One sentence that is long.", "Another sentence that is long."), ThreadSplitter.split("One sentence that is long. Another sentence that is long.", fits = fits))
        val words = ThreadSplitter.split("word ".repeat(30), fits = fits)
        assertTrue(words.all(fits))
        assertEquals(30, words.joinToString(" ").split(" ").size)
        assertTrue(ThreadSplitter.split("x".repeat(100), fits = fits).all(fits))
    }

    @Test fun linkEndsTheLastPostOrStandsAlone() {
        val fits = { s: String -> s.length <= 40 }
        assertEquals(listOf("Hello\n\nhttps://e.com/p"), ThreadSplitter.split("Hello", "https://e.com/p", fits))
        assertEquals(listOf("A sentence of exactly forty characters!!", "https://e.com/p"), ThreadSplitter.split("A sentence of exactly forty characters!!", "https://e.com/p", fits))
    }

    @Test fun splittingKeepsRoomForTheLink() {
        val link = "https://e.com/p"
        val fits = { s: String -> s.length <= 50 }
        assertEquals(listOf("Hello"), ThreadSplitter.splitReserving("Hello", reservingLink = link, fits = fits))
        assertEquals(listOf("First paragraph is here.", "Second paragraph is right here."),
            ThreadSplitter.splitReserving("First paragraph is here.\n\nSecond paragraph is right here.", reservingLink = link, fits = fits))
        val tight = { s: String -> s.length <= 40 }
        val posts = ThreadSplitter.splitReserving("a".repeat(40), reservingLink = link, fits = tight)
        assertEquals("a".repeat(40), posts.joinToString(""))
        assertTrue(posts.dropLast(1).all(tight))
        assertTrue(tight(posts.last() + "\n\n" + link))
    }

    @Test fun socialTextTravelsThroughTheHubDocument() {
        val copy = SocialCopy(separate = true, targets = mapOf(bluesky to listOf("One", "Two")), linkBack = false)
        val draft = Draft(id = "0A1B2C3D-0000-4000-8000-000000000001", kind = PostKind.NOTE, content = "Hi", socialCopy = copy, modified = 1000)
        val doc = Document()
        DraftDocs.write(doc, draft, now = 1000)
        assertEquals(copy, DraftDocs.read(doc, draft.id)!!.socialCopy)
        assertEquals(JsonPrimitive(false), (DraftDocs.meta(draft)["social-copy"] as JsonObject)["link-back"])
        // Clearing it reaches other devices: the document says {} and a device's own copy goes.
        DraftDocs.write(doc, draft.copy(socialCopy = null), now = 2000)
        assertEquals(JsonObject(emptyMap()), DraftDocs.meta(draft.copy(socialCopy = null))["social-copy"])
        assertNull(DraftDocs.read(doc, draft.id, draft)!!.socialCopy)
    }

    @Test fun aDocumentFromADeviceThatDoesntKnowSocialTextKeepsTheLocalCopy() {
        val local = Draft(id = "0A1B2C3D-0000-4000-8000-000000000002", kind = PostKind.NOTE, content = "Hi", socialCopy = SocialCopy(shared = listOf("Mine")))
        val doc = Document()
        DraftDocs.write(doc, local.copy(socialCopy = null))
        assertEquals(local.socialCopy, DraftDocs.read(doc, local.id, local)!!.socialCopy)
    }

    @Test fun aDraftWithoutSocialTextIsntChangedByReadingIt() {
        val draft = Draft(id = "0A1B2C3D-0000-4000-8000-000000000003", kind = PostKind.NOTE, content = "Hi", socialCopy = SocialCopy(shared = listOf("Mine")))
        val doc = Document()
        DraftDocs.write(doc, draft)
        // Obsidian takes an empty social-copy out of the draft. Putting it back would be an edit nobody made, and an
        // edit brings back a draft deleted elsewhere.
        doc.startTransaction().use { tx ->
            val meta = (tx.get(org.automerge.ObjectId.ROOT, "meta").get() as org.automerge.AmValue.Map).id
            tx.delete(meta, "social-copy"); tx.commit()
        }
        DraftDocs.delete(doc)
        assertFalse(DraftDocs.write(doc, DraftDocs.read(doc, draft.id)!!))
        assertTrue(DraftDocs.isDeleted(doc))
    }

    @Test fun socialTextAloneChangesTheMirrorDigest() {
        val mirror = DraftMirror(repository = "me/drafts", folder = "drafts")
        val d = Draft(kind = PostKind.NOTE, content = "Hi")
        assertNotEquals(mirror.digest(d), mirror.digest(d.copy(socialCopy = SocialCopy(shared = listOf("Mine")))))
        assertEquals(mirror.digest(d), mirror.digest(d.copy(socialCopy = null)))
    }
}
