package run.otso.lightphone

import kotlin.test.Test
import kotlin.test.assertEquals

class SocialPreviewTest {
    @Test
    fun linksAreTaggedShort() {
        assertEquals("example.com/2026/12/01/xxxx…", SocialPreview.tag("https://example.com/2026/12/01/xxxxxxxxxxxxxxxxxxxxxxxx/"))
        assertEquals("example.com/a", SocialPreview.tag("https://example.com/a/"))
    }
}
