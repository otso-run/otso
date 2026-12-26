package run.otso.lightphone

import run.otso.voice.LockScreen

/** What the lock screen says about the open draft: [heading] on the first line, [title] on the second. */
data class OnLockScreen(val mode: LockScreen.Mode, val heading: String, val title: String) {
    companion object {
        private const val LONGEST = 40

        /** Null when there's nothing to show: the person took the draft off the lock screen with Stop. */
        fun of(voice: Dictation.State, paused: Boolean, dismissed: Boolean, title: String): OnLockScreen? = when {
            voice != Dictation.State.Idle -> OnLockScreen(LockScreen.Mode.Listening, "Listening", title)
            paused -> OnLockScreen(LockScreen.Mode.Paused, "Voice typing paused", title)
            dismissed -> null
            else -> OnLockScreen(LockScreen.Mode.Open, "Continue editing", title)
        }

        /** A draft's title, or the start of its first line with words, or "Untitled draft". */
        fun name(title: String, body: CharSequence): String {
            if (title.isNotBlank()) return title.trim()
            val line = body.lineSequence().map { it.trimStart('#', '>', '-', '*', ' ', '\t').trim() }.firstOrNull { it.isNotEmpty() }
                ?: return "Untitled draft"
            return if (line.length <= LONGEST) line else line.take(LONGEST).trimEnd() + "…"
        }
    }
}
