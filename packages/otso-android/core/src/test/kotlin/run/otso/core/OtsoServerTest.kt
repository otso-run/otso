package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

class OtsoServerTest {
    private val api = "https://mac.example.ts.net:5180/api/v1"

    @Test fun pairingLinkParses() {
        val p = OtsoPairing.parse("otso://pair?server=https%3A%2F%2Fmac.example.ts.net%3A5180&token=otso_abc-DEF_123&name=Phone")
        assertEquals("https://mac.example.ts.net:5180", p.server)
        assertEquals("otso_abc-DEF_123", p.token)
        assertEquals("Phone", p.name)
        assertFalse(p.isInsecure)
    }

    @Test fun pairingRejectsBadLinks() {
        assertFails<OtsoException> { OtsoPairing.parse("otso://oauth?server=https%3A%2F%2Fa.example&token=otso_x") }
        assertFails<OtsoException> { OtsoPairing.parse("otso://pair?server=https%3A%2F%2Fa.example&token=secret") }
        assertFails<OtsoException> { OtsoPairing.parse("otso://pair?server=ftp%3A%2F%2Fa.example&token=otso_x") }
        assertFails<OtsoException> { OtsoPairing.parse("otso://pair?server=https%3A%2F%2Fa.example%2Fpath&token=otso_x") }
        assertFails<OtsoException> { OtsoPairing.parse("otso://pair?server=https%3A%2F%2Fu%3Ap%40a.example&token=otso_x") }
    }

    @Test fun discoveryRefusesAnotherHost() {
        val server = "https://mac.example.ts.net:5180"
        assertFails<OtsoException> { blocking { OtsoServerClient.discover(server, Transport { ok(it, """{"otso":{"versions":[1],"api":"https://evil.example/api/v1"}}""") }) } }
        val found = blocking {
            OtsoServerClient.discover(server, Transport {
                assertEquals("/.well-known/otso", path(it.url))
                assertNull(it.header("Authorization"))
                ok(it, """{"otso":{"versions":[1],"api":"$api"}}""")
            })
        }
        assertEquals(api, found)
    }

    @Test fun searchSendsTokenAndDecodesPage() {
        val client = OtsoServerClient(api, "otso_t", Transport {
            assertEquals("Bearer otso_t", it.header("Authorization"))
            assertEquals("/api/v1/search", path(it.url))
            val q = query(it.url)
            assertEquals("tea & cake", q["q"])
            assertEquals("notes,safari", q["sources"])
            ok(it, """{"query":"tea & cake","results":[{"id":7,"source":"notes","type":"note","title":"Tea","snippet":"&lt;b&gt; <mark>tea</mark> &amp; cake","date":"2024-03-01T12:00:00.000Z","url":null}],"facets":[{"source":"notes","count":1}],"total":1,"nextOffset":null}""")
        })
        val page = blocking { client.search("tea & cake", listOf("notes", "safari")) }
        assertEquals(1, page.total)
        assertNull(page.nextOffset)
        assertEquals(Instant.parse("2024-03-01T12:00:00Z"), page.results[0].date)
        assertEquals(
            listOf(OtsoSnippet.Part("<b> ", false), OtsoSnippet.Part("tea", true), OtsoSnippet.Part(" & cake", false)),
            OtsoSnippet.parts(page.results[0].snippet),
        )
    }

    @Test fun searchEncodesPlus() {
        val client = OtsoServerClient(api, "otso_t", Transport {
            assertTrue(it.url, it.url.contains("q=C%2B%2B"))
            ok(it, """{"query":"C++","results":[],"facets":[],"total":0,"nextOffset":null}""")
        })
        blocking { client.search("C++") }
    }

    @Test fun onThisDayUsesThePhonesDay() {
        val (day, offset) = OtsoServerClient.dayQuery(Instant.parse("2026-03-02T02:00:00Z"), ZoneId.of("America/New_York"))
        assertEquals("2026-03-01", day)
        assertEquals(-300, offset)
    }

    @Test fun sourcesAndArchive() {
        val client = OtsoServerClient(api, "otso_t", Transport {
            if (it.method == "PUT") {
                assertEquals("/api/v1/sources/safari-mac/archived", path(it.url))
                assertEquals("""{"archived":true}""", it.body!!.toString(Charsets.UTF_8))
                ok(it, """{"name":"safari-mac","archived":true}""")
            } else ok(it, """{"sources":[{"name":"notes","total":3,"undated":0,"firstDate":"2020-01-01","lastDate":"2026-11-20","archived":false,"lastSync":{"at":"2026-11-28T10:00:00Z","ok":false,"error":"Timed out","device":"mini"}}]}""")
        })
        val sources = blocking { client.sources() }
        assertEquals(false, sources[0].lastSync?.ok)
        assertEquals("Timed out", sources[0].lastSync?.error)
        assertEquals(9L, sources[0].quietDays(Instant.parse("2026-11-29T00:00:00Z")))
        assertTrue(blocking { client.setArchived("safari-mac", true) })
    }

    @Test fun errorsAreFriendlyAndCarryStatus() {
        val client = OtsoServerClient(api, "otso_secret", Transport { ok(it, """{"error":{"code":"unauthorized","message":"otso_secret"}}""", 401) })
        val e = assertFails<OtsoException> { blocking { client.info() } }
        assertEquals(401, e.status)
        assertFalse(e.message!!.contains("otso_secret"))
    }

    @Test fun documentFlattensMetadata() {
        val client = OtsoServerClient(api, "otso_t", Transport {
            ok(it, """{"id":1,"source":"notes","type":"note","title":"T","content":"Body","date":null,"url":"https://example.com/1","metadata":{"tags":["a","b"],"words":120,"pinned":true,"empty":""}}""")
        })
        val doc = blocking { client.document(1) }
        assertEquals(mapOf("tags" to "a, b", "words" to "120", "pinned" to "Yes"), doc.details)
        assertNull(doc.date)
    }

    @Test fun captureSendsIdAndDecodes() {
        val client = OtsoServerClient(api, "otso_t", Transport {
            assertEquals("POST", it.method)
            assertEquals("/api/v1/capture", path(it.url))
            val body = it.body!!.toString(Charsets.UTF_8)
            assertTrue(body.contains(""""id":"6f1c2a9e-8d4b-4c1e-9a57-2f0b3d6e1a44""""))
            assertTrue(body.contains(""""text":"Try 75% hydration""""))
            assertTrue(body.contains(""""url":"https://example.org/notes""""))
            assertTrue(!body.contains("title"))
            ok(it, """{"capture":{"id":"6f1c2a9e-8d4b-4c1e-9a57-2f0b3d6e1a44","source":"capture","type":"bookmark","title":null,"text":"Try 75% hydration","url":"https://example.org/notes","date":"2026-11-29T04:12:00.000Z"}}""", 201)
        })
        val saved = blocking { client.capture("6F1C2A9E-8D4B-4C1E-9A57-2F0B3D6E1A44", "  Try 75% hydration\n", "https://example.org/notes", "  ") }
        assertEquals("bookmark", saved.type)
        assertEquals(Instant.parse("2026-11-29T04:12:00Z"), saved.date)
    }

    @Test fun captureNeedsTextOrLink() {
        val client = OtsoServerClient(api, "otso_t", Transport { error("nothing to send") })
        assertFails<OtsoException> { blocking { client.capture(text = "   ") } }
    }
}
