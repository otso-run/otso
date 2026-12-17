package run.otso.lightphone

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class TypingTest {
    private fun apply(text: String, edit: DictationText.Edit?): Pair<String, Int>? =
        edit?.let { text.substring(0, it.start) + it.text + text.substring(it.end) to it.caret }

    @Test
    fun twoSpacesEndASentence() {
        assertEquals("Hello. " to 7, apply("Hello ", Typing.doubleSpace("Hello ", 6)))
        assertNull(Typing.doubleSpace("Hello", 5))
        assertNull(Typing.doubleSpace("Hello. ", 7))
        assertNull(Typing.doubleSpace("  ", 2))
    }

    @Test
    fun returnContinuesLists() {
        assertEquals("- one\n- " to 8, apply("- one", Typing.newLine("- one", 5)))
        assertEquals("  * a\n  * " to 10, apply("  * a", Typing.newLine("  * a", 5)))
        assertEquals("9. nine\n10. " to 12, apply("9. nine", Typing.newLine("9. nine", 7)))
        assertEquals("- [x] done\n- [ ] " to 17, apply("- [x] done", Typing.newLine("- [x] done", 10)))
        assertEquals("1) a\n2) " to 8, apply("1) a", Typing.newLine("1) a", 4)))
    }

    @Test
    fun returnOnAnEmptyItemEndsTheList() {
        assertEquals("- one\n" to 6, apply("- one\n- ", Typing.newLine("- one\n- ", 8)))
        assertEquals("- one\n" to 6, apply("- one\n- [ ] ", Typing.newLine("- one\n- [ ] ", 12)))
    }

    @Test
    fun twoSpacesIndentAnEmptyItemAndReturnBringsItBack() {
        assertEquals("- one\n  - " to 10, apply("- one\n-  ", Typing.indent("- one\n-  ", 9)))
        assertEquals("1. one\n   1. " to 13, apply("1. one\n2.  ", Typing.indent("1. one\n2.  ", 11)))
        assertEquals("- [ ] a\n  - [ ] " to 16, apply("- [ ] a\n- [ ]  ", Typing.indent("- [ ] a\n- [ ]  ", 15)))
        assertNull(Typing.indent("- one ", 6))
        assertNull(Typing.indent("plain  ", 7))
        // Return on an empty nested item goes back to its parent's list, numbered on from the parent.
        assertEquals("1. one\n   1. a\n2. " to 18, apply("1. one\n   1. a\n   2. ", Typing.newLine("1. one\n   1. a\n   2. ", 21)))
        assertEquals("- one\n  - a\n- " to 14, apply("- one\n  - a\n  - ", Typing.newLine("- one\n  - a\n  - ", 16)))
    }

    @Test
    fun contractionsGetTheirApostrophe() {
        assertEquals("I don't" to 7, apply("I dont", Typing.contraction("I dont", 6)))
        assertEquals("I'm" to 3, apply("im", Typing.contraction("im", 2)))
        assertEquals("so I" to 4, apply("so i", Typing.contraction("so i", 4)))
        assertEquals("Can't" to 5, apply("Cant", Typing.contraction("Cant", 4)))
        assertEquals("DON'T" to 5, apply("DONT", Typing.contraction("DONT", 4)))
        assertEquals("don’t" to 5, apply("dont", Typing.contraction("dont", 4, curly = true)))
        assertNull(Typing.contraction("its", 3))
        assertNull(Typing.contraction("were", 4))
        assertNull(Typing.contraction("don't", 5))
        assertNull(Typing.contraction("`dont", 5))
        assertNull(Typing.contraction("#dont", 5))
        assertNull(Typing.contraction("```\nlet i", 9))
    }

    @Test
    fun quotesCurl() {
        assertEquals("say “" to 5, apply("say ", Typing.smartQuote("say ", 4, '"')))
        assertEquals("“hi”" to 4, apply("“hi", Typing.smartQuote("“hi", 3, '"')))
        assertEquals("it’" to 3, apply("it", Typing.smartQuote("it", 2, '\'')))
        assertNull(Typing.smartQuote("`x", 2, '"'))
        assertNull(Typing.smartQuote("```js\nlet s = ", 14, '"'))
        assertEquals("```\nx\n```\n“" to 11, apply("```\nx\n```\n", Typing.smartQuote("```\nx\n```\n", 10, '"')))
    }

    @Test
    fun tappingACheckboxTicksIt() {
        val text = "Shop\n- [ ] milk\n- [x] eggs"
        assertEquals("Shop\n- [x] milk\n- [x] eggs", apply(text, Typing.toggleTask(text, 8))?.first)
        assertEquals("Shop\n- [ ] milk\n- [ ] eggs", apply(text, Typing.toggleTask(text, 21))?.first)
        assertNull(Typing.toggleTask(text, 14))
        assertNull(Typing.toggleTask(text, 2))
        assertNull(Typing.toggleTask("```\n- [ ] code\n```", 7))
        assertNull(Typing.item("```\n- a\n```", 5))
    }

    @Test
    fun listItemsMoveWithTheirChildren() {
        val text = "- a\n  - a1\n- b\n- c"
        assertEquals(0..1, Typing.item(text, 1))
        assertEquals(2..2, Typing.item(text, 13))
        assertEquals("- b\n- c\n- a\n  - a1" to 8, Typing.move(text, 0..1, 3))
        assertEquals("- c\n- a\n  - a1\n- b" to 0, Typing.move(text, 3..3, 0))
        assertNull(Typing.move(text, 0..1, 1))
        assertNull(Typing.item("plain", 2))
    }

    @Test
    fun plainLinesAndMidLineReturnsAreLeftAlone() {
        assertNull(Typing.newLine("Just text", 9))
        assertNull(Typing.newLine("- one two", 5))
        assertNull(Typing.newLine("-not a list", 11))
    }
}
