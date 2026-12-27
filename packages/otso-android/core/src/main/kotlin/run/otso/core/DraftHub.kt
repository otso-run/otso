package run.otso.core

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.automerge.Document
import org.automerge.SyncState
import java.io.File

/**
 * The drafts hub's HTTP API (packages/otso-drafts-hub). It signs in with the site's own token, the one the app
 * already publishes with, so there is no second sign-in to expire.
 */
class DraftHub(url: String, private val token: () -> String?, private val transport: Transport = Network.transport) {
    /** [posted]: another device posted the draft, so it stays deleted even when this device changed it since. */
    data class Summary(val id: String, val title: String, val modified: Long, val deleted: Boolean, val heads: Set<String>, val posted: Boolean = false)

    val base: String = normalize(url)

    /** The draft's live editing socket, for [LiveDraft]. */
    fun socketURL(id: String): String = base.replaceFirst(Regex("^http"), "ws") + "/v1/drafts/$id/sync"
    /** Every device learns here when any draft changes. */
    fun eventsURL(): String = base.replaceFirst(Regex("^http"), "ws") + "/v1/drafts/events"
    fun authorization(): String? = token()?.let { "Bearer $it" }

    suspend fun list(): List<Summary> {
        val body = parseJson(send("GET", "/v1/drafts", accept = "application/json").text)
        return body.obj?.get("drafts").arr.orEmpty().mapNotNull { item ->
            val o = item.obj ?: return@mapNotNull null
            val id = o["id"].str ?: return@mapNotNull null
            Summary(id.uppercase(), o["title"].str.orEmpty(), o["modified"].num?.toLong() ?: 0, o["deleted"].bool == true,
                o["heads"].arr.orEmpty().mapNotNull { it.str }.toSet(), (o["posted"].num?.toLong() ?: 0) > 0)
        }
    }

    /** The draft's whole Automerge document, or null when the hub has never seen it. */
    suspend fun document(id: String): ByteArray? {
        val response = send("GET", "/v1/drafts/$id", accept = "application/octet-stream", allow404 = true)
        return if (response.status == 404) null else response.body
    }

    /** Sends this device's document and answers with the hub's, which has both sides' changes. */
    suspend fun merge(id: String, document: ByteArray): ByteArray =
        send("POST", "/v1/drafts/$id", body = document, accept = "application/octet-stream").body

    /** Marks the draft deleted everywhere. [posted]: it was posted, so no device that hadn't heard can bring it back. */
    suspend fun delete(id: String, posted: Boolean = false) { send("DELETE", "/v1/drafts/$id" + if (posted) "?posted=1" else "", allow404 = true) }

    private suspend fun send(method: String, path: String, body: ByteArray? = null, accept: String = "*/*", allow404: Boolean = false): HttpResponse {
        val auth = authorization() ?: throw DraftHubSignIn()
        val headers = buildMap {
            put("Authorization", auth)
            put("Accept", accept)
            if (body != null) put("Content-Type", "application/octet-stream")
        }
        val response = transport.send(HttpRequest(base + path, method, headers, body, 30_000))
        when {
            response.status == 401 || response.status == 403 -> throw DraftHubSignIn()
            response.status == 404 && allow404 -> {}
            response.status !in 200..299 -> throw OtsoException("The drafts hub answered ${response.status}.", response.status)
        }
        return response
    }

    companion object {
        /** Accepts the hub's address with or without its /v1/drafts path. */
        fun normalize(url: String): String {
            var value = url.trim().trimEnd('/')
            if (value.isNotEmpty() && !value.contains("://")) value = "https://$value"
            return value.removeSuffix("/v1/drafts").removeSuffix("/v1").trimEnd('/')
        }
    }
}

/** The hub turned down this device's token. Signing in to the site again fixes it. */
class DraftHubSignIn : Exception("The drafts hub didn’t accept your sign-in. Sign in to your site again.")

/** Where this device keeps each draft's Automerge document, and what it last had in common with the hub. */
interface DraftDocStore {
    fun load(id: String): ByteArray?
    fun save(id: String, document: ByteArray)
    /** The heads this device and the hub last both had, or null when the hub has never seen this device's copy. */
    fun synced(id: String): Set<String>?
    fun setSynced(id: String, heads: Set<String>)
    /**
     * The document as it was when this device's copy of the draft last matched it. Edits made here are written
     * against it, so a copy that is behind the document never undoes what other devices wrote.
     */
    fun base(id: String): ByteArray?
    fun setBase(id: String, document: ByteArray)
    /** Drafts deleted here that the hub hasn't heard about yet. */
    fun pendingDeletes(): Set<String>
    /** [posted]: the draft was posted here, rather than deleted. */
    fun setPendingDelete(id: String, pending: Boolean, posted: Boolean = false)
    /** Whether a pending delete is of a draft posted here. */
    fun pendingPosted(id: String): Boolean = false
    fun ids(): Set<String>
    fun remove(id: String)
}

/**
 * A folder with `<id>.automerge`, `<id>.base` and `<id>.synced` for each draft, and `<id>.deleted` until the hub hears of
 * it (holding `posted` when the draft was posted).
 */
class FileDraftDocStore(private val folder: File) : DraftDocStore {
    private fun file(id: String, ext: String) = File(folder, "${id.uppercase().filter { it.isLetterOrDigit() || it == '-' }}.$ext")
    private fun write(file: File, data: ByteArray) {
        folder.mkdirs()
        val temp = File(folder, file.name + ".tmp")
        temp.writeBytes(data)
        if (!temp.renameTo(file)) { file.delete(); temp.renameTo(file) }
    }

    override fun load(id: String): ByteArray? = file(id, "automerge").takeIf { it.exists() }?.readBytes()
    override fun save(id: String, document: ByteArray) = write(file(id, "automerge"), document)
    override fun synced(id: String): Set<String>? = file(id, "synced").takeIf { it.exists() }?.readText()?.split(',')?.filter { it.isNotEmpty() }?.toSet()
    override fun setSynced(id: String, heads: Set<String>) = write(file(id, "synced"), heads.sorted().joinToString(",").toByteArray())
    override fun base(id: String): ByteArray? = file(id, "base").takeIf { it.exists() }?.readBytes()
    override fun setBase(id: String, document: ByteArray) = write(file(id, "base"), document)
    override fun pendingDeletes(): Set<String> = folder.listFiles().orEmpty().filter { it.name.endsWith(".deleted") }.map { it.name.removeSuffix(".deleted") }.toSet()
    override fun setPendingDelete(id: String, pending: Boolean, posted: Boolean) {
        if (pending) write(file(id, "deleted"), if (posted) "posted".toByteArray() else ByteArray(0)) else file(id, "deleted").delete()
    }
    override fun pendingPosted(id: String): Boolean = file(id, "deleted").takeIf { it.exists() }?.readText()?.trim() == "posted"
    override fun ids(): Set<String> = folder.listFiles().orEmpty().filter { it.name.endsWith(".automerge") }.map { it.name.removeSuffix(".automerge") }.toSet()
    override fun remove(id: String) { for (ext in listOf("automerge", "base", "synced")) file(id, ext).delete() }
}

/**
 * Keeps this device's drafts and the hub's the same. Each draft is an Automerge document, so a change made on two
 * devices at once merges instead of leaving an "(other device)" copy, and a draft is never replaced by a stale one.
 */
class DraftHubSync(private val hub: DraftHub, private val store: DraftDocStore) {
    /** What the app accepted: drafts saved as they now read, and drafts removed. */
    data class Changes(val saved: List<Draft>, val removed: List<String>)

    /** A change for the app to make, if this device's copy is still [previous] (null: it has none). */
    sealed class Change {
        abstract val id: String
        abstract val previous: Draft?
        data class Save(val draft: Draft, override val previous: Draft?) : Change() { override val id get() = draft.id }
        data class Remove(override val id: String, override val previous: Draft) : Change()
        /** This device's copy of a draft the hub already has under another id: [previous] goes, [draft] takes its place. */
        data class Replace(val draft: Draft, override val previous: Draft) : Change() { override val id get() = previous.id }
    }

    private val docs = mutableMapOf<String, Document>()
    private val mutex = Mutex()
    /**
     * Each draft as the last round left it here. A draft that is still the same, on a hub that still holds the same
     * document, needs nothing from the next round: no files read or written, no document saved.
     */
    private val settled = mutableMapOf<String, Draft>()

    /** The draft's document, shared with a [LiveDraft] while the composer has it open. */
    fun document(id: String): Document = synchronized(docs) {
        docs.getOrPut(id.uppercase()) { store.load(id)?.let { runCatching { Document.load(it) }.getOrNull() } ?: Document() }
    }

    /**
     * The composer opens [draft] for live editing: edits made here since it last matched the document go in, and
     * the draft comes back as the document now reads, when that differs.
     */
    fun open(draft: Draft, now: Long = System.currentTimeMillis()): Draft? {
        val id = draft.id.uppercase()
        val doc = document(id)
        absorb(id, doc, draft, now)
        return synchronized(doc) { DraftDocs.read(doc, id, draft) }?.takeIf { !same(it, draft) }
    }

    /**
     * Keeps what a live session did to the draft's document, when the composer saved the draft. [base] is the
     * document holding exactly the draft as saved ([LiveDraft.snapshot]).
     */
    fun keep(id: String, inSync: Boolean, base: ByteArray) {
        val doc = document(id)
        synchronized(doc) {
            store.save(id, doc.save())
            store.setBase(id, base)
            if (inSync) store.setSynced(id, DraftDocs.heads(doc).toSet())
        }
    }

    /**
     * The draft was deleted or posted here; the hub hears of it on the next [sync]. A posted draft stays deleted on the
     * hub, so a device that opens it before it hears can't make it a draft again.
     */
    fun deleted(id: String, posted: Boolean = false) { store.setPendingDelete(id.uppercase(), true, posted) }

    /**
     * One round with the hub. [drafts] are this device's drafts; [open] is the draft in the composer, which a
     * [LiveDraft] keeps up to date instead. [apply] makes each change on the device as soon as it is known, and
     * answers false when the draft changed there meanwhile; such a change waits, and the next round merges again.
     */
    suspend fun sync(
        drafts: List<Draft>, open: String? = null, now: Long = System.currentTimeMillis(),
        apply: suspend (Change) -> Boolean = { true },
    ): Changes = mutex.withLock {
        val saved = mutableListOf<Draft>()
        val removed = mutableListOf<String>()
        val pending = store.pendingDeletes()
        val local = drafts.associateBy { it.id.uppercase() }.toMutableMap()

        for (id in pending) {
            if (id in local) { store.setPendingDelete(id, false); continue }
            // Still open, as when every word was cleared: the composer may fill it again, so it waits.
            if (id == open?.uppercase()) continue
            hub.delete(id, store.pendingPosted(id))
            store.setPendingDelete(id, false)
            forget(id)
        }
        val remote = hub.list().associateBy { it.id.uppercase() }
        // Drafts this round already settled by matching copies.
        val handled = mutableSetOf<String>()
        adoptCopies(local, remote, pending, open?.uppercase(), now, handled, saved, removed, apply)
        keepMediaOfMergedCopies(local, remote, open?.uppercase(), saved, apply)
        // Each draft as this device now has it, for finding copies of one draft on the hub.
        val latest = mutableMapOf<String, Draft>()

        for ((id, draft) in local.toSortedMap()) {
            if (id == open?.uppercase() || id in handled) continue
            val doc = document(id)
            val last = settled[id]
            val there0 = remote[id]
            if (last != null && last.modified == draft.modified && same(last, draft) && there0 != null && !there0.deleted && there0.heads == synchronized(doc) { DraftDocs.heads(doc).toSet() }) {
                latest[id] = draft
                continue
            }
            settled.remove(id)
            val before = synchronized(doc) { DraftDocs.heads(doc).toSet() }
            val wrote = absorb(id, doc, draft, now)
            val unpushed = wrote || store.synced(id) != before
            val there = remote[id]
            if (there != null && there.deleted && !unpushed) {
                // Made one with a copy that stays: it waits until that copy here holds every picture only this device
                // has, which keepMediaOfMergedCopies does once the copy has arrived, isn't open and saves.
                if (hasMediaOnlyHere(draft) && remote.values.any { !it.deleted && it.id.uppercase() != id && short(it.id) == short(id) } &&
                    !mediaKeptElsewhere(id, draft, latest, remote)) continue
                // Deleted on another device, and not changed here since: delete it here too.
                if (apply(Change.Remove(id, draft))) { removed += id; forget(id) }
                continue
            }
            if (there == null || there.heads != synchronized(doc) { DraftDocs.heads(doc).toSet() }) {
                merge(id, doc)
                if (DraftDocs.isDeleted(doc)) {
                    // A posted draft goes even when it changed here (opened before this device heard of the post): what
                    // was typed here went to the hub just now, and stays in the draft's history there.
                    if (!unpushed || DraftDocs.isPosted(doc)) {
                        keepDocument(id, doc)
                        if (apply(Change.Remove(id, draft))) { removed += id; forget(id) }
                        continue
                    }
                    // Changed here after another device deleted it: keep it, everywhere.
                    synchronized(doc) { DraftDocs.revive(doc, now) }
                    merge(id, doc)
                }
            }
            keepDocument(id, doc)
            val next = synchronized(doc) { DraftDocs.read(doc, id, draft)?.copy(modified = DraftDocs.edited(doc)) } ?: continue
            // The list shows when a draft was last edited on any device, so a new time alone is saved too.
            if (next == draft || apply(Change.Save(next, draft))) {
                if (!same(next, draft)) saved += next
                synchronized(doc) { store.setBase(id, doc.save()) }
                latest[id] = next
                settled[id] = next
            }
            // A draft whose save was refused is left out of finding copies until this device has what the hub has.
        }

        mergeCopies(latest, remote, open?.uppercase(), now, saved, removed, apply)

        for ((id, there) in remote.toSortedMap()) {
            if (id in local || id in handled || id == open?.uppercase() || id in pending || there.deleted) continue
            val bytes = hub.document(id) ?: continue
            val fetched = runCatching { Document.load(bytes) }.getOrNull() ?: continue
            if (DraftDocs.isDeleted(fetched)) { fetched.free(); continue }
            // A composer opened since the round began may already share this draft's document, so the hub's copy
            // goes into it rather than replacing it.
            val doc = document(id)
            try { synchronized(doc) { doc.merge(fetched) } } finally { fetched.free() }
            val draft = synchronized(doc) { if (DraftDocs.isDeleted(doc)) null else DraftDocs.read(doc, id)?.copy(modified = DraftDocs.edited(doc)) } ?: continue
            keepDocument(id, doc)
            if (apply(Change.Save(draft, null))) { saved += draft; synchronized(doc) { store.setBase(id, doc.save()) } }
        }
        Changes(saved, removed)
    }

    /**
     * Before this device sends a draft the hub has never seen, it looks for the same draft already there: a copy that
     * another device imported from the same file in a GitHub folder, so its id shares the first 8 characters. Such a
     * draft takes the hub's id instead of becoming a second draft. When the two differ, the hub's version stays and
     * this device's is written into the draft's history first, so neither is lost. (The iPhone app does the same.)
     */
    private suspend fun adoptCopies(
        local: MutableMap<String, Draft>, remote: Map<String, DraftHub.Summary>, pending: Set<String>, open: String?, now: Long,
        handled: MutableSet<String>, saved: MutableList<Draft>, removed: MutableList<String>, apply: suspend (Change) -> Boolean,
    ) {
        val candidates = remote.values.filter { !it.deleted && it.id.uppercase() !in local && it.id.uppercase() !in pending && it.id.uppercase() != open }
            .groupBy { short(it.id) }.mapValues { it.value.toMutableList() }
        for ((id, draft) in local.toSortedMap()) {
            // A draft whose id the hub has only as this device's earlier version kept as history (a round that
            // stopped after sending it) is still a copy to adopt.
            if (id == open || remote[id]?.deleted == false || store.synced(id) != null) continue
            val options = candidates[short(id)]?.takeIf { it.isNotEmpty() } ?: continue
            // Two copies with the same short id: the one with the same title first.
            options.sortWith(compareBy({ if (it.title == draft.title) 0 else 1 }, { it.id.uppercase() }))
            val targetId = options.removeAt(0).id.uppercase()
            val bytes = hub.document(targetId) ?: continue
            val fetched = runCatching { Document.load(bytes) }.getOrNull() ?: continue
            val doc = document(targetId)
            try { synchronized(doc) { doc.merge(fetched) } } finally { fetched.free() }
            if (synchronized(doc) { DraftDocs.isDeleted(doc) }) continue
            val mine = draft.copy(id = targetId)
            val theirs = synchronized(doc) { DraftDocs.read(doc, targetId, mine) } ?: continue
            if (DraftDocs.fingerprint(mine) != DraftDocs.fingerprint(theirs)) {
                // This device's version is kept on the hub under its own id, as a deleted draft whose history stays.
                // The hub's draft itself isn't written to, so two devices adopting at once can't double its words.
                // It is sent already deleted, in one request, so a live second copy of old words is never left behind.
                // An earlier round that stopped part way may have sent it already: sent again only if changed here since.
                val archive = (if (id in remote) hub.document(id)?.let { runCatching { Document.load(it) }.getOrNull() } else null) ?: Document()
                try {
                    val sent = DraftDocs.read(archive, id)
                    if (sent == null || DraftDocs.fingerprint(sent) != DraftDocs.fingerprint(draft)) {
                        DraftDocs.write(archive, draft, now)
                        DraftDocs.delete(archive, now)
                        hub.merge(id, archive.save())
                    }
                } finally { archive.free() }
            }
            keepDocument(targetId, doc)
            val read = synchronized(doc) { DraftDocs.read(doc, targetId, mine) } ?: continue
            // A picture or recording only this device has, not uploaded anywhere, stays with the draft: its bytes are
            // only in this device's copy, which the hub's id replaces. The next round sends it to the hub.
            val have = DraftDocs.files(read).toSet()
            val onlyHere = DraftDocs.files(mine).zip(mine.attachments)
                .filter { (file, a) -> file !in have && a.data.isNotEmpty() && a.remoteURL == null }.map { it.second }
            val adopted = read.copy(attachments = read.attachments + onlyHere)
            // Either way neither id is sent or imported again this round; a refused change is tried on the next.
            handled += id
            handled += targetId
            if (apply(Change.Replace(adopted, draft))) {
                saved += adopted
                removed += id
                synchronized(doc) { store.setBase(targetId, doc.save()) }
                forget(id)
                local.remove(id)
                local[targetId] = adopted
            }
        }
    }

    /**
     * Another device may have made copies of one draft into one and deleted the others. A picture or recording whose
     * bytes are only on this device, in a copy that went, joins the copy that stays here before that copy is removed:
     * its bytes were never on the hub, so the other device couldn't keep them. The next round sends it to the hub.
     */
    private fun hasMediaOnlyHere(draft: Draft) = draft.attachments.any { it.data.isNotEmpty() && it.remoteURL == null }

    /**
     * Whether a copy of [id] that stays on the hub holds the bytes of every picture only this device has, as this round
     * accepted it ([latest]: after the hub's version of it came in, which may have dropped a picture). A copy not
     * settled yet this round (later in the order, open, or refused) doesn't count; the next round looks again.
     */
    private fun mediaKeptElsewhere(id: String, draft: Draft, latest: Map<String, Draft>, remote: Map<String, DraftHub.Summary>): Boolean {
        val keepers = latest.filter { (other, _) -> other != id && short(other) == short(id) && remote[other]?.deleted == false }.values
        return DraftDocs.files(draft).zip(draft.attachments).filter { (_, a) -> a.data.isNotEmpty() && a.remoteURL == null }.all { (file, _) ->
            keepers.any { k -> DraftDocs.files(k).zip(k.attachments).any { (f, a) -> f == file && a.data.isNotEmpty() } }
        }
    }

    private suspend fun keepMediaOfMergedCopies(
        local: MutableMap<String, Draft>, remote: Map<String, DraftHub.Summary>, open: String?,
        saved: MutableList<Draft>, apply: suspend (Change) -> Boolean,
    ) {
        for ((id, draft) in local.toSortedMap()) {
            if (id == open || remote[id]?.deleted != true) continue
            if (!hasMediaOnlyHere(draft)) continue
            val onlyHere = DraftDocs.files(draft).zip(draft.attachments).filter { (_, a) -> a.data.isNotEmpty() && a.remoteURL == null }
            val keeperId = local.keys.filter { it != id && it != open && short(it) == short(id) && remote[it]?.deleted == false }.minOrNull() ?: continue
            val keeper = local[keeperId] ?: continue
            // One the copy that stays lists without bytes gets them; one it doesn't list is added.
            val files = DraftDocs.files(keeper)
            val filled = keeper.attachments.zip(files).map { (a, file) ->
                if (a.data.isNotEmpty()) a else onlyHere.firstOrNull { it.first == file }?.let { a.copy(data = it.second.data) } ?: a
            }
            val missing = onlyHere.filter { (file, _) -> file !in files }.map { it.second }
            if (filled == keeper.attachments && missing.isEmpty()) continue
            val with = keeper.copy(attachments = filled + missing)
            if (apply(Change.Save(with, keeper))) {
                saved.removeAll { it.id == keeperId }
                saved += with
                local[keeperId] = with
                settled.remove(keeperId)
            }
        }
    }

    /**
     * Copies of one draft that already reached the hub under different ids, as when devices that had imported the same
     * file from a GitHub folder each sent their copy, become one. The copy created first stays (ties go to the smaller
     * id, so every device picks the same one); when another copy was changed more recently, its version is written
     * into the one that stays. The others are deleted, which keeps their history on the hub.
     */
    private suspend fun mergeCopies(
        latest: Map<String, Draft>, remote: Map<String, DraftHub.Summary>, open: String?, now: Long,
        saved: MutableList<Draft>, removed: MutableList<String>, apply: suspend (Change) -> Boolean,
    ) {
        fun version(id: String) = synchronized(document(id)) { DraftDocs.modified(document(id)) }
        val ids = latest.keys.filter { it in remote && it != open && !synchronized(document(it)) { DraftDocs.isDeleted(document(it)) } }
        for (group in ids.groupBy(::short).values) {
            if (group.size < 2) continue
            val keeper = group.minWith(compareBy({ synchronized(document(it)) { DraftDocs.created(document(it)) } }, { it }))
            var kept = latest[keeper] ?: continue
            val keeperDoc = document(keeper)
            // The most recently changed copy's words win: picked before anything is written, since writing into the
            // copy that stays makes it the newest.
            val candidates = group.filter { it != keeper && latest[it]?.kind == kept.kind }.sorted()
            val keeperVersion = version(keeper)
            val newest = candidates.maxWithOrNull(compareBy({ version(it) }, { it }))?.takeIf { version(it) > keeperVersion }
            // Another device may be making these copies one right now: the hub's latest copy that stays shows when
            // the newest words are already in it, so they aren't written in twice.
            // Its document may move on below while the app refuses the change (it is open, say): the next round then
            // reads it again rather than trusting what this device last had.
            settled.remove(keeper)
            val before = synchronized(keeperDoc) { DraftDocs.heads(keeperDoc) }
            val fresh = hub.document(keeper)?.let { runCatching { Document.load(it) }.getOrNull() }
            if (fresh != null) try { synchronized(keeperDoc) { keeperDoc.merge(fresh) } } finally { fresh.free() }
            if (synchronized(keeperDoc) { DraftDocs.isDeleted(keeperDoc) }) continue
            val keeperMoved = synchronized(keeperDoc) { DraftDocs.heads(keeperDoc) } != before
            if (keeperMoved) {
                // The hub's copy moved on since this round read it: this device takes it before going further.
                val refreshed = synchronized(keeperDoc) { DraftDocs.read(keeperDoc, keeper, kept) } ?: continue
                if (refreshed != kept && !apply(Change.Save(refreshed, kept))) continue
                keepDocument(keeper, keeperDoc)
                synchronized(keeperDoc) { store.setBase(keeper, keeperDoc.save()) }
                settled.remove(keeper)
                if (refreshed != kept) { saved.removeAll { it.id == keeper }; saved += refreshed }
                kept = refreshed
            }
            val others = candidates
            // Pictures and recordings whose bytes are only on this device, in any copy (the one that stays included, as it
            // was before newer words were written into it), stay with the draft: one the draft lists without bytes gets
            // them, one it no longer lists is added back. The next round sends them to the hub.
            val sources = (listOfNotNull(latest[keeper]) + others.mapNotNull { latest[it] })
                .flatMap { d -> DraftDocs.files(d).zip(d.attachments) }.filter { (_, a) -> a.data.isNotEmpty() }
            fun withLocalMedia(d: Draft): Draft {
                val files = DraftDocs.files(d)
                val filled = d.attachments.zip(files).map { (a, file) ->
                    if (a.data.isNotEmpty()) a else sources.firstOrNull { it.first == file }?.let { a.copy(data = it.second.data) } ?: a
                }
                val missing = sources.filter { (file, a) -> file !in files && a.remoteURL == null }.distinctBy { it.first }.map { it.second }
                return d.copy(attachments = filled + missing)
            }
            val newestCopy = newest?.let { latest[it] }
            if (newest != null && newestCopy != null) {
                val asKept = newestCopy.copy(id = keeper, original = kept.original)
                // The copy that stays changed on another device after this round picked the newest words: unless that
                // change was these words, the copies are left for the next round, which compares their times again.
                if (keeperMoved && DraftDocs.fingerprint(asKept) != DraftDocs.fingerprint(kept)) continue
                if (DraftDocs.fingerprint(asKept) != DraftDocs.fingerprint(kept)) {
                    // Written with the newest copy's own change time, so a copy edited elsewhere meanwhile still ranks above it.
                    synchronized(keeperDoc) { DraftDocs.write(keeperDoc, asKept, version(newest)) }
                    merge(keeper, keeperDoc)
                    keepDocument(keeper, keeperDoc)
                    // Pictures not uploaded yet live only in this device's copies: the one that stays keeps their bytes.
                    val ids = kept.attachments.map { it.id }.toSet()
                    val local = kept.copy(attachments = kept.attachments + others.flatMap { latest[it]?.attachments.orEmpty() }.filter { it.id !in ids }.distinctBy { it.id })
                    // Saved with those bytes in the same change, so a refused later save can't leave them out.
                    val next = synchronized(keeperDoc) { DraftDocs.read(keeperDoc, keeper, local) }?.let(::withLocalMedia) ?: continue
                    // The copies only go once the one that stays holds the newest version.
                    if (!apply(Change.Save(next, kept))) continue
                    saved += next
                    synchronized(keeperDoc) { store.setBase(keeper, keeperDoc.save()) }
                    kept = next
                }
            }
            val withThem = withLocalMedia(kept)
            if (withThem.attachments != kept.attachments) {
                if (!apply(Change.Save(withThem, kept))) continue
                saved.removeAll { it.id == keeper }
                saved += withThem
                kept = withThem
            }
            for (other in others) {
                val copy = latest[other] ?: continue
                // A copy changed on another device since this round read it is left for the next round, which reads
                // the change first: its words aren't deleted unseen.
                val onHub = hub.document(other)?.let { runCatching { Document.load(it) }.getOrNull() }
                val moved = onHub?.let { try { DraftDocs.heads(it).toSet() != synchronized(document(other)) { DraftDocs.heads(document(other)).toSet() } } finally { it.free() } } ?: false
                if (moved) continue
                if (!apply(Change.Remove(other, copy))) continue
                removed += other
                store.setPendingDelete(other, true)
                hub.delete(other)
                store.setPendingDelete(other, false)
                forget(other)
            }
        }
    }

    /** Writes this device's copy into the document as edits against [DraftDocStore.base]. Returns true if it changed anything. */
    private fun absorb(id: String, doc: Document, draft: Draft, now: Long): Boolean {
        val base = store.base(id)?.let { runCatching { Document.load(it) }.getOrNull() }
            ?: return synchronized(doc) {
                // The first time, the copy here is all there is to go by; from now on it matches the document.
                // A draft new to the hub keeps the time it last changed here: sending it isn't an edit.
                val stamp = if (DraftDocs.isEmpty(doc) && draft.modified > 0) minOf(draft.modified, now) else now
                DraftDocs.write(doc, draft, stamp).also { val bytes = doc.save(); store.save(id, bytes); store.setBase(id, bytes) }
            }
        try {
            // An edit made here counts from when it was made, not from when it is sent.
            val stamp = if (draft.modified > DraftDocs.modified(base)) minOf(draft.modified, now) else now
            if (!DraftDocs.write(base, draft, stamp)) return false
            // The document is saved first, so the base never holds edits the saved document lacks.
            synchronized(doc) { doc.merge(base); store.save(id, doc.save()) }
            // The copy here now matches the base with its edits, which the document holds.
            store.setBase(id, base.save())
            return true
        } finally { base.free() }
    }

    private fun keepDocument(id: String, doc: Document) = synchronized(doc) {
        store.save(id, doc.save())
        store.setSynced(id, DraftDocs.heads(doc).toSet())
    }

    private fun forget(id: String) {
        settled.remove(id)
        store.remove(id)
        synchronized(docs) { docs.remove(id)?.free() }
    }

    private suspend fun merge(id: String, doc: Document) {
        val bytes = synchronized(doc) { doc.save() }
        val merged = Document.load(hub.merge(id, bytes))
        try { synchronized(doc) { doc.merge(merged) } } finally { merged.free() }
    }

    companion object {
        /**
         * The 8 characters of an id that name a draft's file in a GitHub folder (`<title>-<8>.md`). A draft imported
         * from the folder gets an id that starts with them, so every device's copy of one file shares them.
         */
        fun short(id: String): String = id.uppercase().take(8)
    }

    /** True when both hold the same draft, ignoring when each was last saved. */
    private fun same(a: Draft, b: Draft) = a.copy(modified = 0) == b.copy(modified = 0)
}

/**
 * Live editing of one draft: Automerge sync messages over the hub's WebSocket for the draft. Every device in the
 * draft sees each change as it is typed, and simultaneous typing merges.
 *
 * The app owns the socket: it passes binary frames to [receive], sends what [send] is given, and calls [connected]
 * each time the socket opens. All calls may come from any thread.
 */
class LiveDraft(private val id: String, private val doc: Document, private val send: (ByteArray) -> Unit) {
    private var state = SyncState()
    /**
     * The document as the composer last showed it. Typing is written as edits against it, so a change that reached
     * the document some other way (a background round, say) is never undone by the composer's older copy.
     */
    private val seen: Document = synchronized(doc) { doc.fork() }

    /** A new socket: the hub remembers nothing of this device's last one, so the exchange starts over. */
    fun connected() = synchronized(doc) {
        state.free()
        state = SyncState()
        flush()
    }

    /**
     * A change typed here, as the whole draft the composer shows. Returns the draft as it now reads when the
     * document also holds changes the composer hasn't shown yet, else null.
     */
    fun edit(draft: Draft, now: Long = System.currentTimeMillis()): Draft? = synchronized(doc) {
        if (DraftDocs.write(seen, draft, now)) {
            doc.merge(seen)
            flush()
        }
        catchUp(draft)
    }

    /** A frame from the hub. Returns the draft as it now reads when someone else's change arrived, else null. */
    fun receive(message: ByteArray, local: Draft?): Draft? = synchronized(doc) {
        doc.receiveSyncMessage(state, message)
        flush()
        catchUp(local)
    }

    /**
     * Writes [draft], as the composer saved it, and answers with the document holding exactly that draft: the base
     * for [DraftHubSync.keep]. Changes the composer hasn't shown yet aren't in it, so they still reach the saved draft.
     */
    fun snapshot(draft: Draft, now: Long = System.currentTimeMillis()): ByteArray = synchronized(doc) {
        if (DraftDocs.write(seen, draft, now)) {
            doc.merge(seen)
            flush()
        }
        seen.save()
    }

    /** True when the hub has everything this device has, and the other way round. */
    val inSync: Boolean get() = synchronized(doc) { state.isInSync(doc) }

    fun close() = synchronized(doc) { seen.free(); state.free(); others.clear() }

    // Cursors: the hub's presence frames (packages/otso-drafts-hub, "Cursors")

    /** Another device with this draft open, and where its caret is in the body as the composer shows it. */
    data class OtherCursor(val peer: String, val name: String, val offset: Int)

    private class Said(val name: String, val cursor: String?, val index: Int?)
    private val others = linkedMapOf<String, Said>()
    private var shared: Pair<String?, Int>? = null
    private var called: String? = null
    /** Where this device's caret was on earlier sockets: the hub can go on showing it there until it finds them dead. */
    private val left = mutableSetOf<Pair<String?, Int?>>()

    /**
     * The frame telling the other devices that this device, called [name], has its caret at [caret] in the body, or
     * null when it hasn't moved since the last frame. Write the draft with [edit] first, so the position is in text
     * the document holds.
     */
    fun presence(name: String, caret: Int): String? = synchronized(doc) {
        if (DraftDocs.isEmpty(seen)) return null
        val at = DraftDocs.cursorAt(seen, caret)
        if (at == shared) return null
        shared = at
        called = name.take(60)
        JsonObject(buildMap {
            put("type", JsonPrimitive("presence"))
            put("name", JsonPrimitive(name.take(60)))
            at.first?.let { put("cursor", JsonPrimitive(it)) }
            put("index", JsonPrimitive(at.second))
        }).toString()
    }

    /** A text frame from the hub. True when it changed who is here or where they are. */
    fun heard(text: String): Boolean = synchronized(doc) {
        val o = parseJson(text).obj ?: return false
        if (o["type"].str != "presence") return false
        val peer = o["peer"].str ?: return false
        if (o["gone"].bool == true) return others.remove(peer) != null
        val name = o["name"].str?.take(60)?.ifBlank { null }
        val at = o["cursor"].str to o["index"].num?.toInt()
        // The name alone doesn't tell: two devices of one model can have the same one.
        if (name == called && at in left) return false
        others[peer] = Said(name ?: "Another device", at.first, at.second)
        true
    }

    /** The other devices' carets, placed in the body as it reads now. */
    fun cursors(): List<OtherCursor> = synchronized(doc) {
        others.mapNotNull { (peer, said) -> DraftDocs.offsetOf(seen, said.cursor, said.index)?.let { OtherCursor(peer, said.name, it) } }
    }

    /** The socket dropped: everyone's cursors go, and the next socket hears where this device is again. */
    fun forgetCursors() = synchronized(doc) { others.clear(); shared?.let { left += it }; shared = null }

    private fun catchUp(local: Draft?): Draft? {
        if (DraftDocs.heads(doc).toSet() == DraftDocs.heads(seen).toSet()) return null
        seen.merge(doc)
        return DraftDocs.read(doc, id, local)
    }

    private fun flush() {
        while (true) {
            val message = doc.generateSyncMessage(state)
            if (!message.isPresent) return
            send(message.get())
        }
    }
}
