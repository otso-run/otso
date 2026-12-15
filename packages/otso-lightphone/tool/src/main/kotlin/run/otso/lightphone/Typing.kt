package run.otso.lightphone

/**
 * What the space and return keys do beyond typing themselves, as on a phone keyboard: two spaces end a sentence, and
 * return carries a list on to the next line. Each returns the edit to make instead of the plain key, or null.
 */
object Typing {
    private val listItem = Regex("""^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+)(\[[ xX]] )?""")

    /** Space typed right after a space that follows a word: the first space becomes a full stop. */
    fun doubleSpace(text: String, caret: Int): DictationText.Edit? {
        if (caret < 2 || caret > text.length || text[caret - 1] != ' ') return null
        val before = text[caret - 2]
        if (!before.isLetterOrDigit() && before !in "\"')”’") return null
        return DictationText.Edit(caret - 1, caret, ". ", caret + 1)
    }

    /**
     * Return at the end of a list item starts the next item with the same marker (numbers count up, checkboxes start
     * unchecked). Return on an item with nothing after its marker ends the list instead, leaving an empty line.
     */
    fun newLine(text: String, caret: Int): DictationText.Edit? {
        if (caret > text.length) return null
        val lineStart = text.lastIndexOf('\n', caret - 1) + 1
        val lineEnd = text.indexOf('\n', caret).let { if (it < 0) text.length else it }
        // Only at the end of the line: return in the middle of an item just breaks it.
        if (text.substring(caret, lineEnd).isNotBlank()) return null
        val line = text.substring(lineStart, caret)
        val match = listItem.find(line) ?: return null
        if (line.substring(match.range.last + 1).isBlank()) return DictationText.Edit(lineStart, lineEnd, "", lineStart)
        val (indent, bullet, number, delimiter, gap) = match.destructured
        val marker = if (number.isNotEmpty()) "${number.toLong() + 1}$delimiter" else bullet
        val box = if (match.groupValues[6].isNotEmpty()) "[ ] " else ""
        val next = "\n$indent$marker$gap$box"
        return DictationText.Edit(caret, caret, next, caret + next.length)
    }
}
