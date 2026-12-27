package run.otso.core

import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.ext.task.list.items.TaskListItemsExtension
import org.commonmark.node.AbstractVisitor
import org.commonmark.node.HtmlBlock
import org.commonmark.parser.Parser
import org.commonmark.renderer.html.HtmlRenderer
import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode

/**
 * A post's text as Otso's own server reads it for social copies (`publicationForPost` in plugin-delivery): the words with
 * no markers, and a line break after each block.
 */
internal object OtsoText {
    private val extensions = listOf(TablesExtension.create(), StrikethroughExtension.create(), TaskListItemsExtension.create())
    private val parser = Parser.builder().extensions(extensions).build()
    private val renderer = HtmlRenderer.builder().extensions(extensions).build()

    private val dropped = setOf("script", "style", "svg", "math", "template", "form", "object", "embed")
    private val lines = setOf("p", "div", "li", "br", "h1", "h2", "h3", "h4", "blockquote", "pre", "section", "article", "tr")

    fun fromHtml(html: String): String = tidy(read(Jsoup.parseBodyFragment(html).body()))

    /** The server's Markdown renderer (marked) breaks lines in fewer places than this one, and each break is a line here. */
    fun fromMarkdown(markdown: String): String {
        val document = parser.parse(markdown)
        // It keeps the empty line after a block of HTML, though.
        document.accept(object : AbstractVisitor() {
            override fun visit(block: HtmlBlock) { block.literal += "\n\n" }
        })
        val body = Jsoup.parseBodyFragment(renderer.render(document).replace("<br />\n", "<br>").replace("<li>\n", "<li>")).body()
        for (list in body.select("li > ul, li > ol")) {
            val before = list.previousSibling() as? TextNode ?: continue
            if (before.wholeText.isNotBlank() || (before.previousSibling() as? Element)?.normalName() !in lines) before.text(before.wholeText.removeSuffix("\n"))
        }
        return tidy(read(body))
    }

    private fun read(node: Node): String {
        if (node is TextNode) return node.wholeText
        if (node !is Element || node.normalName() in dropped) return ""
        val text = node.childNodes().joinToString("") { read(it) }
        return if (node.normalName() in lines) "$text\n" else text
    }

    private fun tidy(text: String) = text.replace(Regex("[ \\t]+"), " ").replace(Regex(" *\\n *"), "\n").replace(Regex("\\n{3,}"), "\n\n").trim()
}
