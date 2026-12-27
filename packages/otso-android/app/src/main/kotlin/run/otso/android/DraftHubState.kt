package run.otso.android

import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import run.otso.core.Account
import run.otso.core.Draft
import run.otso.core.DraftDocs
import run.otso.core.DraftHub
import run.otso.core.DraftHubSignIn
import run.otso.core.DraftHubSync
import run.otso.core.LiveDraft
import java.util.concurrent.TimeUnit

/**
 * Drafts through the person's own drafts hub (packages/otso-drafts-hub): every device keeps each draft as an
 * Automerge document, changes merge instead of making copies, and a draft open on two devices updates live as
 * either one types. It signs in with the site's token, so it never asks for a sign-in of its own. When it's on,
 * the hub keeps the GitHub copy and this phone's own GitHub sync rests.
 */
class DraftHubState(
    private val storage: Storage,
    private val scope: CoroutineScope,
    private val account: () -> Account?,
    private val openDraft: () -> String?,
    private val drafts: () -> List<Draft>,
    /** Called after drafts were added, changed or removed from the hub. */
    private val pulled: () -> Unit,
) {
    var url by mutableStateOf(storage.prefs.getString("draftHub", null))
        private set
    var syncing by mutableStateOf(false)
        private set
    var synced by mutableStateOf(storage.long("draftHubSynced"))
        private set
    var problem by mutableStateOf<String?>(null)
        private set
    /** The open draft is connected for live editing. */
    var live by mutableStateOf(false)
        private set

    val isOn: Boolean get() = url != null && account() != null

    private val http = OkHttpClient.Builder().pingInterval(30, TimeUnit.SECONDS).build()
    private val main = Handler(Looper.getMainLooper())
    private var engine: Pair<String, DraftHubSync>? = null
    private var pending: Job? = null
    private var again = false
    private var events: WebSocket? = null
    private var listening = false
    /** Bumped when the address changes, so a round still running for the old hub changes nothing here. */
    private var generation = 0

    private fun token(): String? = account()?.me?.let { storage.secrets.token(it) }

    private fun hub(): DraftHubSync? {
        val address = url ?: return null
        engine?.let { if (it.first == address) return it.second }
        return DraftHubSync(DraftHub(address, ::token), storage.draftDocs).also { engine = address to it }
    }

    fun setURL(value: String?) {
        val next = value?.trim()?.ifEmpty { null }?.let(DraftHub::normalize)
        if (next == url) return
        if (next != null && next.toHttpUrlOrNull()?.takeIf { it.scheme == "https" || it.scheme == "http" } == null) {
            problem = "That isn’t a web address the phone can reach."
            return
        }
        storage.prefs.edit().apply { if (next == null) remove("draftHub") else putString("draftHub", next) }.apply()
        url = next
        problem = null
        generation++
        pending?.cancel()
        pending = null
        syncing = false
        again = false
        engine = null
        stopListening()
        if (next != null) { schedule(); listen() }
    }

    /** A draft was deleted or posted here. */
    fun deleted(id: String, posted: Boolean = false) { if (isOn) hub()?.deleted(id, posted) }

    /** Syncs soon; several changes in a row make one pass. */
    fun schedule(after: Long = 800) {
        if (!isOn) return
        if (syncing) { again = true; return }
        pending?.cancel()
        pending = scope.launch { delay(after); run() }
    }

    private suspend fun run() {
        val sync = hub() ?: return
        val round = generation
        syncing = true
        val local = drafts()
        val open = openDraft()
        try {
            withContext(Dispatchers.IO) {
                sync.sync(local, open) { change -> withContext(Dispatchers.Main) { round == generation && apply(change) } }
            }
            if (round != generation) return
            problem = null
            synced = System.currentTimeMillis().also { storage.setLong("draftHubSynced", it) }
        } catch (e: CancellationException) { throw e } catch (e: DraftHubSignIn) {
            if (round == generation) problem = e.message
        } catch (e: Exception) {
            if (round == generation) problem = e.message ?: "Couldn’t reach the drafts hub."
        } finally {
            // A round for an address since changed leaves the flags to the rounds that followed it.
            if (round == generation) syncing = false
        }
        if (again) { again = false; schedule() }
    }

    /**
     * Makes one change from the hub on this phone, unless the draft changed here while the round ran or is open in
     * the composer. Then it waits, and the next round merges again.
     */
    private fun apply(change: DraftHubSync.Change): Boolean {
        if (openDraft()?.uppercase() == change.id.uppercase()) return false
        val stored = runCatching { storage.drafts.load() }.getOrElse { return false }
        val current = stored.firstOrNull { it.id.uppercase() == change.id.uppercase() }
        if (current != change.previous) return false
        when (change) {
            is DraftHubSync.Change.Save -> storage.drafts.save(change.draft)
            is DraftHubSync.Change.Remove -> storage.drafts.delete(change.previous.id)
            // The same draft the hub has under another id: the hub's id takes over.
            is DraftHubSync.Change.Replace -> { storage.drafts.save(change.draft); storage.drafts.delete(change.previous.id) }
        }
        pulled()
        return true
    }

    // Every device hears when any draft changes, while the app is open.

    fun listen() {
        listening = true
        if (!isOn || events != null) return
        val auth = DraftHub(url!!, ::token)
        val header = auth.authorization() ?: return
        // An address saved by an older version may not parse: that is a settings problem, not a crash.
        val request = runCatching { Request.Builder().url(auth.eventsURL().replaceFirst("ws", "http")).header("Authorization", header).build() }
            .getOrElse { problem = "The drafts hub address isn’t valid."; return }
        events = http.newWebSocket(request,
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    main.post {
                        // The draft open in the composer comes over its own socket; its typing needs no round.
                        val open = openDraft()
                        if (open != null && changedDraft(text)?.equals(open, ignoreCase = true) == true) return@post
                        schedule(300)
                    }
                }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { main.post { retryListening(webSocket) } }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { main.post { retryListening(webSocket) } }
            })
    }

    /** The draft an events message names: `{"type":"changed","draft":{"id":…}}`. */
    private fun changedDraft(text: String): String? = runCatching {
        ((Json.parseToJsonElement(text) as? JsonObject)?.get("draft") as? JsonObject)?.get("id")?.jsonPrimitive?.content
    }.getOrNull()

    private fun retryListening(socket: WebSocket) {
        if (events !== socket) return
        events = null
        if (listening) main.postDelayed({ if (listening) listen() }, 15_000)
    }

    fun stopListening() {
        listening = false
        events?.close(1000, null)
        events = null
    }

    /**
     * Live editing for the draft open in the composer. [arrived] gets the draft as it reads after another device's
     * change, on the main thread. Every call must come from the main thread.
     */
    fun connect(draft: Draft, current: () -> Draft, arrived: (Draft) -> Unit): Live? {
        val sync = hub() ?: return null
        if (!isOn) return null
        return Live(sync, draft.id, current, arrived).also { editing = it }
    }

    /** The draft open in the composer. */
    private var editing: Live? = null

    /**
     * The app is on screen again. A socket from before the phone slept is usually dead, but isn't found out for a
     * minute, while nothing typed on either side gets across: the open draft connects anew right away.
     */
    fun resumed() {
        listen()
        editing?.wake()
    }

    inner class Live(private val sync: DraftHubSync, private val id: String, private val current: () -> Draft, private val arrived: (Draft) -> Unit) {
        private var socket: WebSocket? = null
        private var open = true
        private var delay = 1_000L
        private val doc = sync.document(id)
        /** Made once the draft reaches the hub, from the document as the composer then shows it. */
        private var session: LiveDraft? = null

        private val initial = current()
        /** The other devices with this draft open, and where their carets are in the body. */
        var others by mutableStateOf<List<LiveDraft.OtherCursor>>(emptyList())
            private set
        private var caret: Int? = null
        private val shareLater = Runnable { if (open) share() }

        // A new, empty draft, or a post opened for editing but not yet changed, only reaches the hub once something
        // is typed into it.
        init { if (!DraftDocs.isEmpty(doc) || (!initial.isBlank && storage.drafts.load().any { it.id == id })) start() }

        private fun start() {
            // Edits made here while away go in, and what other devices wrote since comes back.
            sync.open(current())?.let(arrived)
            session = LiveDraft(id, doc) { message -> socket?.send(message.toByteString()) }
            connect()
        }

        /** Writes what the composer shows, and shows what the document holds beyond it. */
        private fun write(draft: Draft = current()) {
            val session = session ?: return
            session.edit(draft)?.let(arrived)
            place()
        }

        /** Places the other devices' cursors in the body as it reads now. */
        private fun place() {
            // Not this device's own, from a socket that died in its sleep and that the hub still counts as open.
            others = session?.cursors().orEmpty().filter { it.name != storage.deviceName }
        }

        /** Tells the other devices where the caret is now, if it moved. */
        private fun share() {
            val session = session ?: return
            val socket = socket ?: return
            val at = caret ?: return
            write()
            session.presence(storage.deviceName, at)?.let { socket.send(it) }
        }

        private fun connect() {
            val hub = DraftHub(url ?: return, ::token)
            val header = hub.authorization() ?: return
            val request = runCatching { Request.Builder().url(hub.socketURL(id).replaceFirst("ws", "http")).header("Authorization", header).build() }
                .getOrElse { problem = "The drafts hub address isn’t valid."; return }
            socket = http.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    main.post {
                        if (socket !== webSocket) return@post
                        delay = 1_000L
                        live = true
                        // What was typed while offline goes first.
                        write()
                        session?.connected()
                        share()
                    }
                }
                override fun onMessage(webSocket: WebSocket, text: String) {
                    main.post {
                        if (socket !== webSocket) return@post
                        if (session?.heard(text) == true) place()
                    }
                }
                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    val data = bytes.toByteArray()
                    main.post {
                        if (socket !== webSocket) return@post
                        // Typing not yet written goes in first, so the merge keeps it.
                        write()
                        session?.receive(data, current())?.let(arrived)
                        place()
                    }
                }
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { main.post { dropped(webSocket, response?.code) } }
                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { main.post { dropped(webSocket, null) } }
            })
        }

        private fun dropped(webSocket: WebSocket, status: Int?) {
            if (socket !== webSocket) return
            socket = null
            live = false
            session?.forgetCursors()
            others = emptyList()
            if (status == 401 || status == 403) { problem = DraftHubSignIn().message; return }
            if (!open) return
            main.postDelayed({ if (open && socket == null) connect() }, delay)
            delay = (delay * 2).coerceAtMost(30_000)
        }

        /** Replaces the socket with a new one, sending what was typed meanwhile. */
        fun wake() {
            if (!open || session == null) return
            val old = socket
            socket = null
            live = false
            delay = 1_000L
            session?.forgetCursors()
            others = emptyList()
            old?.cancel()
            connect()
        }

        /**
         * The composer saved [draft] to the phone. The document and its base are saved with it, so that after the app
         * is stopped the saved draft and the document still agree.
         */
        fun saved(draft: Draft) {
            val session = session ?: return
            if (!open) return
            val base = session.snapshot(draft)
            sync.keep(id, socket != null && session.inSync, base)
        }

        /** A change typed here. */
        fun edit(draft: Draft) {
            if (!open) return
            if (session == null) { if (draft.isBlank || draft == initial) return; start() }
            write(draft)
        }

        /**
         * The caret moved to [offset] in the body (null when it is somewhere else). The other devices hear where it is
         * once it has been still for a quarter of a second, as the Light Phone does.
         */
        fun moved(offset: Int?) {
            if (!open || offset == null || offset == caret) return
            caret = offset
            main.removeCallbacks(shareLater)
            main.postDelayed(shareLater, 250)
        }

        fun close() {
            if (!open) return
            open = false
            if (editing === this) editing = null
            main.removeCallbacks(shareLater)
            others = emptyList()
            val session = session ?: return
            // The composer saves what it shows as it closes; the base is the document holding exactly that.
            val base = session.snapshot(current())
            val inSync = socket != null && session.inSync
            socket?.close(1000, null)
            socket = null
            live = false
            sync.keep(id, inSync, base)
            session.close()
        }
    }
}
