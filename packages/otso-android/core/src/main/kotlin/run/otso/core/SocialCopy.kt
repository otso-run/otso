package run.otso.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import java.net.URI
import java.text.BreakIterator
import java.util.Locale

/**
 * Text written for a new post's copies on Bluesky and Mastodon. Left empty, the server writes its own: the post's
 * text, shortened to fit, with a link back. A port of OtsoKit's SocialCopy.swift.
 * https://github.com/otso-run/otso/blob/main/specs/protocols/micropub-syndication-threads.md
 */
@Serializable
data class SocialCopy(
    /** The thread every network gets, one entry per post, while [separate] is off. */
    val shared: List<String> = emptyList(),
    /** Each network's own thread, keyed by syndication target uid, while [separate] is on. */
    val targets: Map<String, List<String>> = emptyMap(),
    /** Whether each network has its own text. */
    val separate: Boolean = false,
    /** Whether the last post ends with a link to the post, which the server fills in. */
    val linkBack: Boolean = true,
) {
    /** The posts written for a target, as edited. Empty means the server's default text. */
    fun posts(uid: String): List<String> = if (separate) targets[uid].orEmpty() else shared

    /** Sets the posts for a target, or for every network while shared (or when [uid] is null). */
    fun setting(posts: List<String>, uid: String?): SocialCopy =
        if (separate && uid != null) copy(targets = targets + (uid to posts)) else copy(shared = posts)

    /** True when no network has written text, so the server writes its own. */
    val isEmpty: Boolean get() = if (separate) targets.values.all { written(it) == null } else written(shared) == null

    /** A problem that stops the post being sent, such as an empty post in the middle of a thread. */
    fun problem(uids: List<String>, support: ThreadSupport): String? {
        for (uid in if (separate) uids else listOf(uids.firstOrNull().orEmpty())) {
            val posts = written(posts(uid)) ?: continue
            if (posts.any { it.isEmpty() }) return "Every post of the thread needs text, or remove the empty one."
            if (posts.size > support.maxPosts) return "A thread can have at most ${support.maxPosts} posts."
        }
        return null
    }

    /**
     * The post properties that carry the written text, for the targets chosen. A network with nothing written is
     * left out, so it gets the server's text.
     */
    fun properties(uids: List<String>, support: ThreadSupport): Map<String, JsonElement> {
        fun values(posts: List<String>): JsonElement? {
            val written = written(posts)?.toMutableList() ?: return null
            if (linkBack && support.linkPlaceholder != null) written[written.size - 1] += "\n\n" + support.linkPlaceholder
            return JsonArray(written.map(::JsonPrimitive))
        }
        if (uids.isEmpty()) return emptyMap()
        if (!separate) return values(shared)?.let { mapOf(support.property to it) }.orEmpty()
        val properties = linkedMapOf<String, JsonElement>()
        for (uid in uids) {
            val property = support.targetProperties[uid] ?: continue
            values(targets[uid].orEmpty())?.let { properties[property] = it }
        }
        return properties
    }

    /** As the drafts hub and other devices keep it (`social-copy`). */
    fun toJson(): JsonObject = JsonObject(mapOf(
        "shared" to JsonArray(shared.map(::JsonPrimitive)),
        "targets" to JsonObject(targets.toSortedMap().mapValues { JsonArray(it.value.map(::JsonPrimitive)) }),
        "separate" to JsonPrimitive(separate),
        "link-back" to JsonPrimitive(linkBack),
    ))

    companion object {
        /** Stands for the post's address until the server knows it. */
        const val DEFAULT_PLACEHOLDER = "{link}"

        /** The written posts, trimmed, or null when every post is empty. */
        fun written(posts: List<String>): List<String>? {
            val trimmed = posts.map { it.trim() }
            return if (trimmed.any { it.isNotEmpty() }) trimmed else null
        }

        /** Reads `social-copy`; an empty object means no written text. */
        fun fromJson(o: JsonObject): SocialCopy? {
            if (o.isEmpty()) return null
            fun strings(e: JsonElement?) = (e as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
            return SocialCopy(
                shared = strings(o["shared"]),
                targets = (o["targets"] as? JsonObject).orEmpty().mapValues { strings(it.value) },
                separate = (o["separate"] as? JsonPrimitive)?.booleanOrNull ?: false,
                linkBack = (o["link-back"] as? JsonPrimitive)?.booleanOrNull ?: true,
            )
        }
    }
}

/** The social networks Otso can write syndication text for. */
enum class SocialService(val key: String, val title: String, val limit: Int) {
    BLUESKY("bluesky", "Bluesky", 300), MASTODON("mastodon", "Mastodon", 500);

    companion object {
        /** The network a syndication target posts to, from its service, user, name or uid. */
        fun of(target: SyndicationTarget): SocialService? {
            target.user?.let { user -> ofAccountLink(user)?.let { return it } }
            val words = listOf(target.service.orEmpty(), target.name, target.uid).joinToString(" ").lowercase()
            return when {
                "bluesky" in words || "bsky" in words -> BLUESKY
                "mastodon" in words || ofAccountLink(target.uid) == MASTODON -> MASTODON
                else -> null
            }
        }

        /** A profile or post link: `bsky.app/profile/<handle>/…` or `https://<instance>/@<user>/…`. */
        private fun ofAccountLink(value: String): SocialService? {
            val uri = runCatching { URI(value.trim()) }.getOrNull() ?: return null
            val host = uri.host?.lowercase().orEmpty()
            val parts = uri.rawPath.orEmpty().split('/').filter { it.isNotEmpty() }
            return when {
                host == "bsky.app" && parts.size >= 2 && parts[0] == "profile" -> BLUESKY
                host.isNotEmpty() && parts.firstOrNull()?.let { it.startsWith("@") && it.length > 1 && '@' !in it.drop(1) } == true -> MASTODON
                host.isNotEmpty() && parts.size >= 2 && parts[0] == "users" -> MASTODON
                else -> null
            }
        }
    }
}

/** A chosen syndication target on a network whose characters Otso counts. */
data class SocialDestination(val target: SyndicationTarget, val service: SocialService) {
    val uid: String get() = target.uid

    companion object {
        /** The chosen targets that post to Bluesky or Mastodon, in the server's order. */
        fun chosen(uids: List<String>, targets: List<SyndicationTarget>): List<SocialDestination> =
            targets.filter { it.uid in uids }.mapNotNull { t -> SocialService.of(t)?.let { SocialDestination(t, it) } }
    }
}

/** A server's support for sending a post's social copy as a thread, from `syndication-thread` in `q=config`. */
@Serializable
data class ThreadSupport(
    /** The post property that holds the thread. */
    val property: String = "syndication-thread",
    /** The post property that places photos on posts of the thread. */
    val photoProperty: String = "syndication-photo-post",
    val maxPosts: Int = 20,
    val maxPhotosPerPost: Int = 4,
    /** Characters per post on each network the server names, keyed by network, such as "bluesky". */
    val limits: Map<String, Int> = emptyMap(),
    /** The property holding one target's own thread, keyed by target uid, when the server takes one. */
    val targetProperties: Map<String, String> = emptyMap(),
    /** What stands for the post's address in written text, when the server fills it in. */
    val linkPlaceholder: String? = null,
    /** The property holding one network's own thread, keyed by network, from servers that name networks, not targets. */
    val networkProperties: Map<String, String> = emptyMap(),
    /** The template the server writes each network's text from, keyed by network, when it says (see [SocialDefault]). */
    val templates: Map<String, String> = emptyMap(),
) {
    /** The most one post can hold on a network, as the server says, else the network's own limit. */
    fun limit(service: SocialService): Int = limits[service.key] ?: service.limit

    /** Whether each network can be given its own text: the server names a property for each target. */
    fun separates(uids: List<String>): Boolean = uids.isNotEmpty() && uids.all { it in targetProperties }

    /** With a property for each target whose network the server named one for. */
    fun resolving(targets: List<SyndicationTarget>): ThreadSupport =
        if (networkProperties.isEmpty()) this
        else copy(targetProperties = targets.mapNotNull { t -> networkProperties[SocialService.of(t)?.key]?.let { t.uid to it } }.toMap() + targetProperties)

    companion object {
        fun parse(value: JsonElement?): ThreadSupport? {
            val o = value as? JsonObject ?: return null
            fun number(e: JsonElement?): Int? = (e as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() && it > 0 }?.toInt()
            fun string(e: JsonElement?): String? = (e as? JsonPrimitive)?.takeIf { it.isString }?.content?.ifEmpty { null }
            fun strings(e: JsonElement?) = (e as? JsonObject).orEmpty().mapNotNull { (k, v) -> string(v)?.let { k to it } }.toMap()
            val defaults = ThreadSupport()
            return ThreadSupport(
                property = string(o["property"]) ?: defaults.property,
                photoProperty = string(o["photo-property"]) ?: defaults.photoProperty,
                maxPosts = maxOf(1, number(o["max-posts"]) ?: defaults.maxPosts),
                maxPhotosPerPost = number(o["max-photos-per-post"]) ?: defaults.maxPhotosPerPost,
                limits = (o["limits"] as? JsonObject).orEmpty().mapNotNull { (k, v) -> number((v as? JsonObject)?.get("characters"))?.let { k.lowercase() to it } }.toMap(),
                targetProperties = strings(o["target-properties"]),
                linkPlaceholder = string(o["link-placeholder"]),
                networkProperties = strings(o["network-properties"]).mapKeys { it.key.lowercase() },
                templates = strings(o["templates"]).mapKeys { it.key.lowercase() },
            )
        }
    }
}

/** Counting text as Bluesky and Mastodon do. */
object SocialText {
    private val link = Regex("https?://\\S+")
    private val mention = Regex("@([\\w.-]+)@[\\w.-]+")

    /** Characters as the network counts them (grapheme clusters). Mastodon counts every link as 23 and a mention as its username. */
    fun count(text: String, service: SocialService): Int {
        var counted = text
        if (service == SocialService.MASTODON) {
            counted = link.replace(counted, "x".repeat(23))
            counted = mention.replace(counted, "@$1")
        }
        return graphemes(counted)
    }

    /** Characters in one written post, counting the link back the server adds to the last one. */
    fun count(text: String, service: SocialService, linking: String?): Int {
        val trimmed = text.trim()
        if (linking == null) return count(trimmed, service)
        return count(if (trimmed.isEmpty()) linking else "$trimmed\n\n$linking", service)
    }

    /**
     * What the server writes when nothing is written: the post's title and text, and a link back. The count is of
     * that whole text, so it can run over: then the server shortens it with …
     */
    fun defaultCount(title: String, text: String, link: String, service: SocialService): Int {
        val source = listOf(title, text).map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n\n")
        return count(if (source.isEmpty()) link else "$source\n\n$link", service)
    }

    /** An address as long as the post's will likely be, for counting before the post exists: the site, a date path and a slug. */
    fun likelyLink(site: String?): String {
        val base = (site?.takeIf { it.isNotBlank() } ?: "https://example.com").trimEnd('/')
        return "$base/2026/12/01/${"x".repeat(24)}/"
    }

    /**
     * Characters as people see them (extended grapheme clusters), so 👋🏽 counts as one. `\X` follows Unicode's
     * rules on every JDK and on Android; BreakIterator splits emoji modifiers on Java 17.
     */
    private val grapheme = Regex("\\X")
    internal fun graphemes(text: String): Int = if (text.isEmpty()) 0 else grapheme.findAll(text).count()

    /** Where each character ends, for cutting text between them. */
    internal fun graphemeEnds(text: String): List<Int> = grapheme.findAll(text).map { it.range.last + 1 }.toList()
}

/** How a draft's social text is counted: each network's limit, and the link back the server adds. */
data class SocialCounter(val support: ThreadSupport?, val link: String) {
    fun limit(service: SocialService): Int = support?.limit(service) ?: service.limit

    /** Whether the last post of a written thread counts the link the server adds. */
    fun linking(copy: SocialCopy?): Boolean = (copy ?: SocialCopy()).linkBack && support?.linkPlaceholder != null

    /** The count on the network the text is closest to outgrowing, with that network's limit. */
    fun tightest(text: String, linking: Boolean, list: List<SocialDestination>): Pair<Int, Int> =
        list.map { SocialText.count(text, it.service, if (linking) link else null) to limit(it.service) }
            .maxByOrNull { it.first.toDouble() / it.second } ?: (0 to 0)

    fun fits(text: String, linking: Boolean = false, list: List<SocialDestination>): Boolean =
        tightest(text, linking, list).let { it.first <= it.second }

    /** The server's own text for one network, as it will be posted. */
    fun default(draft: Draft, service: SocialService): SocialDefault.Copy = SocialDefault.copy(draft, service, support, link)

    /** What the server's own text would count on one network, before it shortens it. */
    fun defaultCount(draft: Draft, service: SocialService): Int = default(draft, service).wholeCount

    /** What would make a network refuse its copy, which the server only finds out after the post is up. */
    fun problem(draft: Draft, list: List<SocialDestination>): String? {
        val copy = draft.socialCopy ?: SocialCopy()
        copy.problem(list.map { it.uid }, support ?: ThreadSupport())?.let { return it }
        for (d in list) {
            val written = SocialCopy.written(copy.posts(d.uid))
            if (written == null) {
                if (default(draft, d.service).text == null) return "The title is too long for ${d.service.title}. Write its text yourself, or don’t share it there."
                continue
            }
            // A link that doesn't fit moves to a post of its own, so only the written text counts.
            val over = written.maxOf { SocialText.count(it, d.service) } - limit(d.service)
            if (over > 0) return "The ${d.service.title} text is $over ${if (over == 1) "character" else "characters"} too long."
        }
        return null
    }

    /** The default text's count, or the longest written post's, against the network's limit. */
    fun summary(draft: Draft, destination: SocialDestination): Pair<Int, Int> {
        val limit = limit(destination.service)
        val copy = draft.socialCopy ?: SocialCopy()
        val posts = SocialCopy.written(copy.posts(destination.uid)) ?: return defaultCount(draft, destination.service) to limit
        val linking = linking(copy)
        val counts = posts.indices.map { SocialText.count(posts[it], destination.service, if (linking && it == posts.size - 1) link else null) }
        return (counts.maxOrNull() ?: 0) to limit
    }

    /** Splits text into posts that fit every network the thread goes to, keeping room for the link back. */
    fun split(text: String, linking: Boolean, list: List<SocialDestination>): List<String> =
        ThreadSplitter.splitReserving(text, reservingLink = if (linking) link else null) { fits(it, list = list) }.ifEmpty { listOf("") }
}

object ThreadSplitter {
    /**
     * Splits text into posts that each fit [fits], at paragraphs, then sentences, then words. A link back, when
     * given, ends the last post, or becomes a post of its own when it doesn't fit.
     */
    fun split(text: String, link: String? = null, fits: (String) -> Boolean): List<String> {
        val source = text.trim()
        val posts = if (source.isEmpty()) mutableListOf() else pack(source, 0, fits).toMutableList()
        if (!link.isNullOrEmpty()) {
            val last = posts.lastOrNull()
            if (last != null && fits("$last\n\n$link")) posts[posts.size - 1] = "$last\n\n$link" else posts += link
        }
        return posts
    }

    /**
     * Splits a new post's text for a thread whose last post the server ends with a link, so the room the link
     * takes is kept free.
     */
    fun splitReserving(text: String, reservingLink: String?, fits: (String) -> Boolean): List<String> {
        if (reservingLink == null) return split(text, fits = fits)
        val posts = split(text, fits = fits).toMutableList()
        val last = posts.removeLastOrNull() ?: return emptyList()
        // The last post must still fit once the link is added; when it doesn't, split it again with that room kept.
        val fitsWithLink = { post: String -> fits("$post\n\n$reservingLink") }
        posts += if (fitsWithLink(last)) listOf(last) else split(last, fits = fitsWithLink)
        return posts
    }

    private val separators = listOf("\n\n", " ", " ")

    private fun units(text: String, level: Int): List<String> {
        val pieces = when (level) {
            0 -> text.replace(Regex("\\n[ \\t]*\\n\\s*"), "\n\n").split("\n\n")
            1 -> sentences(text)
            else -> text.split(Regex("\\s+"))
        }
        return pieces.map { it.trim() }.filter { it.isNotEmpty() }
    }

    private fun sentences(text: String): List<String> {
        val it = BreakIterator.getSentenceInstance(Locale.ROOT)
        it.setText(text)
        val result = mutableListOf<String>()
        var start = it.first()
        var end = it.next()
        while (end != BreakIterator.DONE) { result += text.substring(start, end); start = end; end = it.next() }
        return result.ifEmpty { listOf(text) }
    }

    private fun pack(text: String, level: Int, fits: (String) -> Boolean): List<String> {
        if (fits(text)) return listOf(text)
        if (level >= 3) return hardSplit(text, fits)
        val separator = separators[level]
        val posts = mutableListOf<String>()
        var current = ""
        for (unit in units(text, level)) {
            val joined = if (current.isEmpty()) unit else current + separator + unit
            if (fits(joined)) { current = joined; continue }
            if (current.isNotEmpty()) { posts += current; current = "" }
            if (fits(unit)) current = unit
            else {
                val pieces = pack(unit, level + 1, fits).toMutableList()
                current = pieces.removeLastOrNull().orEmpty()
                posts += pieces
            }
        }
        if (current.isNotEmpty()) posts += current
        return posts
    }

    /** A word longer than a post, cut by characters. */
    private fun hardSplit(text: String, fits: (String) -> Boolean): List<String> {
        val posts = mutableListOf<String>()
        var current = ""
        for (match in Regex("\\X").findAll(text)) {
            val character = match.value
            if (fits(current + character)) current += character
            else { if (current.isNotEmpty()) posts += current; current = character }
        }
        if (current.isNotEmpty()) posts += current
        return posts
    }
}

/** The whole text the server builds the default social copy from: the title and the body as it reads them. */
fun Draft.socialSource(support: ThreadSupport?): String =
    listOf(title, SocialDefault.text(this, support)).map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n\n")
