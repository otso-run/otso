package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

/** Checked against the functions a site with network-properties runs, on the same posts. */
class SocialDefaultTest {
    private val bluesky = "https://example.com/syndication/bluesky"
    private val mastodon = "https://example.com/syndication/mastodon"
    private val day = LocalDate.of(2026, 12, 27)
    private val site = ThreadSupport(networkProperties = mapOf("bluesky" to "syndication-thread-bluesky", "mastodon" to "syndication-thread-mastodon"))
    private val otso = ThreadSupport(linkPlaceholder = "{link}")

    private fun article(title: String, text: String) = Draft(kind = PostKind.ARTICLE, title = title, content = text, fields = mapOf("p3k-content-type" to "text/markdown"))
    private fun copy(d: Draft, service: SocialService = SocialService.BLUESKY, support: ThreadSupport = site) =
        SocialDefault.copy(d, service, support, SocialDefault.link(d, support, "https://example.com", day))

    @Test fun aPostThatFitsGoesWholeWithNoLink() {
        val copy = copy(article("A walk", "Along the [canal](https://example.org/a) and *back*."))
        assertEquals("A walk\n\nAlong the canal and back.", copy.text)
        assertFalse(copy.linked)
        assertFalse(copy.shortened)
    }

    @Test fun aLongPostIsCutBetweenCharactersWithTheLink() {
        val d = article("Long one", (1..200).joinToString(" ") { "word$it" })
        for (service in SocialService.entries) {
            val copy = copy(d, service)
            assertTrue(copy.shortened && copy.linked)
            assertTrue(copy.text!!.endsWith("…\n\nhttps://example.com/2026/12/27/long-one/"))
            // Cut at the last character that fits, even inside a word.
            assertTrue(copy.count in service.limit - 1..service.limit)
            assertTrue(copy.wholeCount > service.limit)
        }
    }

    @Test fun otsoAlwaysEndsWithTheLink() {
        val copy = copy(Draft(kind = PostKind.NOTE, content = "Hello"), support = otso)
        assertEquals("Hello", copy.body)
        assertTrue(copy.linked)
    }

    @Test fun otsoCutsTheTitleAndTextAsOne() {
        val copy = copy(article("T".repeat(400), "Body"), support = otso)
        assertTrue(copy.shortened && copy.linked)
        assertEquals(300, copy.count)
        assertTrue(copy.body.matches(Regex("T+…")))
    }

    /** Checked against publicationForPost in plugin-delivery. */
    @Test fun otsoReadsOnlyTheWords() {
        val text = "# Head\n\n`code` and ~~gone~~\nnext line  \nlast\n\n* star\n* list\n  1. in\n\n> said\n\n| a | b |\n|---|---|\n| 1 | 2 |"
        assertEquals("Head\n\ncode and gone\nnext line\nlast\n\nstar\n\nlist\nin\n\nsaid\n\na\nb\n\n1\n2", SocialDefault.text(article("", text), otso))
        assertEquals("hello\nTwo & three", SocialDefault.text(Draft(kind = PostKind.NOTE, content = "<p><code>hello</code></p><p>Two &amp; <b>three</b></p>", isHTML = true), otso))
    }

    @Test fun aTemplateFromTheServerIsFilledIn() {
        val support = site.copy(templates = mapOf("bluesky" to "New: {title}\n{link}", "mastodon" to "no places"))
        val d = article("A walk", "Text")
        assertEquals("New: A walk\nhttps://example.com/2026/12/27/a-walk/", copy(d, support = support).text)
        assertEquals("A walk\n\nText", copy(d, SocialService.MASTODON, support).text)
    }

    @Test fun aTitleTooLongForTheNetworkCannotBePosted() {
        assertNull(copy(article("T".repeat(400), "Body")).text)
        assertEquals("T".repeat(400) + "\n\nBody", copy(article("T".repeat(400), "Body"), SocialService.MASTODON).text)
    }

    @Test fun readsMarkdownAsReadersSeeIt() {
        val text = "# Head\n\n`code` and ~~gone~~\nnext line\n\n* star\n* list\n  1. in\n\n- [x] done\n\n> said\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![alt](https://example.org/a.png)\n\n" +
            "<figure><img src=\"https://example.org/b.png\"><figcaption>Caption</figcaption></figure>\n\n&amp;"
        assertEquals(
            "Head\n\n`code` and ~~gone~~\nnext line\n\n* star\n* list\n  1. in\n\n* [x] done\n\n> said\n\na | b\n1 | 2\n\nCaption\n\n&",
            SocialDefault.text(article("", text), site),
        )
        assertEquals("Not *Markdown*", SocialDefault.text(Draft(kind = PostKind.NOTE, content = "Not *Markdown*"), site))
        assertEquals("One\n\nTwo & three", SocialDefault.text(Draft(kind = PostKind.NOTE, content = "<p>One</p><p>Two &amp; <b>three</b></p>", isHTML = true), site))
    }

    @Test fun theAddressComesFromTheSlugTheTitleOrTheFirstWords() {
        fun link(d: Draft) = SocialDefault.link(d, site, "https://example.com/", day)
        assertEquals("https://example.com/2026/12/27/my-slug/", link(article("Title", "x").copy(slug = "my-slug")))
        assertEquals("https://example.com/2027/01/02/dont-stop/", link(article("Don’t stop!", "x").copy(published = "2027-01-02T09:00:00-05:00")))
        assertEquals("https://example.com/2026/12/27/is-pickle-forward-salad-a-thing/", link(Draft(kind = PostKind.NOTE, content = "Is **pickle-forward** salad a thing?")))
        assertEquals("https://example.com/2026/12/27/title-xxxxxxxx/", SocialDefault.link(article("Title", "x"), otso, "https://example.com", day))
    }

    @Test fun aServerThatNamesNetworksTakesTextForEachTarget() {
        val config = ServerConfig.parse(parseJson(
            """{"syndicate-to":[{"uid":"$bluesky","name":"Bluesky"},{"uid":"$mastodon","name":"Mastodon"},{"uid":"other","name":"Other"}],
            "syndication-thread":{"network-properties":{"bluesky":"syndication-thread-bluesky","mastodon":"syndication-thread-mastodon"},"templates":{"bluesky":"{title}"}}}"""
        ))
        val support = config.thread!!
        assertEquals(mapOf(bluesky to "syndication-thread-bluesky", mastodon to "syndication-thread-mastodon"), support.targetProperties)
        assertTrue(support.separates(listOf(bluesky, mastodon)))
        assertEquals("{title}", support.templates["bluesky"])
    }

    @Test fun writtenTextThatIsTooLongIsAProblem() {
        val list = SocialDestination.chosen(listOf(bluesky, mastodon), listOf(SyndicationTarget(bluesky, "Bluesky"), SyndicationTarget(mastodon, "Mastodon")))
        val counter = SocialCounter(site, "https://example.com/a/")
        val d = Draft(kind = PostKind.NOTE, content = "Hello", syndication = listOf(bluesky, mastodon))
        assertNull(counter.problem(d, list))
        assertNull(counter.problem(d.copy(socialCopy = SocialCopy(shared = listOf("x".repeat(300)))), list))
        assertEquals("The Bluesky text is 1 character too long.", counter.problem(d.copy(socialCopy = SocialCopy(shared = listOf("x".repeat(301)))), list))
        assertTrue(counter.problem(article("T".repeat(400), "Body"), list)!!.startsWith("The title is too long for Bluesky"))
    }
}
