package run.otso.lightphone

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class DictationTextTest {
    /** Applies each update the way the editor does, starting at [caret]. */
    private fun dictate(body: String, caret: Int, vararg heard: String): String {
        val text = DictationText()
        text.begin(caret)
        var current = body
        var at = caret
        for (words in heard) {
            val edit = text.place(current, at, words) ?: continue
            current = current.substring(0, edit.start) + edit.text + current.substring(edit.end)
            at = edit.caret
        }
        return current
    }

    @Test
    fun revisesTheWordsItPutIn() {
        assertEquals("Hello there world.", dictate("", 0, "Hello", "Hello the", "Hello there world."))
    }

    @Test
    fun spacesAfterTextAndLowersMidSentence() {
        assertEquals("I think it's raining.", dictate("I think", 7, "It's", "It's raining."))
        assertEquals("Done. Next one.", dictate("Done.", 5, "Next one."))
        assertEquals("so I said", dictate("so", 2, "I said"))
    }

    @Test
    fun insertsInTheMiddle() {
        assertEquals("one two three", dictate("one three", 4, "Two "))
    }

    @Test
    fun followsItsWordsWhenTextIsAddedBefore() {
        val text = DictationText()
        text.begin(5)
        val first = text.place("Hello", 5, "Big")!!
        assertEquals(" big", first.text)
        val moved = "Oh. Hello big"
        val second = text.place(moved, moved.length, "Big dog")!!
        assertEquals("Oh. Hello big dog", moved.substring(0, second.start) + second.text + moved.substring(second.end))
    }

    @Test
    fun startsAtTheCaretWhenItsWordsWereEditedAway() {
        val text = DictationText()
        text.begin(0)
        text.place("", 0, "Alpha")
        // Someone replaced "Alpha"; the next words go where the caret is, without repeating "Alpha".
        val edit = text.place("Beta", 4, "Alpha gamma")!!
        assertEquals("Beta gamma", "Beta".substring(0, edit.start) + edit.text)
    }

    @Test
    fun nothingHeardChangesNothing() {
        val text = DictationText()
        text.begin(0)
        assertNull(text.place("x", 0, ""))
    }
}
