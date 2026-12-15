package run.otso.lightphone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.automerge.Document
import org.automerge.SyncState
import run.otso.core.DraftDocs
import java.util.concurrent.TimeUnit

/**
 * Live editing of one draft through the hub's WebSocket for it: binary frames both ways are Automerge sync messages,
 * so every keystroke reaches the other devices with the draft open, and theirs arrive here as they type.
 *
 * The editor's text is written into [seen], the document as the editor last showed it, and merged from there into the
 * shared document. A change that reached the shared document some other way (a sync round, another device) is never
 * undone by the editor's older copy. Every call comes from the main thread.
 */
class LiveEditor(
    private val scope: CoroutineScope,
    private val store: DraftStore,
    private val signIn: HubSignIn?,
    private val id: String,
    /** Another device's change arrived: the title and text as they now read. */
    private val arrived: (title: String, body: String) -> Unit,
    private val status: (Status) -> Unit,
) {
    enum class Status { Connecting, Live, Offline, SignedOut, NotSignedIn }

    private val doc: Document = store.document(id)
    private val seen: Document = synchronized(doc) { doc.fork() }
    private var state = SyncState()
    private var socket: WebSocket? = null
    private var open = true
    private var backoff = 1_000L
    private var saving: Job? = null
    private val watcher: Job

    val title: String get() = DraftText.title(seen)
    val body: String get() = DraftText.body(seen)

    init {
        if (signIn == null) status(Status.NotSignedIn)
        // A new draft only reaches the hub once something is typed into it.
        if (!DraftDocs.isEmpty(seen)) connect()
        // A sync round can change the document without a socket message; show what it brought.
        watcher = scope.launch { while (open) { delay(2_000); catchUp() } }
    }

    /** What the editor shows now. */
    fun edit(title: String, body: String) {
        if (!open) return
        val fresh = DraftDocs.isEmpty(seen)
        if (fresh && title.isBlank() && body.isBlank()) return
        if (fresh) DraftText.create(seen, id)
        val changed = DraftText.setTitle(seen, title) or DraftText.setBody(seen, body)
        if (!changed && !fresh) return
        synchronized(doc) { doc.merge(seen) }
        flush()
        saveSoon()
        if (fresh) connect()
    }

    /** Leaves the draft: everything typed is kept on the phone, and the socket closes once it has been sent. */
    fun close() {
        if (!open) return
        open = false
        watcher.cancel()
        saving?.cancel()
        store.save(id)
        // OkHttp sends what is already queued before it closes; anything else goes up with the next sync round.
        socket?.close(1000, null)
        socket = null
        synchronized(doc) { state.free() }
        seen.free()
    }

    private fun connect() {
        val signIn = signIn ?: return
        if (!open || socket != null) return
        val hub = signIn.hub()
        status(Status.Connecting)
        val request = runCatching {
            Request.Builder().url(hub.socketURL(id).replaceFirst("ws", "http")).header("Authorization", "Bearer ${signIn.token}").build()
        }.getOrElse { status(Status.Offline); return }
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                scope.launch(Dispatchers.Main) {
                    if (socket !== webSocket) return@launch
                    backoff = 1_000L
                    status(Status.Live)
                    // The hub knows nothing of this phone's last socket, so the exchange starts over.
                    synchronized(doc) { state.free(); state = SyncState() }
                    flush()
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                val data = bytes.toByteArray()
                scope.launch(Dispatchers.Main) {
                    if (socket !== webSocket) return@launch
                    synchronized(doc) { doc.receiveSyncMessage(state, data) }
                    flush()
                    catchUp()
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code
                scope.launch(Dispatchers.Main) { dropped(webSocket, code) }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                scope.launch(Dispatchers.Main) { dropped(webSocket, null) }
            }
        })
    }

    private fun dropped(webSocket: WebSocket, code: Int?) {
        if (socket !== webSocket) return
        socket = null
        if (code == 401 || code == 403) { status(Status.SignedOut); return }
        status(Status.Offline)
        if (!open) return
        val wait = backoff
        backoff = (backoff * 2).coerceAtMost(30_000)
        scope.launch { delay(wait); if (open && socket == null) connect() }
    }

    private fun flush() {
        val socket = socket ?: return
        synchronized(doc) {
            while (true) {
                val message = doc.generateSyncMessage(state)
                if (!message.isPresent) break
                socket.send(message.get().toByteString())
            }
        }
    }

    /** Shows what the shared document holds beyond what the editor last showed. */
    private fun catchUp() {
        if (!open) return
        val moved = synchronized(doc) {
            if (DraftDocs.heads(doc).toSet() == DraftDocs.heads(seen).toSet()) false
            else { seen.merge(doc); true }
        }
        if (!moved) return
        saveSoon()
        arrived(DraftText.title(seen), DraftText.body(seen))
        if (socket == null && !DraftDocs.isEmpty(seen)) connect()
    }

    private fun saveSoon() {
        saving?.cancel()
        saving = scope.launch { delay(1_000); store.save(id) }
    }

    companion object {
        val http: OkHttpClient by lazy { OkHttpClient.Builder().pingInterval(30, TimeUnit.SECONDS).build() }
    }
}
