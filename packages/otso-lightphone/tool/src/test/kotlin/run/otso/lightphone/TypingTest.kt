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
    fun plainLinesAndMidLineReturnsAreLeftAlone() {
        assertNull(Typing.newLine("Just text", 9))
        assertNull(Typing.newLine("- one two", 5))
        assertNull(Typing.newLine("-not a list", 11))
    }
}
