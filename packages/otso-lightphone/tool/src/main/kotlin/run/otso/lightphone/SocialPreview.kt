package run.otso.lightphone

import run.otso.core.SocialService
import run.otso.core.SocialText

/** How a Bluesky or Mastodon post will read, for the social text screen to show before it's sent. */
object SocialPreview {
    /**
     * The site's own text as it will be posted: the post's title and text, cut at a word and ended with … when it and
     * the [link] back don't fit in [limit]. The link itself isn't included; it goes after.
     */
    fun shortened(source: String, link: String, limit: Int, service: SocialService): String {
        val text = source.trim()
        fun fits(candidate: String) = SocialText.count(if (candidate.isEmpty()) link else "$candidate\n\n$link", service) <= limit
        if (fits(text)) return text
        // The most words that fit with the ellipsis, found by halving: an article can be thousands of words.
        val ends = Regex("\\S+").findAll(text).map { it.range.last + 1 }.toList()
        var low = 0
        var high = ends.size
        while (low < high) {
            val mid = (low + high + 1) / 2
            if (fits(text.substring(0, ends[mid - 1]).trimEnd(',', ';', ':', '—', '-') + "…")) low = mid else high = mid - 1
        }
        if (low == 0) return "…"
        return text.substring(0, ends[low - 1]).trimEnd(',', ';', ':', '—', '-') + "…"
    }

    /** A link shown short, as a tag: the site and the start of the path. */
    fun tag(link: String): String {
        val bare = link.removePrefix("https://").removePrefix("http://").trimEnd('/')
        return if (bare.length <= 28) bare else bare.take(27) + "…"
    }
}
