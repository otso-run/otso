package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import java.nio.file.Files
import java.time.Instant
import java.time.ZoneId

class OtsoArchiveCacheTest {
    private val api = "https://mac.example.ts.net:5180/api/v1"
    private val utc = ZoneId.of("UTC")
    private val noon = Instant.parse("2026-11-29T12:00:00Z")

    private fun server(cache: OtsoArchiveCache, up: () -> Boolean = { true }) = OtsoServerClient(api, "otso_t", Transport {
        if (!up()) throw java.io.IOException("unreachable")
        when (path(it.url)) {
            "/api/v1/on-this-day" -> ok(it, """{"date":"2026-11-29","years":[{"year":2021,"count":1,"entries":[{"id":2,"source":"notes","type":"note","title":"Sourdough starter, day 4","snippet":"","date":"2021-11-29T15:00:00.000Z","url":null}]},{"year":2019,"count":2,"entries":[{"id":1,"source":"photos","type":"photo","title":"","snippet":"first snow","date":"2019-11-29T17:40:00.000Z","url":null}]}]}""")
            "/api/v1/search" -> ok(it, """{"query":"${query(it.url)["q"]}","results":[{"id":7,"source":"notes","type":"note","title":"Tea","snippet":"<mark>tea</mark>","date":null,"url":"https://example.com/tea"}],"facets":[{"source":"notes","count":1}],"total":1,"nextOffset":50}""")
            else -> ok(it, """{"id":1,"source":"notes","type":"note","title":"T","content":"Body","date":null,"url":null,"metadata":{"tags":["a","b"]}}""")
        }
    }, cache)

    @Test fun answersReadBackLikeFreshOnes() {
        val cache = OtsoArchiveCache(Files.createTempDirectory("otso-cache").toFile())
        val client = server(cache)
        val day = blocking { client.onThisDay(noon, utc) }
        val page = blocking { client.search("Tea") }
        val doc = blocking { client.document(1) }
        assertEquals(day, cache.onThisDay(noon, utc)?.value)
        assertNull(cache.onThisDay(noon.plusSeconds(86_400), utc))
        assertEquals(page, cache.search("  tea ")?.value)
        assertEquals(doc, cache.document(1)?.value)
        assertEquals("a, b", cache.document(1)?.value?.details?.get("tags"))
        assertEquals(2019, day.highlight?.first)
        cache.clear()
        assertNull(cache.document(1))
        assertFalse(cache.dir.exists())
    }

    @Test fun laterPagesAndFilteredSearchesAreNotKept() {
        val cache = OtsoArchiveCache(Files.createTempDirectory("otso-cache").toFile())
        val client = server(cache)
        blocking { client.search("tea", offset = 50) }
        blocking { client.search("cake", listOf("notes")) }
        assertNull(cache.search("tea"))
        assertNull(cache.search("cake"))
    }

    @Test fun oldestSearchesGo() {
        val cache = OtsoArchiveCache(Files.createTempDirectory("otso-cache").toFile(), maxSearches = 2)
        val answer = parseJson("""{"query":"x","results":[],"facets":[],"total":0,"nextOffset":null}""").obj!!
        listOf("a", "b", "c").forEachIndexed { i, q -> cache.saveSearch(q, answer, noon.plusSeconds(i.toLong())) }
        assertNull(cache.search("a"))
        assertEquals(2, cache.savedSearches().size)
    }
}
