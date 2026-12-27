package run.otso.lightphone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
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
 * undone by the editor's older copy. What the editor shows is read from it ([current]) each time, never remembered:
 * a letter typed an instant before another device's change arrives would otherwise be missing from what is written,
 * and the change would then take it off the screen. Every call comes from the main thread, which [scope] runs on.
 */
class LiveEditor(
    private val scope: CoroutineScope,
    private val store: DraftStore,
    private val signIn: HubSignIn?,
    private val id: String,
    /** The type the draft gets if it is new. */
    private val newKind: String,
    /** What the editor shows at this moment. */
    private val current: () -> Shown,
    /** Another device's change arrived: what the editor is to show now, with the caret still by the same letters. */
    private val arrived: (Shown) -> Unit,
    private val status: (Status) -> Unit,
    private val sockets: WebSocket.Factory = http,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    /** The title and text in the editor, and its selection in the text. */
    data class Shown(val title: String, val body: String, val start: Int = body.length, val end: Int = start)

    enum class Status { Connecting, Live, Offline, SignedOut, NotSignedIn }

    /** Another device with this draft open, and where its cursor is in the text as the editor shows it. */
    data class OtherCursor(val peer: String, val name: String, val offset: Int)

    /** The other devices' cursors, kept up to date as they move and as the text changes. */
    val others = MutableStateFlow<List<OtherCursor>>(emptyList())
    /** What each other device last said: its name, its Automerge cursor and its position in code points. */
    private val presences = mutableMapOf<String, Triple<String, String?, Int?>>()
    private var sharing: Job? = null
    private var shared: Pair<String?, Int>? = null
    /** Where this phone's cursor was on earlier connections: the hub can go on showing it there until it finds them dead. */
    private val left = mutableSetOf<Pair<String?, Int?>>()

    private val doc: Document = store.document(id)
    private val seen: Document = synchronized(doc) { doc.fork() }
    private var state = SyncState()
    private var socket: WebSocket? = null
    private var open = true
    private var backoff = 1_000L
    private var saving: Job? = null
    /** The document changed since it was last kept on the phone. */
    private var unsaved = false
    /** The title and text [seen] holds, so looking for new typing costs next to nothing when there is none. */
    private var written: Pair<String, String>
    /** Typing is written a moment after it starts: keystrokes close together make one change. */
    private var committing: Job? = null
    private val watcher: Job

    val title: String get() = DraftText.title(seen)
    val body: String get() = DraftText.body(seen)

    init {
        written = DraftText.title(seen) to DraftText.body(seen)
        if (signIn == null) status(Status.NotSignedIn)
        // A new draft only reaches the hub once something is typed into it.
        if (!DraftDocs.isEmpty(seen)) connect()
        // A sync round can change the document without a socket message; show what it brought.
        watcher = scope.launch {
            var last = clock()
            while (open) {
                delay(WATCH_MS)
                val now = clock()
                // Far more time went by than was waited for: the phone slept, and the socket didn't outlive it.
                if (now - last > SLEPT_MS) wake()
                last = now
                guarded("catching up") { catchUp() }
            }
        }
    }

    /**
     * The title or text in the editor changed. It goes into the document a moment later, together with whatever else is
     * typed by then, so a burst of typing is one change rather than one per key: the document stays small and the other
     * devices get fewer, larger updates.
     */
    fun edited() {
        if (!open || committing?.isActive == true) return
        committing = scope.launch { delay(COALESCE_MS); guarded("saving typing") { commit() } }
    }

    /** The editor's caret moved: the other devices hear where it is, a moment later. */
    fun moved() {
        if (!open || sharing?.isActive == true) return
        sharing = scope.launch { delay(PRESENCE_MS); guarded("sharing the cursor") { share() } }
    }

    /** The phone may be about to sleep, or the tool to be stopped: everything typed is kept on the phone now. */
    fun keep() {
        if (!open) return
        guarded("saving typing") { commit() }
        store.save(id)
        unsaved = false
    }

    /**
     * The phone slept, or the tool was in the background. A socket from before then is usually dead, but isn't found
     * out for a minute, while nothing typed on either side gets across. So a new one is opened right away.
     */
    fun wake() {
        if (!open) return
        guarded("saving typing") { commit() }
        backoff = 1_000L
        val old = socket
        socket = null
        forgetOthers()
        old?.cancel()
        if (!DraftDocs.isEmpty(seen)) connect()
    }

    private fun forgetOthers() {
        shared?.let { left += it }
        shared = null
        presences.clear()
        others.value = emptyList()
    }

    private fun share() {
        val socket = socket ?: return
        if (!open || DraftDocs.isEmpty(seen)) return
        commit()
        val at = DraftText.cursorAt(seen, current().start)
        if (at == shared) return
        shared = at
        socket.send(buildJsonObject {
            put("type", "presence")
            put("name", NAME)
            at.first?.let { put("cursor", it) }
            put("index", at.second)
        }.toString())
    }

    private fun heard(text: String) {
        val o = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
        if (o["type"]?.jsonPrimitive?.contentOrNull != "presence") return
        val peer = o["peer"]?.jsonPrimitive?.contentOrNull ?: return
        val name = o["name"]?.jsonPrimitive?.contentOrNull
        val cursor = o["cursor"]?.jsonPrimitive?.contentOrNull
        val index = o["index"]?.jsonPrimitive?.intOrNull
        if (o["gone"]?.jsonPrimitive?.booleanOrNull == true) presences.remove(peer)
        // This phone's own cursor, from a socket that died in its sleep and that the hub still counts as open. The name
        // alone doesn't tell: another Light Phone has the same one.
        else if (name == NAME && cursor to index in left) return
        else presences[peer] = Triple(name ?: "Another device", cursor, index)
        placeOthers()
    }

    /** Places the other devices' cursors in the text as it is now. */
    private fun placeOthers() {
        others.value = presences.mapNotNull { (peer, said) ->
            DraftText.offsetOf(seen, said.second, said.third)?.let { OtherCursor(peer, said.first, it) }
        }
    }

    /** Writes what the editor shows into the document, where it differs, and sends it. */
    private fun commit() {
        if (!open) return
        committing?.cancel()
        committing = null
        val (title, body) = current()
        if (title to body == written) return
        val fresh = DraftDocs.isEmpty(seen)
        if (fresh && title.isBlank() && body.isBlank()) return
        if (fresh) DraftText.create(seen, id, Otso.newFormat.value, newKind)
        val titled = DraftText.setTitle(seen, title)
        val changed = DraftText.setBody(seen, body) || titled
        written = title to body
        if (!changed && !fresh) return
        synchronized(doc) { doc.merge(seen) }
        flush()
        saveSoon()
        if (presences.isNotEmpty()) placeOthers()
        if (fresh) connect()
    }

    /** Leaves the draft: everything typed is kept on the phone, and the socket closes once it has been sent. */
    fun close() {
        if (!open) return
        guarded("saving typing") { commit() }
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
        socket = sockets.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                scope.launch {
                    if (socket !== webSocket) return@launch
                    backoff = 1_000L
                    CrashLog.step("live sync connected")
                    status(Status.Live)
                    // The hub knows nothing of this phone's last socket, so the exchange starts over.
                    guarded("starting live sync") {
                        synchronized(doc) { state.free(); state = SyncState() }
                        flush()
                        shared = null
                        share()
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                scope.launch {
                    if (socket !== webSocket) return@launch
                    guarded("showing another device's cursor") { heard(text) }
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                val data = bytes.toByteArray()
                scope.launch {
                    if (socket !== webSocket) return@launch
                    guarded("applying a change from the hub") {
                        synchronized(doc) { doc.receiveSyncMessage(state, data) }
                        flush()
                        catchUp()
                    }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code
                scope.launch { dropped(webSocket, code) }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                scope.launch { dropped(webSocket, null) }
            }
        })
    }

    private fun dropped(webSocket: WebSocket, code: Int?) {
        if (socket !== webSocket) return
        CrashLog.step("live sync dropped (${code ?: "no response"})")
        socket = null
        forgetOthers()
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
        // What the editor shows goes in first, or the document's older text would replace it on screen.
        commit()
        val shown = current()
        val places = synchronized(doc) {
            if (DraftDocs.heads(doc).toSet() == DraftDocs.heads(seen).toSet()) return
            // The letters the caret is between, found again once the change is in.
            val start = DraftText.hold(seen, shown.start)
            val end = if (shown.end == shown.start) start else DraftText.hold(seen, shown.end)
            seen.merge(doc)
            start to end
        }
        saveSoon()
        if (presences.isNotEmpty()) placeOthers()
        val now = Shown(DraftText.title(seen), DraftText.body(seen), DraftText.find(seen, places.first), DraftText.find(seen, places.second))
        written = now.title to now.body
        arrived(now)
        if (socket == null && !DraftDocs.isEmpty(seen)) connect()
    }

    /**
     * Runs [block], and if Automerge or the socket throws, notes it and drops the live connection (it starts over)
     * rather than letting the tool crash. Typing is kept either way.
     */
    private inline fun guarded(what: String, block: () -> Unit) {
        try {
            block()
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Throwable) {
            CrashLog.step("error $what: $e")
            val current = socket
            socket = null
            current?.cancel()
            status(Status.Offline)
            if (open) scope.launch { delay(backoff); if (open && socket == null) connect() }
        }
    }

    /** Keeps the document a second later, also while typing goes on, so a phone that dies mid-sentence loses little. */
    private fun saveSoon() {
        unsaved = true
        if (saving?.isActive == true) return
        saving = scope.launch {
            while (unsaved) {
                delay(1_000)
                unsaved = false
                withContext(Dispatchers.IO) { store.save(id) }
            }
        }
    }

    companion object {
        private const val COALESCE_MS = 150L
        private const val PRESENCE_MS = 250L
        private const val WATCH_MS = 2_000L
        private const val SLEPT_MS = 10_000L
        /** How this phone is named next to its cursor on the other devices. */
        const val NAME = "Light Phone"
        val http: OkHttpClient by lazy { OkHttpClient.Builder().pingInterval(30, TimeUnit.SECONDS).build() }
    }
}
