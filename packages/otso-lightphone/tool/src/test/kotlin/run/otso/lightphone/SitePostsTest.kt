package run.otso.lightphone

import kotlinx.coroutines.runBlocking
import org.automerge.Document
import run.otso.core.Draft
import run.otso.core.DraftDocs
import run.otso.core.HttpResponse
import run.otso.core.MicropubClient
import run.otso.core.Payload
import run.otso.core.Post
import run.otso.core.PostKind
import run.otso.core.Transport
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SitePostsTest {
    private val folder: File = Files.createTempDirectory("posts").toFile()
    private val site = "https://example.com"

    /** A site that lists [posts] (path to text, newest first), two to a page. */
    private class Site(var posts: List<Pair<String, String>>) {
        val asked = mutableListOf<String>()
        val transport = Transport { request ->
            asked += request.url
            val from = Regex("after=(\\d+)").find(request.url)?.groupValues?.get(1)?.toInt() ?: 0
            val page = posts.drop(from).take(2).mapIndexed { i, (path, text) ->
                val day = 28 - from - i
                """{"type":["h-entry"],"properties":{"url":["https://example.com/$path"],"content":["$text"],"published":["2026-11-${day}T09:00:00Z"],"syndication":["https://social.example/$path"]}}"""
            }
            val paging = if (from + 2 < posts.size) ""","paging":{"after":"${from + 2}"}""" else ""
            HttpResponse(200, request.url, body = """{"items":[${page.joinToString(",")}]$paging}""".toByteArray())
        }
        val client = MicropubClient("https://example.com/micropub", "token", transport)
    }

    private fun texts(posts: SitePosts) = posts.library.posts.map { it.text }

    @Test
    fun everyPostIsKeptForOffline() = runBlocking {
        val server = Site(listOf("3" to "Three", "2" to "Two", "1" to "One"))
        var shown = emptyList<Post>()
        val posts = SitePosts(folder) { shown = it }
        posts.open(site)
        posts.refresh(server.client, site, server.transport)
        assertEquals(listOf("Three", "Two", "One"), shown.map { it.text })

        val later = SitePosts(folder) {}
        later.open(site)
        assertEquals(listOf("Three", "Two", "One"), texts(later))
        // From then on only the pages with something new are read.
        server.posts = listOf("4" to "Four") + server.posts
        server.asked.clear()
        later.refresh(server.client, site, server.transport)
        assertEquals(1, server.asked.size)
        assertEquals(setOf("Four", "Three", "Two", "One"), texts(later).toSet())
    }

    @Test
    fun anotherSitesPostsAreForgotten() = runBlocking {
        val server = Site(listOf("1" to "One"))
        val posts = SitePosts(folder) {}
        posts.open(site)
        posts.refresh(server.client, site, server.transport)
        posts.open("https://example.org")
        assertTrue(posts.library.posts.isEmpty())
        posts.open(site)
        assertTrue(posts.library.posts.isEmpty())
    }

    @Test
    fun anUpdatedPostKeepsItsPlaceDateAndCopies() = runBlocking {
        val server = Site(listOf("2" to "Two", "1" to "One"))
        val posts = SitePosts(folder) {}
        posts.open(site)
        posts.refresh(server.client, site, server.transport)
        val before = posts.library.posts[1]
        posts.put(Post.fromDraft(Draft(kind = PostKind.NOTE, content = "One, revised"), before.url))
        assertEquals(listOf("Two", "One, revised"), texts(posts))
        assertEquals(before.published, posts.library.posts[1].published)
        assertEquals(listOf("https://social.example/1"), posts.library.posts[1].syndication)
        posts.remove(before.url)
        assertEquals(listOf("Two"), texts(posts))
    }

    @Test
    fun aPostJustSentStaysUntilTheSiteListsIt() = runBlocking {
        val server = Site(listOf("1" to "One"))
        var time = 0L
        val posts = SitePosts(folder, now = { time }) {}
        posts.open(site)
        // Sent before the posts were ever fetched, and the site doesn't list it yet.
        posts.putSent(Post.fromDraft(Draft(kind = PostKind.NOTE, content = "Just sent"), "https://example.com/new"))
        posts.refresh(server.client, site, server.transport)
        assertEquals(listOf("Just sent", "One"), texts(posts))
        assertTrue(posts.justSent("https://example.com/new"))
        assertFalse(posts.justSent("https://example.com/1"))
        time = 11 * 60_000L
        assertFalse(posts.justSent("https://example.com/new"))
        // By now the list on the phone keeps it anyway.
        posts.refresh(server.client, site, server.transport)
        assertEquals(listOf("Just sent", "One"), texts(posts))
    }

    @Test
    fun aDraftOfAPostKnowsWhichPostItEdits() {
        val doc = Document()
        val draft = Draft(kind = PostKind.PHOTO, content = "A caption", tags = "river", editURL = "https://example.com/1")
        DraftDocs.write(doc, draft)
        assertEquals("https://example.com/1", DraftText.summary(doc, draft.id)!!.edits)
        assertNull(DraftText.summary(Document().also { DraftText.create(it, "A") }, "A")!!.edits)
    }

    @Test
    fun anUpdateSendsOnlyWhatChangedOnThisPhone() {
        val baselines = Baselines(File(folder, "originals"))
        val draft = Draft(kind = PostKind.PHOTO, content = "A caption", tags = "river", editURL = "https://example.com/1")
        baselines.save(draft.id, draft.editableValues)
        val changed = draft.copy(content = "A better caption", original = baselines.load(draft.id))
        // The photo stays on the site, so the draft can be sent without one.
        Payload.validate(changed)
        assertEquals("""{"action":"update","url":"https://example.com/1","replace":{"content":["A better caption"]}}""", Payload.update(changed).toString())
        baselines.delete(draft.id)
        assertNull(baselines.load(draft.id))
    }

    @Test
    fun closingTheToolOnAListIsNotACrash() {
        assertTrue(CrashLog.endedInEditor(listOf("1 list shown", "2 opened a draft", "3 live sync connected")))
        assertFalse(CrashLog.endedInEditor(listOf("1 opened a draft", "2 left the editor", "3 posts shown", "4 fetched the site's posts")))
        assertFalse(CrashLog.endedInEditor(listOf("1 list shown", "2 fetched the site's tags")))
    }
}
