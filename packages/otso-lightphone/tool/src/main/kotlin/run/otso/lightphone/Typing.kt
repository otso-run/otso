package run.otso.lightphone

/**
 * What the keys do beyond typing themselves, as on a phone keyboard: two spaces end a sentence (or indent an empty list
 * item), return carries a list on to the next line, contractions typed without their apostrophe get one, and quotes
 * can curl. Each returns the edit to make instead of the plain key, or null. Also the list and checkbox edits the
 * editor makes when a list item is dragged or a checkbox tapped.
 */
object Typing {
    private val listItem = Regex("""^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+)(\[[ xX]] )?""")
    /** A list item with nothing typed after its marker (and checkbox): the caret can only be at its end. */
    private val emptyItem = Regex("""^([ \t]*)([-*+]|(\d{1,9})([.)]))[ \t]+(\[[ xX]] ?)?[ \t]*$""")
    private val task = Regex("""^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])]""")

    /** Space typed right after a space that follows a word: the first space becomes a full stop. */
    fun doubleSpace(text: String, caret: Int): DictationText.Edit? {
        if (caret < 2 || caret > text.length || text[caret - 1] != ' ') return null
        val before = text[caret - 2]
        if (!before.isLetterOrDigit() && before !in "\"')”’") return null
        return DictationText.Edit(caret - 1, caret, ". ", caret + 1)
    }

    /**
     * Space typed twice on a list item with nothing in it yet: the item moves in a level, under the item above it, as
     * Tab does in other editors. A numbered item starts again at 1.
     */
    fun indent(text: String, caret: Int): DictationText.Edit? {
        if (caret > text.length) return null
        val lineStart = text.lastIndexOf('\n', caret - 1) + 1
        val lineEnd = text.indexOf('\n', caret).let { if (it < 0) text.length else it }
        if (text.substring(caret, lineEnd).isNotBlank()) return null
        val match = emptyItem.find(text.substring(lineStart, lineEnd)) ?: return null
        val indent = match.groupValues[1]
        val numbered = match.groupValues[3].isNotEmpty()
        val marker = if (numbered) "1${match.groupValues[4]}" else match.groupValues[2]
        // Markdown nests an item under the text of the one above, so the step is that item's marker and its space.
        val step = " ".repeat(if (numbered) match.groupValues[3].length + 2 else 2)
        val box = if (match.groupValues[5].isNotEmpty()) "[ ] " else ""
        val line = "$indent$step$marker $box"
        return DictationText.Edit(lineStart, lineEnd, line, lineStart + line.length)
    }

    /**
     * Return at the end of a list item starts the next item with the same marker (numbers count up, checkboxes start
     * unchecked). Return on an item with nothing after its marker moves it out a level, under its parent's list, or
     * ends the list when it is already at the edge, leaving an empty line.
     */
    fun newLine(text: String, caret: Int): DictationText.Edit? {
        if (caret > text.length) return null
        val lineStart = text.lastIndexOf('\n', caret - 1) + 1
        val lineEnd = text.indexOf('\n', caret).let { if (it < 0) text.length else it }
        // Only at the end of the line: return in the middle of an item just breaks it.
        if (text.substring(caret, lineEnd).isNotBlank()) return null
        val line = text.substring(lineStart, caret)
        val match = listItem.find(line) ?: return null
        if (line.substring(match.range.last + 1).isBlank()) {
            val parent = parentOf(text, lineStart, match.groupValues[1].length)
                ?: return DictationText.Edit(lineStart, lineEnd, "", lineStart)
            val item = next(parent, unchecked = true)
            return DictationText.Edit(lineStart, lineEnd, item, lineStart + item.length)
        }
        val next = "\n" + next(match, unchecked = true)
        return DictationText.Edit(caret, caret, next, caret + next.length)
    }

    /** The marker that follows [item]'s: the same bullet, or the next number, with its indent, gap and checkbox. */
    private fun next(item: MatchResult, unchecked: Boolean): String {
        val (indent, bullet, number, delimiter, gap) = item.destructured
        val marker = if (number.isNotEmpty()) "${number.toLong() + 1}$delimiter" else bullet
        val box = if (item.groupValues[6].isNotEmpty() && unchecked) "[ ] " else ""
        return "$indent$marker$gap$box"
    }

    /** The nearest list item above [lineStart] that is less indented than [indent], before a blank line ends the list. */
    private fun parentOf(text: String, lineStart: Int, indent: Int): MatchResult? {
        if (indent == 0) return null
        var end = lineStart - 1
        while (end > 0) {
            val start = text.lastIndexOf('\n', end - 1) + 1
            val line = text.substring(start, end)
            if (line.isBlank()) return null
            val match = listItem.find(line)
            if (match != null && match.groupValues[1].length < indent) return match
            end = start - 1
        }
        return null
    }

    private val contractions = mapOf(
        "dont" to "don't", "cant" to "can't", "wont" to "won't", "isnt" to "isn't", "arent" to "aren't",
        "wasnt" to "wasn't", "werent" to "weren't", "doesnt" to "doesn't", "didnt" to "didn't", "hasnt" to "hasn't",
        "havent" to "haven't", "hadnt" to "hadn't", "couldnt" to "couldn't", "shouldnt" to "shouldn't",
        "wouldnt" to "wouldn't", "mustnt" to "mustn't", "neednt" to "needn't", "aint" to "ain't",
        "im" to "I'm", "ive" to "I've", "i" to "I", "youre" to "you're", "youve" to "you've", "youll" to "you'll",
        "youd" to "you'd", "theyre" to "they're", "theyve" to "they've", "theyll" to "they'll", "theyd" to "they'd",
        "weve" to "we've", "shes" to "she's", "thats" to "that's", "whats" to "what's", "wheres" to "where's",
        "whos" to "who's", "theres" to "there's", "heres" to "here's", "itll" to "it'll", "thatll" to "that'll",
        "wouldve" to "would've", "couldve" to "could've", "shouldve" to "should've", "mightve" to "might've",
        "mustve" to "must've", "yall" to "y'all",
    )

    /**
     * The word just typed, when it is a contraction written without its apostrophe ("dont", "im"), with the
     * apostrophe put back and "i" made "I". Words that are words without one ("its", "were", "ill", "well") are left
     * alone. Called as a space, return or punctuation ends the word; [curly] uses ’.
     */
    fun contraction(text: String, caret: Int, curly: Boolean = false): DictationText.Edit? {
        if (caret > text.length) return null
        var start = caret
        while (start > 0 && text[start - 1].isLetter()) start--
        if (start == caret || (start > 0 && text[start - 1] in "'’`/\\@#_-")) return null
        // Not inside code, where words are names.
        if (inCode(text, start)) return null
        val word = text.substring(start, caret)
        var fixed = contractions[word.lowercase()] ?: return null
        if (word.all { it.isUpperCase() } && word.length > 1) fixed = fixed.uppercase()
        else if (word[0].isUpperCase()) fixed = fixed.replaceFirstChar { it.uppercase() }
        if (curly) fixed = fixed.replace('\'', '’')
        if (fixed == word) return null
        return DictationText.Edit(start, caret, fixed, start + fixed.length)
    }

    private val fence = Regex("""^[ \t]{0,3}(```|~~~)""")

    /** Whether [at] is inside code: a fenced block (an odd number of fence lines above it) or `inline code` on its line. */
    fun inCode(text: String, at: Int): Boolean {
        val lineStart = text.lastIndexOf('\n', at - 1) + 1
        val fences = text.substring(0, lineStart).split('\n').count { fence.containsMatchIn(it) }
        if (fences % 2 == 1) return true
        return text.substring(lineStart, at).count { it == '`' } % 2 == 1
    }

    /** A straight quote typed as a curly one: opening after a space, a bracket or the start of a line, else closing. */
    fun smartQuote(text: String, caret: Int, quote: Char): DictationText.Edit? {
        if (quote != '\'' && quote != '"' || caret > text.length) return null
        // Code keeps straight quotes.
        if (inCode(text, caret)) return null
        val before = text.getOrNull(caret - 1)
        val opening = before == null || before.isWhitespace() || before in "([{“‘—–-/"
        val curled = when (quote) {
            '"' -> if (opening) '“' else '”'
            else -> if (opening) '‘' else '’'
        }
        return DictationText.Edit(caret, caret, curled.toString(), caret + 1)
    }

    /**
     * The edit a tap at [offset] makes when it lands on a checklist item's checkbox (or its bullet): the box is ticked
     * or cleared. Null for a tap anywhere else.
     */
    fun toggleTask(text: String, offset: Int): DictationText.Edit? {
        if (offset < 0 || offset > text.length) return null
        val lineStart = text.lastIndexOf('\n', offset - 1) + 1
        val lineEnd = text.indexOf('\n', lineStart).let { if (it < 0) text.length else it }
        // A checklist written inside a code example is text, not a list to tick.
        if (inCode(text, lineStart)) return null
        val match = task.find(text.substring(lineStart, lineEnd)) ?: return null
        val box = match.groups[1]!!.range.first + lineStart
        // The marker and the box, and the space after it, count as the box: a finger is wider than one character.
        if (offset > lineStart + match.range.last + 2) return null
        val ticked = text[box] != ' '
        return DictationText.Edit(box, box + 1, if (ticked) " " else "x", -1)
    }

    /** Whether the line [offset] is on is a ticked checklist item, to draw it done. */
    fun ticked(line: String): Boolean = task.find(line)?.groupValues?.get(1)?.let { it != " " } == true

    /**
     * The lines of the list item [offset] is on, with the items nested under it, as logical line numbers, or null when
     * that line isn't a list item.
     */
    fun item(text: String, offset: Int): IntRange? {
        val lines = text.split('\n')
        val at = text.substring(0, offset.coerceIn(0, text.length)).count { it == '\n' }
        if (inCode(text, lineStart(text, at))) return null
        val match = listItem.find(lines[at]) ?: return null
        val indent = match.groupValues[1].length
        var last = at
        while (last + 1 < lines.size) {
            val line = lines[last + 1]
            val child = listItem.find(line)
            val nested = if (child != null) child.groupValues[1].length > indent
                else line.isNotBlank() && line.takeWhile { it == ' ' || it == '\t' }.length > indent
            if (!nested) break
            last++
        }
        return at..last
    }

    /**
     * Moves the lines [block] so they take the place of line [to], the others shifting up or down to make room. Returns
     * the new text and where its first line now starts.
     */
    fun move(text: String, block: IntRange, to: Int): Pair<String, Int>? {
        val lines = text.split('\n').toMutableList()
        if (block.first < 0 || block.last >= lines.size || to < 0 || to >= lines.size || to in block) return null
        val moving = lines.subList(block.first, block.last + 1).toList()
        repeat(moving.size) { lines.removeAt(block.first) }
        val at = if (to > block.last) to - moving.size + 1 else to
        lines.addAll(at, moving)
        val start = lines.take(at).sumOf { it.length + 1 }
        return lines.joinToString("\n") to start
    }

    /** The offset at which logical line [line] starts. */
    fun lineStart(text: String, line: Int): Int {
        var at = 0
        repeat(line) { at = text.indexOf('\n', at).let { if (it < 0) return text.length else it + 1 } }
        return at
    }

    /** The word around [offset], for a long press to select. Empty at a space. */
    fun word(text: String, offset: Int): IntRange {
        val at = offset.coerceIn(0, text.length)
        var start = at
        var end = at
        fun part(c: Char) = c.isLetterOrDigit() || c in "'’_-"
        while (start > 0 && part(text[start - 1])) start--
        while (end < text.length && part(text[end])) end++
        return start until end
    }
}
