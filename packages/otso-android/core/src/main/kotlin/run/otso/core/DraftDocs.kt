package run.otso.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull
import org.automerge.AmValue
import org.automerge.ChangeHash
import org.automerge.Document
import org.automerge.NewValue
import org.automerge.ObjectId
import org.automerge.ObjectType
import org.automerge.Transaction

/**
 * A draft as an Automerge document, the form the drafts hub keeps and syncs (packages/otso-drafts-hub).
 *
 * The document holds `id`, `type`, `title` and `body` (both collaborative text, so two devices typing into the same
 * draft merge character by character), `meta` (every other front matter key, written as the Markdown file writes
 * them: `tags`, `syndicate-to`, `fields`, `legs`, `attachments` and so on), `created`, `modified`, `deleted` and, once
 * the draft was moved in the person's own order, `position` ([DraftOrder]).
 * The edit baseline ([Draft.original]) and attachment bytes stay on the device.
 */
object DraftDocs {
    private val root = ObjectId.ROOT

    /** The front matter keys a draft writes, other than type and title, as [DraftExport.markdown] writes them. */
    fun meta(draft: Draft): JsonObject {
        val meta = linkedMapOf<String, JsonElement>()
        fun add(key: String, value: String) { if (value.isNotBlank()) meta[key] = JsonPrimitive(value) }
        add("target", draft.target)
        if (draft.tagList.isNotEmpty()) meta["tags"] = JsonArray(draft.tagList.map(::JsonPrimitive))
        add("slug", draft.slug)
        add("published", draft.published)
        add("visibility", draft.visibility)
        add("channel", draft.channel)
        add("location", draft.location)
        if (draft.syndication.isNotEmpty()) meta["syndicate-to"] = JsonArray(draft.syndication.map(::JsonPrimitive))
        if (draft.remoteDraft) meta["post-status"] = JsonPrimitive("draft")
        if (draft.isHTML) meta["html"] = JsonPrimitive(true)
        val fields = draft.fields.filter { it.value.isNotEmpty() }.toSortedMap()
        if (fields.isNotEmpty()) meta["fields"] = JsonObject(fields.mapValues { JsonPrimitive(it.value) })
        if (draft.legs.isNotEmpty()) meta["legs"] = JsonArray(draft.legs.map { leg ->
            JsonObject(listOf("transit-type" to leg.transitType, "operator" to leg.operatorName, "number" to leg.number, "origin" to leg.origin,
                "destination" to leg.destination, "departure" to leg.departure, "arrival" to leg.arrival)
                .filter { it.second.isNotEmpty() }.associate { it.first to JsonPrimitive(it.second) })
        })
        if (draft.attachments.isNotEmpty()) meta["attachments"] = JsonArray(draft.attachments.zip(files(draft)).map { (attachment, file) ->
            JsonObject(buildMap {
                put("file", JsonPrimitive(file))
                put("type", JsonPrimitive(attachment.mimeType))
                if (attachment.alt.isNotEmpty()) put("alt", JsonPrimitive(attachment.alt))
                attachment.remoteURL?.let { put("url", JsonPrimitive(it)) }
            })
        })
        // Custom text for Bluesky and Mastodon. Always written, as {} when there is none, so clearing it reaches the
        // other devices; only a client that doesn't know it leaves the key out.
        meta["social-copy"] = draft.socialCopy?.toJson() ?: JsonObject(emptyMap())
        draft.editURL?.let { add("edits", it) }
        draft.accountURL?.let { add("site", it) }
        return JsonObject(meta)
    }

    /** Each attachment's file in the folder, which also names it in the document. */
    /** Each attachment's file, the key that names it in a document. */
    fun files(draft: Draft): List<String> = DraftExport.paths(draft, "").attachments

    /**
     * Changes [doc] to hold [draft], with the smallest edits: text changes become splices, and a meta key is only
     * written when its value differs. Returns true when anything changed.
     *
     * A deleted draft only comes back when [draft] changes something: an open composer saving the very contents
     * another device deleted must not undo that deletion. A posted draft never comes back.
     *
     * Bringing a document another app wrote into the form this one writes (an empty `fields` left out, say) isn't an
     * edit either: when the draft last changed stays as it was.
     */
    fun write(doc: Document, draft: Draft, now: Long = System.currentTimeMillis()): Boolean {
        val fresh = isEmpty(doc)
        val edited = fresh || read(doc, draft.id)?.let(::fingerprint) != fingerprint(draft)
        var changed = false
        doc.startTransaction().use { tx ->
            fun scalar(key: String, value: String) {
                if (str(tx.get(root, key).orElse(null)) != value) { tx.set(root, key, value); changed = true }
            }
            scalar("id", draft.id)
            scalar("type", draft.kind.raw)
            changed = text(tx, "title", draft.title, fresh) or changed
            changed = text(tx, "body", draft.content, fresh) or changed

            val existing = tx.get(root, "meta").orElse(null) as? AmValue.Map
            val metaId = existing?.id ?: tx.set(root, "meta", ObjectType.MAP).also { changed = true }
            val current = existing?.let { json(tx, it) as? JsonObject } ?: JsonObject(emptyMap())
            // No social text only needs saying to clear some: adding {} where there is none would be an edit nobody made.
            val wanted = JsonObject(meta(draft).filterNot { (key, value) -> key == "social-copy" && key !in current && value == JsonObject(emptyMap()) })
            changed = update(tx, metaId, current, wanted) or changed

            if (edited && changed && tx.get(root, "deleted").orElse(null).let { it is AmValue.Bool && it.value } && (number(tx.get(root, "posted").orElse(null)) ?: 0) <= 0) {
                tx.set(root, "deleted", false)
            }
            if (tx.get(root, "created").orElse(null) == null) { tx.set(root, "created", NewValue.integer(now)); changed = true }
            if (edited && changed) tx.set(root, "modified", NewValue.integer(now))
            // Moving a draft in the list isn't an edit: when it last changed stays as it was.
            draft.position?.let { if (it != position(tx)) { tx.set(root, "position", NewValue.f64(it)); changed = true } }
            if (changed) tx.commit() else tx.rollback()
        }
        return changed
    }

    /** Brings a deleted draft back exactly as the document holds it, other devices' last edits included. Not a posted one. */
    fun revive(doc: Document, now: Long = System.currentTimeMillis()) {
        if (!isDeleted(doc) || isPosted(doc)) return
        doc.startTransaction().use { tx ->
            tx.set(root, "deleted", false)
            tx.set(root, "modified", NewValue.integer(now))
            tx.commit()
        }
    }

    /** Marks the draft deleted, as the hub does for DELETE. Its history stays. */
    fun delete(doc: Document, now: Long = System.currentTimeMillis()) {
        doc.startTransaction().use { tx ->
            tx.set(root, "deleted", true)
            tx.set(root, "modified", NewValue.integer(now))
            tx.commit()
        }
    }

    /**
     * Marks the draft posted and deleted, as the hub does for `DELETE ?posted`. Unlike a plain delete, an edit made
     * afterwards on a device that hadn't heard can't bring it back.
     */
    fun post(doc: Document, now: Long = System.currentTimeMillis()) {
        doc.startTransaction().use { tx ->
            tx.set(root, "deleted", true)
            tx.set(root, "posted", NewValue.integer(now))
            tx.set(root, "modified", NewValue.integer(now))
            tx.commit()
        }
    }

    /** Whether a device posted the draft. It stays deleted: no device brings it back. */
    fun isPosted(doc: Document): Boolean = (number(doc.get(root, "posted").orElse(null)) ?: 0) > 0

    fun isEmpty(doc: Document): Boolean = doc.heads.isEmpty()
    fun isDeleted(doc: Document): Boolean = isDeleted(doc, null)
    private fun isDeleted(doc: Document, at: Array<ChangeHash>?): Boolean = get(doc, "deleted", at).let { it is AmValue.Bool && it.value }
    /** When the draft was last written to, in milliseconds since 1970, or 0. Of changes made apart on two devices, the later one. */
    fun modified(doc: Document): Long = modified(doc, null)
    private fun modified(doc: Document, at: Array<ChangeHash>?): Long = (if (at == null) doc.getAll(root, "modified") else doc.getAll(root, "modified", at)).orElse(null)?.values().orEmpty().mapNotNull(::number).maxOrNull() ?: 0

    /**
     * When someone last edited the draft on any device. Usually [modified], but an app that rewrites a draft in its own
     * form as it syncs can put the time of that sync there. So changes at the end of the history that left the draft
     * reading as it did before them are passed over.
     *
     * Automerge can fail inside while it goes back in a document's history, as `fork` does for some drafts edited on
     * more than one device. That document can't be used again, not even to save it, so this reads a copy, and reads it
     * as it was rather than forking it. If that fails too, the date is the one the draft was last written with.
     */
    fun edited(doc: Document): Long {
        val latest = modified(doc)
        val bytes = doc.save()
        return runCatching {
            val copy = Document.load(bytes)
            try { edited(copy, copy.heads) } finally { runCatching { copy.free() } }
        }.getOrNull()?.takeIf { it > 0 } ?: latest
    }

    /** [edited], on a copy nothing else uses. */
    private fun edited(copy: Document, heads: Array<ChangeHash>): Long {
        val parents = DraftHistory.parents(copy.encodeChangesSince(emptyArray()))
        val hashes = heads.associateBy(::hex).toMutableMap()
        fun contents(heads: Collection<ChangeHash>) = heads.toTypedArray().let { fingerprint(read(copy, "", null, it)) to isDeleted(copy, it) }
        var steps = 0
        while (steps < 50) {
            val before = hashes.keys.firstNotNullOfOrNull { head ->
                val deps = parents[head].orEmpty()
                if (deps.isEmpty()) return@firstNotNullOfOrNull null
                steps++
                // Against its own parents, not the draft as merged: an edit that lost to one made at the same time is still an edit.
                if (contents(listOf(hashes.getValue(head))) == contents(deps)) (hashes - head) + deps.associateBy(::hex) else null
            } ?: break
            hashes.clear()
            hashes += before
        }
        return hashes.values.maxOf { modified(copy, arrayOf(it)) }
    }

    /** When the draft was first written to its document, in milliseconds since 1970, or 0. */
    fun created(doc: Document): Long = number(doc.get(root, "created").orElse(null)) ?: 0

    /** Where the draft is in the person's own order ([DraftOrder]): where it was moved to, else when it was made. */
    fun position(doc: org.automerge.Read): Double? = decimal(doc.get(root, "position").orElse(null))
        ?: decimal(doc.get(root, "created").orElse(null))?.takeIf { it > 0 }

    /** Whether the draft was ever moved: it has a position of its own, not just the time it was made. */
    fun isPlaced(doc: org.automerge.Read): Boolean = decimal(doc.get(root, "position").orElse(null)) != null

    /** Moves the draft in the person's own order. That isn't an edit, so when it last changed stays as it was. */
    fun place(doc: Document, position: Double) {
        if (isEmpty(doc) || position(doc) == position) return
        doc.startTransaction().use { tx ->
            tx.set(root, "position", NewValue.f64(position))
            tx.commit()
        }
    }

    /** What a draft holds, apart from its id and when it was saved: two copies with the same fingerprint are the same draft. */
    fun fingerprint(draft: Draft): String {
        val d = draft.copy(id = "00000000-0000-4000-8000-000000000000")
        return JsonObject(mapOf("type" to JsonPrimitive(d.kind.raw), "title" to JsonPrimitive(d.title), "body" to JsonPrimitive(d.content),
            "meta" to meta(d))).toString()
    }

    /**
     * The draft [doc] holds, or null when it is empty. [local] is the same draft as this device has it: its edit
     * baseline, and the bytes of attachments it already has, are kept.
     */
    fun read(doc: Document, id: String, local: Draft? = null): Draft? = if (isEmpty(doc)) null else read(doc, id, local, null)

    /** The draft as [doc] holds it now, or as it held it [at] a point in its history. */
    private fun read(doc: Document, id: String, local: Draft?, at: Array<ChangeHash>?): Draft {
        val meta = (get(doc, "meta", at) as? AmValue.Map)?.let { json(doc, it, at) as? JsonObject } ?: JsonObject(emptyMap())
        fun value(key: String) = text(meta[key]).orEmpty()
        val localFiles = local?.let { files(it).zip(it.attachments).toMap() }.orEmpty()
        // One entry per file: the same picture moved on two devices at once is inserted twice (the next write tidies it).
        val attachments = (meta["attachments"] as? JsonArray).orEmpty().distinctBy { (it as? JsonObject)?.let { o -> text(o["file"]) } ?: it }.mapNotNull { entry ->
            val o = entry as? JsonObject ?: return@mapNotNull null
            val file = text(o["file"]) ?: return@mapNotNull null
            val type = text(o["type"]).orEmpty()
            val alt = text(o["alt"]).orEmpty()
            val url = text(o["url"])?.ifEmpty { null }
            localFiles[file]?.copy(alt = alt, remoteURL = url ?: localFiles[file]?.remoteURL)
                // Another device's attachment: its bytes stay there until it is uploaded, so only its address travels.
                ?: Attachment(id = attachmentId(file), data = ByteArray(0), filename = file.substringAfterLast('/'),
                    mimeType = type.ifEmpty { "application/octet-stream" }, alt = alt, remoteURL = url)
        }
        val legs = (meta["legs"] as? JsonArray).orEmpty().mapNotNull { entry ->
            val o = entry as? JsonObject ?: return@mapNotNull null
            fun v(key: String) = text(o[key]).orEmpty()
            Leg(transitType = v("transit-type").ifEmpty { "air" }, operatorName = v("operator"), number = v("number"),
                origin = v("origin"), destination = v("destination"), departure = v("departure"), arrival = v("arrival"))
        }
        val draft = Draft(
            id = str(get(doc, "id", at))?.ifEmpty { null } ?: id,
            kind = PostKind.fromRaw(str(get(doc, "type", at)).orEmpty()) ?: PostKind.NOTE,
            title = textOf(doc, "title", at),
            content = textOf(doc, "body", at),
            isHTML = (meta["html"] as? JsonPrimitive)?.let { it.booleanOrNull ?: (it.content == "true") } ?: false,
            target = value("target"),
            tags = list(meta["tags"]).joinToString(", "),
            slug = value("slug"),
            visibility = value("visibility"),
            channel = value("channel"),
            syndication = list(meta["syndicate-to"]),
            // A device that doesn't know custom social text leaves the key out: this device's own copy is kept then.
            socialCopy = (meta["social-copy"] as? JsonObject).let { if (it != null) SocialCopy.fromJson(it) else local?.socialCopy },
            location = value("location"),
            published = value("published"),
            remoteDraft = value("post-status") == "draft",
            fields = (meta["fields"] as? JsonObject).orEmpty().mapNotNull { (k, v) -> text(v)?.let { k to it } }.toMap().toSortedMap(),
            legs = local?.legs?.takeIf { same(it, legs) } ?: legs,
            attachments = attachments,
            editURL = value("edits").ifEmpty { null },
            original = local?.original,
            accountURL = value("site").ifEmpty { null },
            modified = modified(doc, at).takeIf { it > 0 } ?: local?.modified ?: System.currentTimeMillis(),
            position = position(doc) ?: local?.position,
        )
        return draft
    }

    /** Legs carry a local id; keep it when nothing else changed so the composer's list doesn't redraw. */
    private fun same(a: List<Leg>, b: List<Leg>) = a.size == b.size && a.zip(b).all { (x, y) -> x == y.copy(id = x.id) }

    /** An attachment named media/<draft>-<attachment>.<ext> keeps the attachment's id prefix, so its file name stays put. */
    private fun attachmentId(file: String): String {
        val random = java.util.UUID.randomUUID().toString().uppercase()
        val short = file.substringAfterLast('/').substringBeforeLast('.').substringAfterLast('-')
        return if (short.length == 8 && short.all { it in '0'..'9' || it.lowercaseChar() in 'a'..'f' }) short.uppercase() + random.drop(8) else random
    }

    fun heads(doc: Document): List<String> = doc.heads.map { hex(it) }
    fun hex(hash: ChangeHash): String = hash.bytes.joinToString("") { "%02x".format(it) }

    // Text

    /** A key of the document's root, now or [at] a point in its history. */
    private fun get(doc: Document, key: String, at: Array<ChangeHash>?): AmValue? =
        (if (at == null) doc.get(root, key) else doc.get(root, key, at)).orElse(null)

    private fun textOf(doc: Document, key: String, at: Array<ChangeHash>? = null): String = when (val value = get(doc, key, at)) {
        is AmValue.Text -> (if (at == null) doc.text(value.id) else doc.text(value.id, at)).orElse("")
        is AmValue.Str -> value.value
        else -> ""
    }

    /**
     * Where [offset] (a position in the body as Kotlin counts it, in UTF-16 units) is, for other devices: an Automerge
     * cursor, which stays with its character as the text changes, and the position in Unicode code points, as the
     * hub's presence frames count it. The end of the text has no character to hold on to, so it goes as a position alone.
     */
    fun cursorAt(doc: Document, offset: Int): Pair<String?, Int> {
        val value = doc.get(root, "body").orElse(null)
        val text = textOf(doc, "body")
        val clamped = offset.coerceIn(0, text.length).let { if (it > 0 && it < text.length && Character.isLowSurrogate(text[it])) it - 1 else it }
        val index = text.codePointCount(0, clamped)
        val length = text.codePointCount(0, text.length)
        val cursor = if (value is AmValue.Text && index < length) runCatching { doc.makeCursor(value.id, index.toLong()).toString() }.getOrNull() else null
        return cursor to index
    }

    /** A position another device sent ([cursorAt]'s pair), as an offset into the body now, or null if it can't be placed. */
    fun offsetOf(doc: Document, cursor: String?, index: Int?): Int? {
        val value = doc.get(root, "body").orElse(null)
        val text = textOf(doc, "body")
        val length = text.codePointCount(0, text.length)
        val found = if (cursor != null && value is AmValue.Text) {
            runCatching { doc.lookupCursorIndex(value.id, org.automerge.Cursor.fromString(cursor)).toInt() }.getOrNull()
        } else null
        val at = found ?: index ?: return null
        return text.offsetByCodePoints(0, at.coerceIn(0, length))
    }

    /**
     * Makes the text at [key] read [wanted], splicing only the part that differs. Text another app left out stays out
     * while it is empty, unless the document is [fresh].
     */
    private fun text(tx: Transaction, key: String, wanted: String, fresh: Boolean): Boolean {
        val existing = tx.get(root, key).orElse(null)
        if (existing == null && wanted.isEmpty() && !fresh) return false
        val id = (existing as? AmValue.Text)?.id
        if (id == null) {
            val created = tx.set(root, key, ObjectType.TEXT)
            if (wanted.isNotEmpty()) tx.spliceText(created, 0, 0, wanted)
            return true
        }
        val current = tx.text(id).orElse("")
        val splice = TextDiff.splice(current, wanted) ?: return false
        // Automerge counts Unicode code points here.
        tx.spliceText(id, current.codePointCount(0, splice.start).toLong(),
            current.codePointCount(splice.start, splice.start + splice.removed).toLong(), splice.inserted)
        return true
    }

    // Meta values

    /**
     * Makes the map [obj] (now [current]) hold [wanted], writing only what differs. A nested map is updated key by
     * key and a list of pictures entry by entry rather than replaced, so two devices changing different `fields`,
     * or different pictures, at the same time both keep their change.
     */
    private fun update(tx: Transaction, obj: ObjectId, current: JsonObject, wanted: JsonObject): Boolean {
        var changed = false
        for (key in current.keys - wanted.keys) { tx.delete(obj, key); changed = true }
        for ((key, value) in wanted) {
            val now = current[key]
            if (now == value) continue
            val existing = tx.get(obj, key).orElse(null)
            when {
                value is JsonObject && now is JsonObject && existing is AmValue.Map -> changed = update(tx, existing.id, now, value) or changed
                value is JsonArray && existing is AmValue.List && keyed(value) != null -> changed = updateList(tx, existing.id, value) or changed
                else -> { put(tx, obj, key, value); changed = true }
            }
        }
        return changed
    }

    /** The `file` of each entry, when every entry is an object with a distinct one, as in `attachments`. */
    private fun keyed(items: JsonArray): List<String>? {
        val keys = items.map { ((it as? JsonObject)?.get("file") as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null }
        return keys.takeIf { it.toSet().size == it.size }
    }

    /** Makes the list [list] hold [wanted] (entries told apart by `file`), deleting, inserting and updating entries in place. */
    private fun updateList(tx: Transaction, list: ObjectId, wanted: JsonArray): Boolean {
        val keys = keyed(wanted) ?: return false
        fun fileAt(i: Long): String? = (tx.get(list, i).orElse(null) as? AmValue.Map)?.let { str(tx.get(it.id, "file").orElse(null)) }
        var changed = false
        val seen = HashSet<String>()
        var i = 0L
        while (i < tx.length(list)) {
            val file = fileAt(i)
            if (file != null && file in keys && seen.add(file)) i++ else { tx.delete(list, i); changed = true }
        }
        wanted.forEachIndexed { index, item ->
            val at = index.toLong()
            val key = keys[index]
            if (fileAt(at) == key) {
                val entry = tx.get(list, at).orElse(null) as AmValue.Map
                changed = update(tx, entry.id, json(tx, entry) as JsonObject, item as JsonObject) or changed
                return@forEachIndexed
            }
            (at + 1 until tx.length(list)).firstOrNull { fileAt(it) == key }?.let { tx.delete(list, it) }
            insert(tx, list, at, item)
            changed = true
        }
        return changed
    }

    private fun put(tx: Transaction, obj: ObjectId, key: String, value: JsonElement) {
        when (value) {
            is JsonObject -> { val id = tx.set(obj, key, ObjectType.MAP); value.forEach { (k, v) -> put(tx, id, k, v) } }
            is JsonArray -> { val id = tx.set(obj, key, ObjectType.LIST); value.forEachIndexed { i, v -> insert(tx, id, i.toLong(), v) } }
            JsonNull -> tx.setNull(obj, key)
            is JsonPrimitive -> tx.set(obj, key, primitive(value))
        }
    }

    private fun insert(tx: Transaction, list: ObjectId, index: Long, value: JsonElement) {
        when (value) {
            is JsonObject -> { val id = tx.insert(list, index, ObjectType.MAP); value.forEach { (k, v) -> put(tx, id, k, v) } }
            is JsonArray -> { val id = tx.insert(list, index, ObjectType.LIST); value.forEachIndexed { i, v -> insert(tx, id, i.toLong(), v) } }
            JsonNull -> tx.insertNull(list, index)
            is JsonPrimitive -> tx.insert(list, index, primitive(value))
        }
    }

    private fun primitive(value: JsonPrimitive): NewValue = when {
        value.isString -> NewValue.str(value.content)
        value.booleanOrNull != null -> NewValue.bool(value.booleanOrNull!!)
        value.longOrNull != null -> NewValue.integer(value.longOrNull!!)
        else -> value.content.toDoubleOrNull()?.let { NewValue.f64(it) } ?: NewValue.str(value.content)
    }

    private fun json(doc: org.automerge.Read, value: AmValue?, at: Array<ChangeHash>? = null): JsonElement = when (value) {
        is AmValue.Map -> JsonObject((if (at == null) doc.mapEntries(value.id) else doc.mapEntries(value.id, at)).orElse(emptyArray()).associate { it.key to json(doc, it.value, at) })
        is AmValue.List -> JsonArray((if (at == null) doc.listItems(value.id) else doc.listItems(value.id, at)).orElse(emptyArray()).map { json(doc, it, at) })
        is AmValue.Text -> JsonPrimitive((if (at == null) doc.text(value.id) else doc.text(value.id, at)).orElse(""))
        is AmValue.Str -> JsonPrimitive(value.value)
        is AmValue.Bool -> JsonPrimitive(value.value)
        is AmValue.Int -> JsonPrimitive(value.value)
        is AmValue.UInt -> JsonPrimitive(value.value)
        is AmValue.F64 -> JsonPrimitive(value.value)
        else -> JsonNull
    }

    private fun str(value: AmValue?): String? = when (value) { is AmValue.Str -> value.value; else -> null }
    private fun number(value: AmValue?): Long? = when (value) {
        is AmValue.Int -> value.value
        is AmValue.UInt -> value.value
        is AmValue.F64 -> value.value.toLong()
        else -> null
    }
    private fun decimal(value: AmValue?): Double? = when (value) {
        is AmValue.F64 -> value.value
        is AmValue.Int -> value.value.toDouble()
        is AmValue.UInt -> value.value.toDouble()
        else -> null
    }
    private fun text(value: JsonElement?): String? = (value as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content
    private fun list(value: JsonElement?): List<String> = when (value) {
        is JsonArray -> value.mapNotNull { text(it) }
        null -> emptyList()
        else -> text(value).orEmpty().split(',')
    }.map { it.trim() }.filter { it.isNotEmpty() }
}

/** Which change came after which in a document's history. The Automerge library for Java has no call for it. */
internal object DraftHistory {
    /** The library keeps its own constructor to itself and its subclasses. */
    private class Hash(bytes: ByteArray) : ChangeHash(bytes)

    /**
     * Each change's parents, by the change's hash in hex. [changes] are encoded changes one after another, in
     * Automerge's binary format (automerge.org/automerge-binary-format-spec): magic bytes, checksum, type, length and contents.
     */
    fun parents(changes: ByteArray): Map<String, List<ChangeHash>> = buildMap {
        var at = 0
        fun length(bytes: ByteArray): Int {
            var value = 0
            var shift = 0
            while (true) {
                val byte = bytes[at++].toInt()
                value = value or ((byte and 0x7f) shl shift)
                if (byte and 0x80 == 0) return value
                shift += 7
            }
        }
        while (at < changes.size) {
            at += 8
            val type = changes[at++].toInt()
            val size = length(changes)
            val next = at + size
            val contents = changes.copyOfRange(at, next).let { if (type == COMPRESSED) inflate(it) else it }
            require(type == CHANGE || type == COMPRESSED)
            // A compressed change has the hash it has uncompressed.
            val digest = java.security.MessageDigest.getInstance("SHA-256").apply { update(CHANGE.toByte()); update(encoded(contents.size)); update(contents) }.digest()
            at = 0
            val count = length(contents)
            put(digest.joinToString("") { "%02x".format(it) }, List(count) { i -> Hash(contents.copyOfRange(at + i * 32, at + (i + 1) * 32)) })
            at = next
        }
    }

    private const val CHANGE = 1
    private const val COMPRESSED = 2

    private fun encoded(value: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        var rest = value
        do {
            val byte = rest and 0x7f
            rest = rest ushr 7
            out.write(if (rest == 0) byte else byte or 0x80)
        } while (rest != 0)
        return out.toByteArray()
    }

    private fun inflate(bytes: ByteArray): ByteArray = java.util.zip.InflaterInputStream(bytes.inputStream(), java.util.zip.Inflater(true)).use { it.readBytes() }
}

/** The one edit that turns one text into another: what is left of the common start and end. */
object TextDiff {
    data class Splice(val start: Int, val removed: Int, val inserted: String)

    fun splice(old: String, new: String): Splice? {
        if (old == new) return null
        var start = 0
        val max = minOf(old.length, new.length)
        while (start < max && old[start] == new[start]) start++
        var end = 0
        while (end < max - start && old[old.length - 1 - end] == new[new.length - 1 - end]) end++
        // Never split a surrogate pair.
        if (start > 0 && Character.isHighSurrogate(old[start - 1])) start--
        if (end > 0 && Character.isLowSurrogate(old[old.length - end])) end--
        return Splice(start, old.length - end - start, new.substring(start, new.length - end))
    }

    /** Where a caret at [caret] in [old] belongs in [new], when someone else made the edit. */
    fun moveCaret(old: String, new: String, caret: Int): Int {
        val s = splice(old, new) ?: return caret
        return when {
            caret <= s.start -> caret
            caret >= s.start + s.removed -> caret + s.inserted.length - s.removed
            else -> s.start + s.inserted.length
        }.coerceIn(0, new.length)
    }
}
