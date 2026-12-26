package run.otso.core

/** Replaces the text from [start] until [end] with [text], and puts the caret at [caret]. */
data class TextEdit(val start: Int, val end: Int, val text: String, val caret: Int) {
    fun apply(source: String): String = source.replaceRange(start, end, text)
}

/** Someone to mention or a post to link to, offered while writing. Picking it makes [edit]. */
data class Suggestion(val title: String, val detail: String, val edit: TextEdit)

/**
 * Links to the site's own posts, written like a wiki's: `[[` and part of a post's name offers the posts it could be.
 * Picking one, or closing the brackets on a post's exact name, turns it into an ordinary link, so nothing that reads
 * the post later needs to know about wiki links. Keep the rules the same as OtsoKit's PostLinks.
 */
class PostLinks(posts: List<Post>) {
    private class Entry(val post: Post, val label: String) {
        val name = Post.fold(label)
        val words = Post.fold(post.text.take(400))
    }

    // Likes, photos without words and the like have no name to type. A draft has no address to link to yet.
    private val entries by lazy { posts.filter { !it.isDraft }.mapNotNull { post -> label(post).takeIf { it.isNotEmpty() }?.let { Entry(post, it) } } }

    /** The link being typed at the caret: from its `[[` to the caret. [label] is what follows a `|`. */
    data class Query(val start: Int, val end: Int, val name: String, val label: String?)

    /** Posts that match what was typed, best first: names that start with it, then names with a word that does, then text. */
    fun matching(name: String, limit: Int = 8): List<Post> {
        val query = Post.fold(name.trim())
        if (query.isEmpty()) return entries.take(limit).map { it.post }
        val terms = query.split(Regex("\\s+"))
        return entries.mapNotNull { entry ->
            val rank = when {
                entry.name.startsWith(query) -> 0
                terms.all { startsWord(entry.name, it) } -> 1
                terms.all { it in entry.name } -> 2
                terms.all { startsWord(entry.words, it) } -> 3
                else -> return@mapNotNull null
            }
            rank to entry.post
        }.sortedBy { it.first }.take(limit).map { it.second } // Stable, so the newest stay first.
    }

    /** What to offer at the caret, or nothing when no link is being typed there. */
    fun suggestions(text: String, caret: Int, markdown: Boolean, limit: Int = 8): List<Suggestion> {
        val query = query(text, caret) ?: return emptyList()
        return matching(query.name, limit).map { Suggestion(label(it), path(it.url), insert(text, query, it, markdown)) }
    }

    /** The edit for brackets just closed on the exact name of one post, or null. */
    fun closed(text: String, caret: Int, markdown: Boolean): TextEdit? {
        if (caret < 2 || caret > text.length || !text.startsWith("]]", caret - 2)) return null
        val query = query(text, caret - 2) ?: return null
        val name = Post.fold(query.name.trim())
        val post = entries.filter { it.name == name }.takeIf { name.isNotEmpty() }?.singleOrNull()?.post ?: return null
        return insert(text, query, post, markdown)
    }

    companion object {
        /** The post's name, or its first words when it has none. */
        fun label(post: Post): String {
            val name = post.name.trim().replace(Regex("\\s+"), " ")
            if (name.isNotEmpty()) return name
            val line = post.text.trim().lineSequence().first().trim().replace(Regex("\\s+"), " ")
            if (line.length <= 60) return line
            val cut = line.take(60)
            return cut.substringBeforeLast(' ', cut.dropLast(if (cut.last().isHighSurrogate()) 1 else 0)).trimEnd(',', ';', ':', '.', ' ') + "…"
        }

        fun query(text: String, caret: Int): Query? {
            if (caret < 2 || caret > text.length) return null
            val line = text.lastIndexOf('\n', caret - 1) + 1
            val start = text.lastIndexOf("[[", caret - 2)
            if (start < line) return null
            // `![[` embeds a file in Obsidian, and `[[ ` is a shell test.
            if (start > 0 && text[start - 1] == '!') return null
            val typed = text.substring(start + 2, caret)
            if (typed.startsWith(" ") || typed.length > 200 || ']' in typed || '[' in typed) return null
            val bar = typed.indexOf('|')
            return if (bar < 0) Query(start, caret, typed, null) else Query(start, caret, typed.substring(0, bar), typed.substring(bar + 1).trim().ifEmpty { null })
        }

        /** The link that replaces what was typed: Markdown, or in plain text only the address. */
        fun insert(text: String, query: Query, post: Post, markdown: Boolean): TextEdit {
            val end = if (text.startsWith("]]", query.end)) query.end + 2 else query.end
            val link = if (markdown) markdown(query.label ?: label(post), post.url) else post.url
            return TextEdit(query.start, end, link, query.start + link.length)
        }

        /** A Markdown link whose label and address can't end it early. */
        fun markdown(label: String, url: String): String {
            val name = label.replace("\\", "\\\\").replace("[", "\\[").replace("]", "\\]")
            return "[$name](${url.replace("(", "%28").replace(")", "%29").replace(" ", "%20")})"
        }

        private fun startsWord(text: String, term: String): Boolean {
            var at = text.indexOf(term)
            while (at >= 0) {
                if (at == 0 || !text[at - 1].isLetterOrDigit()) return true
                at = text.indexOf(term, at + 1)
            }
            return false
        }

        private fun path(url: String) = runCatching { java.net.URI(url).path }.getOrNull().orEmpty().trimEnd('/')
    }
}
