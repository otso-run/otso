package run.otso.lightphone

/**
 * Where the words of one voice-typing session go in the text.
 *
 * The recognizer keeps revising what it heard until a sentence is done, so each update replaces the words this
 * session put in before rather than adding to them. Typing or another device's edits may move those words; they are
 * found again near where they were, and if they're gone (someone edited them), what is heard next starts at the caret.
 */
class DictationText {
    /** One change to the text: replace [start] until [end] with [text], and put the caret at [caret]. */
    data class Edit(val start: Int, val end: Int, val text: String, val caret: Int)

    private var anchor = 0
    private var shown = ""
    /** How much of what was heard went into an earlier spot, before the words there were edited away. */
    private var placedBefore = 0

    fun begin(caret: Int) {
        anchor = caret
        shown = ""
        placedBefore = 0
    }

    /** The edit that shows [heard], everything heard so far this session, in [body]; null if nothing changes. */
    fun place(body: String, caret: Int, heard: String): Edit? {
        var at = anchor.coerceIn(0, body.length)
        if (shown.isNotEmpty() && !body.startsWith(shown, at)) {
            val found = nearest(body, shown, at)
            if (found < 0) {
                placedBefore += shown.trimStart().length
                shown = ""
                at = caret.coerceIn(0, body.length)
            } else {
                at = found
            }
        }
        anchor = at
        val words = heard.drop(placedBefore).trim()
        val end = at + shown.length
        val trail = if (end < body.length && !body[end].isWhitespace() && body[end] !in ".,!?;:") " " else ""
        val text = if (words.isEmpty()) "" else lead(body, at) + fitted(body, at, words) + trail
        if (text == shown) return null
        val edit = Edit(at, end, text, at + text.length - (if (text.isEmpty()) 0 else trail.length))
        shown = text
        return edit
    }

    private fun lead(body: String, at: Int) = if (at > 0 && !body[at - 1].isWhitespace()) " " else ""

    /** Mid-sentence, the recognizer's capital at the start of what it heard is lowered ("I" stays). */
    private fun fitted(body: String, at: Int, words: String): String {
        val before = body.substring(0, at).trimEnd()
        val sentenceStart = before.isEmpty() || before.last() in ".!?\n"
        val first = words.substringBefore(' ')
        if (sentenceStart || first == "I" || first.startsWith("I'") || first.startsWith("I’")) return words
        if (first.length > 1 && first.drop(1).any { it.isUpperCase() }) return words
        return words.replaceFirstChar { it.lowercaseChar() }
    }

    private fun nearest(body: String, text: String, around: Int): Int {
        var best = -1
        var index = body.indexOf(text)
        while (index >= 0) {
            if (best < 0 || kotlin.math.abs(index - around) < kotlin.math.abs(best - around)) best = index
            index = body.indexOf(text, index + 1)
        }
        return best
    }
}
