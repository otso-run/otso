package run.otso.lightphone

import org.automerge.AmValue
import org.automerge.Cursor
import org.automerge.Document
import org.automerge.NewValue
import org.automerge.ObjectId
import org.automerge.ObjectType
import org.automerge.Read
import org.automerge.Transaction
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import run.otso.core.ContentFormat
import run.otso.core.SocialCopy
import run.otso.core.DraftDocs
import run.otso.core.PostKind
import run.otso.core.TextDiff

/** A draft as the list shows it. */
data class DraftSummary(
    val id: String, val title: String, val body: String, val kind: String, val modified: Long,
    val tags: List<String> = emptyList(),
    /** Where the draft goes in the person's own order, the same on every device: the highest first. */
    val position: Double = modified.toDouble(),
    /** The published post this draft edits, or null for a new post. */
    val edits: String? = null,
) {
    /** The title, or else the first line of the text. */
    val heading: String get() = title.ifBlank { body.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty() }.ifBlank { "Empty draft" }
}

/**
 * The parts of a draft's Automerge document this phone writes: the title, the text, the type, and single post settings
 * in `meta` ([setMeta]). Every write touches only its own key, so an edit on the phone can't undo or drop what the
 * other apps wrote (fields, pictures, social text).
 *
 * The document's shape is the drafts hub's (packages/otso-drafts-hub): `id`, `type`, `title` and `body` (collaborative
 * text), `meta`, `created`, `modified` and `deleted`. Callers hold the document's lock.
 */
object DraftText {
    private val root = ObjectId.ROOT

    /** What NEW starts when no type is chosen. */
    const val NEW_KIND = "article"

    /**
     * A new draft of [type]. Like every app, the device that makes a draft writes its fields in its own first change, so the hub
     * never holds two first versions of one draft.
     */
    fun create(doc: Document, id: String, format: ContentFormat = ContentFormat.MARKDOWN, type: String = NEW_KIND, now: Long = System.currentTimeMillis()) {
        doc.startTransaction().use { tx ->
            tx.set(root, "id", id)
            tx.set(root, "type", type)
            tx.set(root, "title", ObjectType.TEXT)
            tx.set(root, "body", ObjectType.TEXT)
            val meta = tx.set(root, "meta", ObjectType.MAP)
            // The format as the other apps mark it: Quill's content type for Markdown, `html` for HTML.
            // An article can't be plain text, so it takes the nearest format it can have.
            when (PostKind.fromRaw(type)?.let { format.fitted(it) } ?: format) {
                ContentFormat.MARKDOWN -> tx.set(tx.set(meta, "fields", ObjectType.MAP), CONTENT_TYPE, MARKDOWN)
                ContentFormat.HTML -> tx.set(meta, "html", true)
                ContentFormat.PLAIN -> Unit
            }
            tx.set(root, "created", NewValue.integer(now))
            tx.set(root, "modified", NewValue.integer(now))
            tx.commit()
        }
    }

    fun title(doc: Read): String = text(doc, "title")
    fun body(doc: Read): String = text(doc, "body")

    fun summary(doc: Document, id: String): DraftSummary? {
        if (DraftDocs.isEmpty(doc) || DraftDocs.isDeleted(doc)) return null
        val kind = (doc.get(root, "type").orElse(null) as? AmValue.Str)?.value ?: "note"
        val modified = DraftDocs.modified(doc)
        return DraftSummary(id, title(doc), body(doc), kind, modified, tags(doc), DraftDocs.position(doc) ?: modified.toDouble(), edits(doc))
    }

    private fun edits(doc: Read): String? {
        val meta = (doc.get(root, "meta").orElse(null) as? AmValue.Map)?.id ?: return null
        return when (val value = doc.get(meta, "edits").orElse(null)) {
            is AmValue.Str -> value.value
            is AmValue.Text -> doc.text(value.id).orElse("")
            else -> ""
        }.ifBlank { null }
    }

    fun tags(doc: Read): List<String> {
        val meta = (doc.get(root, "meta").orElse(null) as? AmValue.Map)?.id ?: return emptyList()
        return when (val value = doc.get(meta, "tags").orElse(null)) {
            is AmValue.List -> strings(doc, value.id)
            is AmValue.Str -> value.value.split(',')
            else -> emptyList()
        }.map(String::trim).filter(String::isNotEmpty)
    }

    private fun strings(doc: Read, list: ObjectId): List<String> = (0L until doc.length(list)).mapNotNull { i ->
        when (val item = doc.get(list, i).orElse(null)) {
            is AmValue.Str -> item.value
            is AmValue.Text -> doc.text(item.id).orElse("")
            else -> null
        }
    }

    /** The draft's kind of post (note, article, …), the one thing besides the text the phone changes. */
    fun type(doc: Read): String = (doc.get(root, "type").orElse(null) as? AmValue.Str)?.value ?: "note"

    fun setType(doc: Document, type: String, now: Long = System.currentTimeMillis()) {
        if (type(doc) == type) return
        doc.startTransaction().use { tx ->
            tx.set(root, "type", type)
            tx.set(root, "modified", NewValue.integer(now))
            tx.commit()
        }
    }

    /**
     * Sets one of the post's settings in `meta`, as the other apps write it: a string, a list of strings, or nothing to
     * remove it. Only that key is written, so the other devices' settings and social text stay as they are.
     */
    fun setMeta(doc: Document, key: String, value: Any?, now: Long = System.currentTimeMillis()) {
        val wanted = when (value) {
            is String -> value.trim().ifEmpty { null }
            is List<*> -> value.filterIsInstance<String>().map(String::trim).filter(String::isNotEmpty).ifEmpty { null }
            else -> null
        }
        doc.startTransaction().use { tx ->
            val meta = (tx.get(root, "meta").orElse(null) as? AmValue.Map)?.id
            val existing = meta?.let { tx.get(it, key).orElse(null) }
            val current: Any? = when (existing) {
                is AmValue.Str -> existing.value
                is AmValue.Text -> tx.text(existing.id).orElse("")
                is AmValue.List -> strings(tx, existing.id)
                else -> null
            }
            if (current == wanted || (existing == null && wanted == null)) { tx.rollback(); return }
            val id = meta ?: tx.set(root, "meta", ObjectType.MAP)
            when (wanted) {
                null -> tx.delete(id, key)
                is String -> tx.set(id, key, wanted)
                is List<*> -> {
                    val list = tx.set(id, key, ObjectType.LIST)
                    wanted.forEachIndexed { i, item -> tx.insert(list, i.toLong(), item as String) }
                }
            }
            tx.set(root, "modified", NewValue.integer(now))
            tx.commit()
        }
    }

    /**
     * Sets the format the text is written in, as the other apps mark it: `fields.p3k-content-type` for Markdown and
     * `html` for HTML. Only those two keys are written.
     */
    fun setFormat(doc: Document, format: ContentFormat, now: Long = System.currentTimeMillis()) {
        doc.startTransaction().use { tx ->
            val meta = (tx.get(root, "meta").orElse(null) as? AmValue.Map)?.id
            val fields = meta?.let { (tx.get(it, "fields").orElse(null) as? AmValue.Map)?.id }
            val markdown = fields?.let { (tx.get(it, CONTENT_TYPE).orElse(null) as? AmValue.Str)?.value } == MARKDOWN
            val html = meta?.let { tx.get(it, "html").orElse(null) }.let { it is AmValue.Bool && it.value }
            val current = when { html -> ContentFormat.HTML; markdown -> ContentFormat.MARKDOWN; else -> ContentFormat.PLAIN }
            if (current == format) { tx.rollback(); return }
            val m = meta ?: tx.set(root, "meta", ObjectType.MAP)
            if (format == ContentFormat.HTML) tx.set(m, "html", true) else if (html) tx.delete(m, "html")
            if (format == ContentFormat.MARKDOWN) tx.set(fields ?: tx.set(m, "fields", ObjectType.MAP), CONTENT_TYPE, MARKDOWN)
            else if (markdown) tx.delete(fields!!, CONTENT_TYPE)
            tx.set(root, "modified", NewValue.integer(now))
            tx.commit()
        }
    }

    private const val CONTENT_TYPE = "p3k-content-type"
    private const val MARKDOWN = "text/markdown"

    /**
     * Writes the post's own Bluesky and Mastodon text (`social-copy`, as iOS and Android keep it), or `{}` when there is
     * none, so clearing it reaches the other devices too.
     */
    fun setSocialCopy(doc: Document, copy: SocialCopy?, now: Long = System.currentTimeMillis()) {
        val wanted = copy?.takeUnless { it.isEmpty }?.toJson() ?: JsonObject(emptyMap())
        doc.startTransaction().use { tx ->
            val meta = (tx.get(root, "meta").orElse(null) as? AmValue.Map)?.id ?: tx.set(root, "meta", ObjectType.MAP)
            putJson(tx, meta, "social-copy", wanted)
            tx.set(root, "modified", NewValue.integer(now))
            tx.commit()
        }
    }

    /** Whether a device posted the draft: then typing into it doesn't bring it back. */
    private fun postedIn(tx: Transaction): Boolean = when (val value = tx.get(root, "posted").orElse(null)) {
        is AmValue.Int -> value.value > 0
        is AmValue.UInt -> value.value > 0
        is AmValue.F64 -> value.value > 0
        else -> false
    }

    private fun putJson(tx: Transaction, obj: ObjectId, key: String, value: JsonElement) {
        when (value) {
            is JsonObject -> { val id = tx.set(obj, key, ObjectType.MAP); value.forEach { (k, v) -> putJson(tx, id, k, v) } }
            is JsonArray -> {
                val id = tx.set(obj, key, ObjectType.LIST)
                value.forEachIndexed { i, item ->
                    when (item) {
                        is JsonPrimitive -> if (item.isString) tx.insert(id, i.toLong(), item.content) else tx.insert(id, i.toLong(), item.booleanOrNull ?: false)
                        else -> Unit
                    }
                }
            }
            is JsonPrimitive -> when {
                value.isString -> tx.set(obj, key, value.content)
                value.booleanOrNull != null -> tx.set(obj, key, value.booleanOrNull!!)
                else -> tx.set(obj, key, value.content)
            }
        }
    }

    /** Makes the title read [wanted], splicing only what differs. Returns true when it changed anything. */
    fun setTitle(doc: Document, wanted: String, now: Long = System.currentTimeMillis()) = set(doc, "title", wanted, now)

    /** Makes the text read [wanted], splicing only what differs. Returns true when it changed anything. */
    fun setBody(doc: Document, wanted: String, now: Long = System.currentTimeMillis()) = set(doc, "body", wanted, now)

    private fun set(doc: Document, key: String, wanted: String, now: Long): Boolean {
        doc.startTransaction().use { tx ->
            val existing = tx.get(root, key).orElse(null)
            val changed = when (existing) {
                is AmValue.Text -> {
                    val current = tx.text(existing.id).orElse("")
                    val splice = TextDiff.splice(current, wanted)
                    if (splice != null) {
                        // Automerge counts Unicode code points here.
                        tx.spliceText(existing.id, current.codePointCount(0, splice.start).toLong(),
                            current.codePointCount(splice.start, splice.start + splice.removed).toLong(), splice.inserted)
                    }
                    splice != null
                }
                else -> {
                    // A scalar title from an older writer, or none: it becomes text, as the other apps write it.
                    if (existing is AmValue.Str && existing.value == wanted) false
                    else if (existing == null && wanted.isEmpty()) false
                    else {
                        val created = tx.set(root, key, ObjectType.TEXT)
                        if (wanted.isNotEmpty()) tx.spliceText(created, 0, 0, wanted)
                        true
                    }
                }
            }
            if (!changed) { tx.rollback(); return false }
            tx.set(root, "modified", NewValue.integer(now))
            // Typing into a draft another device deleted brings it back, as on the other apps. A posted one stays gone.
            if (tx.get(root, "deleted").orElse(null).let { it is AmValue.Bool && it.value } && !postedIn(tx)) tx.set(root, "deleted", false)
            tx.commit()
            return true
        }
    }

    /**
     * Where [offset] (a position in the body as Kotlin counts it) is, for other devices: an Automerge cursor, which
     * stays with its character as the text changes, and the position in Unicode code points as Automerge counts them.
     * The end of the text has no character to hold on to, so it goes as a position alone.
     */
    fun cursorAt(doc: Read, offset: Int): Pair<String?, Int> {
        val body = doc.get(root, "body").orElse(null) as? AmValue.Text ?: return null to 0
        val text = doc.text(body.id).orElse("")
        val index = text.codePointCount(0, offset.coerceIn(0, text.length))
        val length = text.codePointCount(0, text.length)
        val cursor = if (index < length) runCatching { doc.makeCursor(body.id, index.toLong()).toString() }.getOrNull() else null
        return cursor to index
    }

    /** A position another device sent, as an offset into the body now, or null if it can't be placed. */
    fun offsetOf(doc: Read, cursor: String?, index: Int?): Int? {
        val body = doc.get(root, "body").orElse(null) as? AmValue.Text ?: return null
        val text = doc.text(body.id).orElse("")
        val length = text.codePointCount(0, text.length)
        val at = cursor?.let { runCatching { doc.lookupCursorIndex(body.id, Cursor.fromString(it)).toInt() }.getOrNull() }
            ?: index ?: return null
        return text.offsetByCodePoints(0, at.coerceIn(0, length))
    }

    /** A place in the body between two letters, to be found again ([find]) after other devices' changes. */
    class Place internal constructor(internal val before: String?, internal val after: String?, internal val index: Int)

    /** Remembers the place [offset] in the body by the letters on both sides of it. */
    fun hold(doc: Read, offset: Int): Place {
        val body = doc.get(root, "body").orElse(null) as? AmValue.Text ?: return Place(null, null, 0)
        val text = doc.text(body.id).orElse("")
        val index = text.codePointCount(0, offset.coerceIn(0, text.length))
        val length = text.codePointCount(0, text.length)
        fun cursor(at: Int) = if (at in 0 until length) runCatching { doc.makeCursor(body.id, at.toLong()).toString() }.getOrNull() else null
        return Place(cursor(index - 1), cursor(index), index)
    }

    /**
     * Where [place] is in the body now: right after the letter that was before it. If that letter is gone, it is
     * wherever the letter after it went. Text another device put exactly there comes after the place.
     */
    fun find(doc: Read, place: Place): Int {
        val body = doc.get(root, "body").orElse(null) as? AmValue.Text ?: return 0
        val text = doc.text(body.id).orElse("")
        val length = text.codePointCount(0, text.length)
        fun lookup(cursor: String?) = cursor?.let { runCatching { doc.lookupCursorIndex(body.id, Cursor.fromString(it)).toInt() }.getOrNull() }
        val before = if (place.index == 0) 0 else lookup(place.before)?.plus(1)
        val after = lookup(place.after) ?: length
        // A cursor on a deleted letter gives the next one left, so the place would come out one too far.
        val at = if (before == null) after else minOf(before, after)
        return text.offsetByCodePoints(0, at.coerceIn(0, length))
    }

    private fun text(doc: Read, key: String): String = when (val value = doc.get(root, key).orElse(null)) {
        is AmValue.Text -> doc.text(value.id).orElse("")
        is AmValue.Str -> value.value
        else -> ""
    }
}
