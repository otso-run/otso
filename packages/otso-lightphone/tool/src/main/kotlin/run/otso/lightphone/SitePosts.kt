package run.otso.lightphone

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import run.otso.core.Library
import run.otso.core.LibraryStore
import run.otso.core.LibrarySync
import run.otso.core.MicropubClient
import run.otso.core.Network
import run.otso.core.Post
import run.otso.core.Transport
import java.io.File
import java.net.URLEncoder
import kotlin.coroutines.ContinuationInterceptor

/**
 * The posts on the site, kept in [folder] so they can be read, searched and linked to offline. The first download gets
 * every post the site lists; after that, only the newer ones. Everything but reading and writing the file runs on the
 * caller's thread, which must always be the same one.
 */
class SitePosts(private val folder: File, private val now: () -> Long = System::currentTimeMillis, private val changed: (List<Post>) -> Unit) {
    /** The current site's file, or null when there is no sign-in. */
    private var store: LibraryStore? = null
    private val writing = Mutex()
    /** Counts sign-ins, so a download for the last site can't land in the next one's posts. */
    private var turn = 0
    /** Posts sent or fetched here while a download was running, which may not have them as they are now. */
    private val touched = mutableMapOf<String, Post>()
    private val removed = mutableSetOf<String>()
    /** When each post was sent from here. A site can take a moment to have a new one. */
    private val sent = mutableMapOf<String, Long>()
    var library = Library()
        private set(value) { field = value; changed(value.posts) }

    /** Shows the posts kept for [site], and forgets any other site's. */
    suspend fun open(site: String?) {
        val mine = ++turn
        touched.clear()
        removed.clear()
        sent.clear()
        library = Library()
        val next = site?.let { LibraryStore(File(folder, URLEncoder.encode(it, "UTF-8") + ".json")) }
        store = next
        val kept = withContext(Dispatchers.IO) {
            writing.withLock {
                folder.listFiles().orEmpty().filter { it != next?.file }.forEach { it.delete() }
                next?.load()
            }
        }
        // A post put in meanwhile is newer than the file's.
        if (mine == turn && kept != null) library = touched.values.fold(kept) { all, post -> all.upserting(post) }
    }

    /**
     * Gets the posts that are new on the site, or every one until a download has reached the oldest. The first time they
     * show as they come in. When it fails, the ones already here stay, and the next try starts over.
     */
    suspend fun refresh(client: MicropubClient, site: String, web: Transport = Network.transport) {
        val mine = turn
        val newer = library.isComplete
        touched.keys.retainAll { justSent(it) }
        removed.clear()
        val known = if (newer) library.posts.map { it.id }.toSet() else emptySet()
        // Pages arrive on the download's thread, and go in the list on the caller's.
        val caller = currentCoroutineContext()[ContinuationInterceptor] ?: Dispatchers.Default
        val result = withContext(Dispatchers.IO) {
            LibrarySync.fetch(client, site, known = known, transport = web) { page -> if (!newer) withContext(caller) { add(page, mine) } }
        }
        if (mine != turn) return
        val fetched = result.posts.filter { it.id !in removed && it.id !in touched }
        library = library.replacing(touched.values + fetched, result.source, keeping = newer, complete = result.finished)
        save()
    }

    private fun add(page: List<Post>, mine: Int) {
        if (mine != turn) return
        val here = library.posts.map { it.id }.toSet()
        library = library.copy(posts = library.posts + page.filter { it.id !in here && it.id !in removed }, complete = false)
    }

    /** Puts a post just sent in the list, where it stays even if the site doesn't list it yet. */
    suspend fun putSent(post: Post) {
        sent[post.id] = now()
        put(post)
    }

    /** Whether the post was sent so recently that the site may not have it yet. */
    fun justSent(url: String): Boolean = sent[url]?.let { now() - it < PUBLISHING } == true

    /** Puts a post just sent, or just read from the site, in its place in the list. */
    suspend fun put(post: Post) {
        val old = library.posts.firstOrNull { it.id == post.id }
        // What a draft doesn't hold stays as the site sent it.
        val next = if (old == null) post else post.copy(
            published = old.published, photo = post.photo ?: old.photo, photoAlt = post.photoAlt.ifEmpty { old.photoAlt },
            isDraft = old.isDraft, citeAuthor = old.citeAuthor, citeText = old.citeText, syndication = old.syndication,
        )
        touched[post.id] = next
        if (next == old) return
        library = library.upserting(next)
        save()
    }

    /** Takes out a post the site doesn't have any more. */
    suspend fun remove(url: String) {
        removed += url
        touched.remove(url)
        library = library.copy(posts = library.posts.filter { it.url != url })
        save()
    }

    private suspend fun save() {
        val current = library
        val store = store ?: return
        withContext(Dispatchers.IO) { writing.withLock { if (library === current) runCatching { store.save(current) } } }
    }

    private companion object {
        /** How long a site may take to publish a post, in milliseconds. */
        const val PUBLISHING = 10 * 60_000L
    }
}

/**
 * What a post said when this phone fetched it to edit, one file per draft. An update then sends only what changed, and
 * a draft that still says the same can be dropped. The hub doesn't carry it: a draft begun on another device has none here.
 */
class Baselines(private val folder: File) {
    private val format = MapSerializer(String.serializer(), String.serializer())
    private fun file(id: String) = File(folder, "${id.uppercase()}.json")

    fun save(id: String, values: Map<String, String>) {
        folder.mkdirs()
        file(id).writeText(Json.encodeToString(format, values))
    }

    fun load(id: String): Map<String, String>? = runCatching { Json.decodeFromString(format, file(id).readText()) }.getOrNull()
    fun delete(id: String) { file(id).delete() }
}
