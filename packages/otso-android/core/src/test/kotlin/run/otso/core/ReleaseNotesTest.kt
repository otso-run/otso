package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Test

class ReleaseNotesTest {
    private val notes = ReleaseNotes.parse("""
        # Release notes

        Some words for people reading the file.

        ## 0.3

        - Third,
          on two lines.
        - Another.

        ## 0.2
        - Second.

        ## 0.1
        - First.
    """.trimIndent())

    private fun shown(current: String, seen: String?) = ReleaseNotes.unseen(notes, current, seen).map { it.version }

    @Test fun readsVersionsAndTheirItems() {
        assertEquals(listOf("0.3", "0.2", "0.1"), notes.map { it.version })
        assertEquals(listOf("Third, on two lines.", "Another."), notes[0].items)
        assertEquals(listOf("Second."), notes[1].items)
    }

    @Test fun showsEachVersionOnce() {
        assertEquals(listOf("0.3"), shown("0.3", null))
        assertEquals(listOf("0.3"), shown("0.3", "0.2"))
        assertEquals(emptyList<String>(), shown("0.3", "0.3"))
    }

    @Test fun includesSkippedVersions() = assertEquals(listOf("0.3", "0.2"), shown("0.3", "0.1"))

    @Test fun showsOnlyItsOwnNotesAfterGoingBackOrFromAnUnknownVersion() {
        assertEquals(listOf("0.2"), shown("0.2", "0.3"))
        assertEquals(listOf("0.3"), shown("0.3", "0.0.9"))
    }

    @Test fun showsNothingForAVersionWithoutNotes() = assertEquals(emptyList<String>(), shown("0.4", "0.3"))
}
