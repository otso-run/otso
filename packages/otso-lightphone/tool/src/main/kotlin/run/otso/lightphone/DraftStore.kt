package run.otso.lightphone

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.automerge.Document
import run.otso.core.Draft
import run.otso.core.DraftDocs
import run.otso.core.DraftHub
import run.otso.core.FileDraftDocStore
import java.io.File
import java.util.UUID

/**
 * The phone's drafts: one Automerge document per draft, kept in [folder] and synced with the drafts hub. The documents
 * are all the phone keeps, so there is no second copy to reconcile with them, as the other apps have.
 */
class DraftStore(folder: File) {
    private val files = FileDraftDocStore(folder)
    private val docs = mutableMapOf<String, Document>()
    private val mutex = Mutex()

    /** The draft's document, shared by the list, the sync round and the editor. */
    fun document(id: String): Document = synchronized(docs) {
        docs.getOrPut(id.uppercase()) { files.load(id)?.let { runCatching { Document.load(it) }.getOrNull() } ?: Document() }
    }

    /**
     * Keeps the draft's document. The snapshot and the file write happen under the document's lock, so a sync round and
     * the editor saving at once can't share the temporary file or put an older snapshot over a newer one.
     */
    fun save(id: String) {
        val doc = document(id)
        synchronized(doc) {
            if (DraftDocs.isEmpty(doc)) return
            files.save(id, doc.save())
        }
    }

    /** Every draft that isn't deleted, newest first. */
    fun drafts(): List<DraftSummary> = files.ids().mapNotNull { id ->
        val doc = document(id)
        synchronized(doc) { DraftText.summary(doc, id) }
    }.sortedByDescending { it.modified }

    /** Changes the draft's document under its lock and keeps it. */
    fun change(id: String, block: (Document) -> Unit) {
        val doc = document(id)
        synchronized(doc) { if (!DraftDocs.isEmpty(doc)) block(doc) }
        save(id)
    }

    /** Keeps a whole new draft, written as the other apps write one. */
    fun add(draft: Draft) {
        val doc = document(draft.id)
        synchronized(doc) { DraftDocs.write(doc, draft) }
        save(draft.id)
    }

    fun newId(): String = UUID.randomUUID().toString().uppercase()

    /**
     * One round with the hub: what changed here goes up, what changed elsewhere comes down, and drafts made on other
     * devices arrive. Automerge merges both sides, so nothing typed anywhere is lost. Returns true when a draft here
     * changed.
     */
    suspend fun sync(hub: DraftHub): Boolean = mutex.withLock {
        var changed = false
        val remote = hub.list().associateBy { it.id }
        val local = files.ids()
        for (id in local) {
            val doc = document(id)
            val heads = synchronized(doc) { if (DraftDocs.isEmpty(doc)) null else DraftDocs.heads(doc).toSet() } ?: continue
            val there = remote[id]
            if (there != null && there.heads == heads) continue
            val bytes = synchronized(doc) { doc.save() }
            val merged = Document.load(hub.merge(id, bytes))
            try {
                synchronized(doc) {
                    doc.merge(merged)
                    if (DraftDocs.heads(doc).toSet() != heads) changed = true
                }
            } finally { merged.free() }
            save(id)
        }
        for ((id, there) in remote) {
            if (id in local || there.deleted) continue
            val bytes = hub.document(id) ?: continue
            val fetched = runCatching { Document.load(bytes) }.getOrNull() ?: continue
            // The editor may already hold this draft's document, so the hub's copy goes into it.
            val doc = document(id)
            try { synchronized(doc) { doc.merge(fetched) } } finally { fetched.free() }
            save(id)
            changed = true
        }
        changed
    }
}
