package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SiteTagsTest {
    @get:Rule val folder = TemporaryFolder()
    private val me = "https://example.com/"
    private fun client(answer: (HttpRequest) -> HttpResponse) = MicropubClient("https://example.com/micropub", "t", Transport { answer(it) })
    /** The site's public pages: none of the addresses asked for exist. */
    private val noPages = Transport { ok(it, "Not found", 404) }
    private fun item(url: String?, vararg tags: String) =
        """{"properties":{${url?.let { """"url":["$it"],""" }.orEmpty()}"category":[${tags.joinToString(",") { "\"$it\"" }}]}}"""

    @Test fun categoryQueryIsOneRequest() = blocking {
        var requests = 0
        val tags = client { requests++; ok(it, """{"categories":["web",{"name":"Food"},"web","https://p.example/"]}""") }.siteTags(me, noPages)
        assertEquals(listOf("web", "Food"), tags)
        assertEquals(1, requests)
    }

    @Test fun postsAreReadWhenTheSiteHasNoCategoryQuery() = blocking {
        val seen = mutableListOf<List<String>>()
        val tags = client { request ->
            val q = query(request.url)
            when {
                q["q"] == "category" -> ok(request, """{"error":"invalid_request"}""", 400)
                q["after"] == null -> {
                    assertEquals("category", q["properties[]"])
                    ok(request, """{"items":[${item("https://example.com/1", "art")},${item("https://example.com/2", "web", "art")}],"paging":{"after":"x"}}""")
                }
                // Some servers leave the address out when one property is asked for.
                else -> ok(request, """{"items":[${item(null, "Web")},${item(null, "web", "food")}]}""")
            }
        }.siteTags(me, noPages) { seen += it }
        assertEquals(listOf("web", "art", "food"), tags)
        assertEquals(listOf(listOf("art", "web"), listOf("web", "art", "food")), seen)
    }

    @Test fun aPublicTagListWorksWithATokenThatMayOnlyPost() = blocking {
        val web = Transport { request ->
            assertEquals("https://example.com/tags.json", request.url)
            ok(request, """["garden","web","Garden"]""")
        }
        val tags = client { request ->
            assertEquals("category", query(request.url)["q"])
            ok(request, """{"error":"invalid_request"}""", 400)
        }.siteTags(me, web)
        assertEquals(listOf("garden", "web"), tags)
    }

    @Test fun aTokenThatMayNotListPostsUsesTheFeed() = blocking {
        val web = Transport { request ->
            when (path(request.url)) {
                "/" -> ok(request, """<link rel="alternate" type="application/feed+json" href="/feed.json">""")
                "/feed.json" -> ok(request, """{"items":[{"id":"1","url":"https://example.com/1","content_text":"Hi","tags":["web"]}]}""")
                else -> ok(request, "Not found", 404)
            }
        }
        val tags = client { ok(it, "{}", if (query(it.url)["q"] == "source") 403 else 400) }.siteTags(me, web)
        assertEquals(listOf("web"), tags)
    }

    @Test fun tagsAreKeptForADayAndSurviveAFailedFetch() = blocking {
        val file = folder.root.resolve("site-tags.json")
        val kept = SiteTags(file)
        assertTrue(kept.due(me, 1_000))
        kept.refresh(me, client { ok(it, """{"categories":["web"]}""") }, now = 1_000)
        assertEquals(listOf("web"), SiteTags(file).load(me))
        assertFalse(kept.due(me, 1_000 + SiteTags.DAY))
        val later = 1_001 + SiteTags.DAY
        assertTrue(kept.due(me, later))
        assertFails<OtsoException> { kept.refresh(me, client { ok(it, "{}", 500) }, now = later, transport = noPages) }
        assertEquals(listOf("web"), kept.load(me))
        assertTrue(kept.due(me, later))
        // Another site's tags are its own.
        assertEquals(emptyList<String>(), kept.load("https://other.example/"))
        kept.clear()
        assertEquals(emptyList<String>(), kept.load(me))
    }

    @Test fun aFeedReadToItsEndMayMissPosts() {
        assertFalse(Library().hasEveryPost)
        val feed = Library().replacing(emptyList(), LibrarySource.feed)
        assertTrue(feed.isComplete)
        assertFalse(feed.hasEveryPost)
        assertFalse(Library().replacing(emptyList(), LibrarySource.micropub, complete = false).hasEveryPost)
        assertTrue(Library().replacing(emptyList(), LibrarySource.micropub).hasEveryPost)
    }
}
