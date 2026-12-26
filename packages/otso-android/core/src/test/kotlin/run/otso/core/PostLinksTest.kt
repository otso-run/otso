package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PostLinksTest {
    private fun post(slug: String, name: String = "", text: String = "", draft: Boolean = false) =
        Post(url = "https://example.com/$slug", kind = PostKind.NOTE, name = name, text = text, isDraft = draft)
    private val links = PostLinks(listOf(
        post("bread-2", "More about bread"), post("bread", "Bread and butter"), post("cafe", "Café notes"),
        post("walk", text = "Walked along the canal with a loaf of bread"), post("wip", "Bread draft", draft = true), post("photo"),
    ))

    @Test fun namesThatStartWithWhatWasTypedComeFirst() {
        assertEquals(listOf("bread", "bread-2", "walk"), links.matching("bread").map { it.url.substringAfterLast('/') })
        assertEquals(listOf("cafe"), links.matching("cafe").map { it.url.substringAfterLast('/') })
        assertEquals(4, links.matching("").size)
        assertTrue(links.matching("nothing like it").isEmpty())
    }

    @Test fun findsTheLinkBeingTyped() {
        assertEquals("bre", PostLinks.query("See [[bre", 9)?.name)
        assertEquals("", PostLinks.query("[[", 2)?.name)
        assertEquals("this", PostLinks.query("[[bread|this", 12)?.label)
        for (text in listOf("[bre", "[[bread]] and", "![[bre", "if [[ -f", "[[one\ntwo", "[[")) {
            val caret = if (text == "[[") 1 else text.length
            assertNull(text, PostLinks.query(text, caret))
        }
    }

    @Test fun pickingAPostWritesAMarkdownLink() {
        val text = "See [[bre]] now"
        val pick = links.suggestions(text, 9, markdown = true).first()
        assertEquals("Bread and butter", pick.title)
        assertEquals("/bread", pick.detail)
        assertEquals("See [Bread and butter](https://example.com/bread) now", pick.edit.apply(text))
        assertEquals("See [Bread and butter](https://example.com/bread)".length, pick.edit.caret)
        assertEquals("See https://example.com/bread now", links.suggestions(text, 9, markdown = false).first().edit.apply(text))
        assertEquals("[this](https://example.com/bread)", links.suggestions("[[bre|this", 10, true).first().edit.apply("[[bre|this"))
    }

    @Test fun closingTheBracketsOnAnExactNameLinksIt() {
        val text = "[[café NOTES]]"
        assertEquals("[Café notes](https://example.com/cafe)", links.closed(text, text.length, true)?.apply(text))
        assertNull(links.closed("[[bread]]", 9, true))
        assertNull(links.closed("[[]]", 4, true))
        val twins = PostLinks(listOf(post("a", "Same"), post("b", "Same")))
        assertNull(twins.closed("[[Same]]", 8, true))
    }

    @Test fun labelsAndAddressesCannotEndTheLinkEarly() {
        assertEquals("[a \\[b\\]](https://example.com/x_%28y%29)", PostLinks.markdown("a [b]", "https://example.com/x_(y)"))
    }

    @Test fun aPostWithoutANameIsCalledByItsFirstWords() {
        assertEquals("Short one", PostLinks.label(post("a", text = "Short  one\nsecond line")))
        val label = PostLinks.label(post("a", text = "word ".repeat(40)))
        assertTrue(label, label.length <= 61 && label.endsWith("word…"))
        assertTrue(PostLinks.label(post("a", text = "x".repeat(200))).length <= 61)
    }
}
