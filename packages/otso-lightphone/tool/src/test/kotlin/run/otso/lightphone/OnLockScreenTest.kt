package run.otso.lightphone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import run.otso.voice.LockScreen

class OnLockScreenTest {
    private fun of(voice: Dictation.State, paused: Boolean = false, dismissed: Boolean = false) =
        OnLockScreen.of(voice, paused, dismissed, "Groceries")

    @Test fun `an open draft offers a way back`() =
        assertEquals(OnLockScreen(LockScreen.Mode.Open, "Continue editing", "Groceries"), of(Dictation.State.Idle))

    @Test fun `voice typing shows from the moment the model loads, even after Stop`() {
        assertEquals(LockScreen.Mode.Listening, of(Dictation.State.Loading)?.mode)
        assertEquals(LockScreen.Mode.Listening, of(Dictation.State.Listening, dismissed = true)?.mode)
    }

    @Test fun `paused voice typing can go on`() =
        assertEquals(LockScreen.Mode.Paused, of(Dictation.State.Idle, paused = true)?.mode)

    @Test fun `Stop takes the draft off`() = assertNull(of(Dictation.State.Idle, dismissed = true))

    @Test fun `a draft without a title goes by its first words`() {
        assertEquals("Trip", OnLockScreen.name(" Trip ", "body"))
        assertEquals("Pack socks", OnLockScreen.name("", "\n\n- Pack socks\nand more"))
        assertEquals("Untitled draft", OnLockScreen.name("", " \n"))
        assertEquals("a".repeat(40) + "…", OnLockScreen.name("", "a".repeat(60)))
    }
}
