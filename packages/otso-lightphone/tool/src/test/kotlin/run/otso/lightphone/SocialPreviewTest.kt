package run.otso.lightphone

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import run.otso.core.SocialService
import run.otso.core.SocialText

class SocialPreviewTest {
    private val link = "https://example.com/2026/12/01/xxxxxxxxxxxxxxxxxxxxxxxx/"

    @Test
    fun shortTextIsShownWhole() {
        assertEquals("A short note.", SocialPreview.shortened(" A short note. ", link, 300, SocialService.BLUESKY))
    }

    @Test
    fun longTextIsCutAtAWordToFitWithTheLink() {
        val long = (1..200).joinToString(" ") { "word$it," }
        val cut = SocialPreview.shortened(long, link, 300, SocialService.BLUESKY)
        assertTrue(cut.endsWith("…"))
        assertTrue(SocialText.count("$cut\n\n$link", SocialService.BLUESKY) <= 300)
        // One more word would not have fitted.
        val words = cut.removeSuffix("…").split(' ').size
        val longer = long.split(' ').take(words + 1).joinToString(" ").trimEnd(',') + "…"
        assertTrue(SocialText.count("$longer\n\n$link", SocialService.BLUESKY) > 300)
    }

    @Test
    fun linksAreTaggedShort() {
        assertEquals("example.com/2026/12/01/xxxx…", SocialPreview.tag(link))
        assertEquals("example.com/a", SocialPreview.tag("https://example.com/a/"))
    }
}
