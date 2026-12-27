package run.otso.core

import java.net.URLEncoder
import java.text.Normalizer
import java.time.LocalDate
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.ext.task.list.items.TaskListItemsExtension
import org.commonmark.parser.Parser
import org.commonmark.renderer.html.HtmlRenderer
import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode

/**
 * The social text a server writes for a post when the person wrote none, worked out the same way, so an app can show
 * exactly what each network will get.
 *
 * A server that names a property for each network fills in a template with {title}, {text}, {link} and {more}: {more} is
 * the link only when the text is cut. Without one of its own to show, that template is [TEMPLATE], so a post that fits is
 * posted whole with no link. Otso's own server has no templates: it cuts the title and text as one, always ends with the
 * link, and reads the post's text its own, simpler way ([OtsoText]).
 */
object SocialDefault {
    const val TEMPLATE = "{title}\n\n{text}\n\n{more}"
    private const val BLUESKY_BYTES = 3000

    /** The text for one network. [text] is null when not even a cut one fits, so the server can't post it. */
    data class Copy(val text: String?, val link: String, val shortened: Boolean, val count: Int, val wholeCount: Int) {
        /** Whether the link to the post is at the end. */
        val linked: Boolean get() = text != null && (text == link || text.endsWith("\n$link"))
        /** The text without the link at its end, for showing the link another way. */
        val body: String get() = if (linked) text!!.removeSuffix(link).trimEnd() else text.orEmpty()
    }

    fun copy(draft: Draft, service: SocialService, support: ThreadSupport?, link: String): Copy {
        val limit = support?.limit(service) ?: service.limit
        val text = text(draft, support)
        if (!templated(support)) return joined(draft.title, text, link, service, limit)
        val template = support?.templates?.get(service.key)?.takeIf { usable(it) } ?: TEMPLATE
        return fill(template, draft.title, text, link, service, limit)
    }

    private fun fits(copy: String, count: Int, service: SocialService, limit: Int) =
        count <= limit && (service != SocialService.BLUESKY || copy.toByteArray().size <= BLUESKY_BYTES)

    /**
     * As Otso's own server writes it (`syndicationText` in otso-core): title and text cut as one, so a title too long for
     * the network is cut too. It measures by plain characters, even for Mastodon.
     */
    private fun joined(title: String, text: String, link: String, service: SocialService, limit: Int): Copy {
        val source = listOf(title, text).filter { it.isNotEmpty() }.joinToString("\n\n").trim()
        val ends = SocialText.graphemeEnds(source)
        fun cut(length: Int) = when (length) {
            0 -> link
            ends.size -> "$source\n\n$link"
            else -> source.substring(0, ends[length - 1]) + "…\n\n$link"
        }
        fun fits(copy: String) = fits(copy, SocialText.graphemes(copy), service, limit)
        val wholeCount = SocialText.graphemes(cut(ends.size))
        if (!fits(link)) return Copy(null, link, true, wholeCount, wholeCount)
        var length = ends.size
        if (!fits(cut(length))) {
            var high = length - 1
            length = 0
            while (length < high) {
                val middle = (length + high + 1) / 2
                if (fits(cut(middle))) length = middle else high = middle - 1
            }
        }
        val copy = cut(length)
        return Copy(copy, link, length < ends.size, SocialText.graphemes(copy), wholeCount)
    }

    private fun templated(support: ThreadSupport?) = support != null && (support.networkProperties.isNotEmpty() || support.templates.isNotEmpty())

    private val place = Regex("\\{(title|text|link|more)\\}")
    private fun usable(template: String) = template.isNotBlank() && template.length <= 500 && place.containsMatchIn(template)

    private fun fill(template: String, title: String, text: String, link: String, service: SocialService, limit: Int): Copy {
        val body = text.trim()
        fun render(text: String, more: String) = render(template, mapOf("title" to title.trim(), "text" to text, "link" to link, "more" to more))
        fun count(copy: String) = SocialText.count(copy, service)
        fun fits(copy: String) = fits(copy, count(copy), service, limit)
        fun result(copy: String?, shortened: Boolean, whole: Int) = Copy(copy, link, shortened, copy?.let(::count) ?: whole, whole)
        val whole = render(body, "").ifEmpty { link }
        val wholeCount = count(whole)
        if (fits(whole)) return result(whole, false, wholeCount)
        if ("{text}" !in template) return result(render("", link).takeIf { it.isNotEmpty() && fits(it) }, true, wholeCount)
        val ends = SocialText.graphemeEnds(body)
        fun cut(length: Int) = render(if (length == 0) "" else body.substring(0, ends[length - 1]).trimEnd() + "…", link)
        if (!fits(cut(0))) return result(null, true, wholeCount)
        var low = 0
        var high = ends.size
        while (low < high) {
            val middle = (low + high + 1) / 2
            if (fits(cut(middle))) low = middle else high = middle - 1
        }
        return result(cut(low), true, wholeCount)
    }

    /** Fills in the places. A line whose places are all empty leaves no gap, and the post's own text is kept as it is. */
    private fun render(template: String, places: Map<String, String>): String {
        val names = listOf("title", "text", "link", "more")
        fun mark(name: String) = ('\ue000' + names.indexOf(name)).toString()
        return template.replace(Regex("[\ue000-\ue003]"), "")
            .replace(place) { if (places.getValue(it.groupValues[1]).isBlank()) "" else mark(it.groupValues[1]) }
            .replace(Regex("(?m)^[ \\t]+|[ \\t]+$"), "").replace(Regex("[ \\t]{2,}"), " ").replace(Regex("\\n{3,}"), "\n\n").trim()
            .replace(Regex("[\ue000-\ue003]")) { m ->
                places.getValue(names[m.value[0] - '\ue000']).replace(Regex("(?m)[ \\t]+$"), "").replace(Regex("\\n{3,}"), "\n\n")
            }
    }

    // The post's address

    /**
     * The address the post will likely get: the site, the date and the slug, or the one the server makes from the title or
     * the first words. The server decides, and adds a number when the address is taken.
     */
    fun link(draft: Draft, support: ThreadSupport?, site: String?, today: LocalDate = LocalDate.now()): String {
        val base = (site?.takeIf { it.isNotBlank() } ?: "https://example.com").trimEnd('/')
        val date = Regex("^\\d{4}-\\d{2}-\\d{2}").find(draft.published)?.value ?: today.toString()
        val slug = draft.slug.trim().ifEmpty {
            // Otso's own server ends every slug with eight characters nobody can know yet.
            if (templated(support)) slug(draft.title, draft.content) else listOf(slugify(draft.title, 80), "x".repeat(8)).filter { it.isNotEmpty() }.joinToString("-")
        }.ifEmpty { "x".repeat(8) }
        return "$base/${date.replace('-', '/')}/${URLEncoder.encode(slug, "UTF-8").replace("+", "%20")}/"
    }

    private fun slugify(value: String, max: Int = 120): String =
        Normalizer.normalize(value, Normalizer.Form.NFKC).lowercase().replace(Regex("[^\\p{L}\\p{N}]+"), "-").trimStart('-').take(max).trimEnd('-')

    private fun plainWords(value: String): String = value
        .replace(Regex("<[^>]*>"), " ").replace(Regex("(\\p{L})['’](\\p{L})"), "$1$2")
        .replace(Regex("!\\[[^\\]]*\\]\\([^)]*\\)"), " ").replace(Regex("\\[([^\\]]*)\\]\\([^)]*\\)"), "$1")
        .replace(Regex("\\bhttps?://\\S+", RegexOption.IGNORE_CASE), " ").replace(Regex("&[a-z]+;|&#\\d+;", RegexOption.IGNORE_CASE), " ")
        .replace(Regex("[*_`~#>|]"), " ")

    /** At most 60 characters, cut between words. */
    private fun wordCut(slug: String): String {
        if (slug.length <= 60) return slug
        val end = slug.take(61).lastIndexOf('-')
        return slug.take(if (end > 0) end else 60).trimEnd('-')
    }

    private fun slug(title: String, text: String): String = wordCut(slugify(plainWords(title))).ifEmpty {
        wordCut(slugify(plainWords(text).split(Regex("\\s+")).filter { slugify(it).isNotEmpty() }.take(5).joinToString(" ")))
    }

    // The post's text as readers see it

    private val extensions = listOf(TablesExtension.create(), StrikethroughExtension.create(), TaskListItemsExtension.create())
    private val parser = Parser.builder().extensions(extensions).build()
    private val renderer = HtmlRenderer.builder().extensions(extensions).softbreak("<br>\n").build()

    /** The last text read, since a composer asks for the same one several times while it draws. */
    @Volatile private var last: Pair<List<Any>, String>? = null

    /**
     * The text the server reads from the post. One with templates keeps lists' markers and code's backticks; Otso's own
     * server keeps only the words.
     */
    fun text(draft: Draft, support: ThreadSupport?): String {
        // An article's pictures have no text, and one not uploaded yet would be all its bytes.
        val content = Payload.content(draft.copy(attachments = emptyList()))
        val templated = templated(support)
        val key = listOf(draft.kind, draft.format, content, templated)
        last?.let { (known, text) -> if (known == key) return text }
        val text = when {
            !templated && draft.isHTML -> OtsoText.fromHtml(content)
            !templated && Payload.isMarkdown(draft) -> OtsoText.fromMarkdown(content)
            draft.isHTML -> readable(content, "-")
            Payload.isMarkdown(draft) -> readable(renderer.render(parser.parse(content)), typedBullet.find(content)?.groupValues?.get(1) ?: "-")
            else -> content.replace(Regex("[ \\t]+"), " ").replace(Regex(" *\\n *"), "\n").replace(Regex("\\n{3,}"), "\n\n").trim()
        }
        last = key to text
        return text
    }

    /** The marker the first list was typed with, which the text keeps. */
    private val typedBullet = Regex("(?m)^[ \\t]*(?:>[ \\t]*)*([*+-])[ \\t]+(?![*_-][ \\t]*(?:[*_-][ \\t]*)+$)\\S")

    private val skipped = setOf("script", "style", "template", "noscript", "head", "title")
    private val blocks = setOf(
        "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "hr", "table", "thead", "tbody", "tfoot", "tr", "section",
        "article", "aside", "header", "footer", "figure", "figcaption", "details", "summary", "dl", "dt", "dd", "address", "main", "nav",
    )

    private fun readable(html: String, bullet: String): String =
        Reader(bullet).parts(Jsoup.parseBodyFragment(html).body()).joinToString("\n\n").replace(Regex("\\n{3,}"), "\n\n").trim()

    private class Reader(private val bullet: String) {
        private fun inline(node: Node): String {
            if (node is TextNode) return node.wholeText.replace(Regex("[ \\t\\n\\r\\u000c]+"), " ")
            if (node !is Element || node.normalName() in skipped) return ""
            when (node.normalName()) {
                "br" -> return "\n"
                "input" -> return if (node.attr("type") != "checkbox") "" else if (node.hasAttr("checked")) "[x] " else "[ ] "
            }
            val text = node.childNodes().joinToString("") { inline(it) }
            return when {
                text.isBlank() -> text
                node.normalName() == "code" -> "`$text`"
                node.normalName() == "del" || node.normalName() == "s" -> "~~${text.trim()}~~"
                else -> text
            }
        }

        /** The blocks inside a node, each as its text, with loose text between them as blocks of its own. */
        fun parts(node: Element): List<String> {
            val found = mutableListOf<String>()
            val run = StringBuilder()
            fun flush() {
                val text = run.toString().replace(Regex("[ \\t]+"), " ").replace(Regex(" *\\n *"), "\n").trim()
                if (text.isNotEmpty()) found += text
                run.clear()
            }
            for (child in node.childNodes()) {
                if (child is Element && child.normalName() in blocks) { flush(); found += block(child) } else run.append(inline(child))
            }
            flush()
            return found
        }

        private fun block(node: Element): List<String> {
            val text = when (node.normalName()) {
                "ul", "ol" -> list(node)
                "table" -> node.select("tr").map { row -> row.children().map { parts(it).joinToString(" ").replace('\n', ' ') } }
                    .filter { cells -> cells.any { it.isNotEmpty() } }.joinToString("\n") { it.joinToString(" | ") }
                "hr" -> "---"
                "pre" -> node.wholeText().trimStart('\n').trimEnd()
                "blockquote" -> parts(node).joinToString("\n\n").split('\n').joinToString("\n") { if (it.isEmpty()) ">" else "> $it" }
                "dl" -> parts(node).joinToString("\n")
                else -> return parts(node)
            }
            return if (text.isEmpty()) emptyList() else listOf(text)
        }

        private fun list(node: Element): String {
            var number = node.attr("start").toIntOrNull() ?: 1
            return node.children().filter { it.normalName() == "li" }.joinToString("\n") { item ->
                val marker = if (node.normalName() == "ol") "${number++}. " else "$bullet "
                (marker + parts(item).joinToString("\n").replace(Regex("\\n(?=[^\\n])"), "\n" + " ".repeat(marker.length))).trimEnd()
            }
        }
    }
}
