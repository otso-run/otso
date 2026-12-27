package run.otso.lightphone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.automerge.Document
import org.automerge.SyncState
import java.io.File
import java.util.concurrent.Executors
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/** The live editor against a hub in memory that speaks the real one's protocol: Automerge sync messages. */
class LiveEditorTest {
    private val id = "0F8C2B7A-1234-4C55-9ABC-0123456789AB"
    private val main = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private val scope = CoroutineScope(main + Job())
    private val folder = File.createTempFile("drafts", "").also { it.delete() }
    private val hub = Hub()

    @AfterTest
    fun stop() { scope.cancel(); main.close(); folder.deleteRecursively() }

    /** The draft on the hub, and the sockets open to it. A dead one, as after sleep, swallows what is sent and says nothing. */
    private inner class Hub : WebSocket.Factory {
        val doc = Document()
        val sockets = mutableListOf<Socket>()

        inner class Socket(private val request: Request, val listener: WebSocketListener) : WebSocket {
            var state = SyncState()
            var dead = false
            var open = true
            fun flush() {
                while (open && !dead) listener.onMessage(this, (doc.generateSyncMessage(state).orElse(null) ?: return).toByteString())
            }
            override fun send(bytes: ByteString): Boolean {
                if (dead || !open) return true
                doc.receiveSyncMessage(state, bytes.toByteArray())
                sockets.forEach { it.flush() }
                return true
            }
            override fun send(text: String) = true
            override fun close(code: Int, reason: String?): Boolean { open = false; return true }
            override fun cancel() { open = false }
            override fun queueSize() = 0L
            override fun request() = request
        }

        override fun newWebSocket(request: Request, listener: WebSocketListener): WebSocket = Socket(request, listener).also {
            sockets += it
            listener.onOpen(it, Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(101).message("").build())
            it.flush()
        }

        /** Another device makes the text read [body]. */
        fun type(body: String) { DraftText.setBody(doc, body); sockets.forEach { it.flush() } }
    }

    /** What the phone's screen holds, changed by typing and by what arrives. */
    private var title = ""
    private var body = ""
    private var caret = 0
    private var now = 0L

    private fun open(text: String): LiveEditor {
        DraftText.create(hub.doc, id)
        DraftText.setBody(hub.doc, text)
        val store = DraftStore(folder)
        store.document(id).merge(hub.doc)
        body = text
        caret = text.length
        return LiveEditor(
            scope, store, HubSignIn("https://drafts.example.com", "token"), id, "note",
            current = { LiveEditor.Shown(title, body, caret) },
            arrived = { title = it.title; body = it.body; caret = it.start },
            status = {}, sockets = hub, clock = { now },
        )
    }

    private suspend fun until(what: String, check: () -> Boolean) {
        repeat(100) { if (withContext(main) { check() }) return; kotlinx.coroutines.delay(50) }
        assertTrue(false, "Never: $what. The phone shows \"$body\", the hub has \"${DraftText.body(hub.doc)}\".")
    }

    @Test
    fun aLetterTypedAsAnotherDevicesChangeArrivesIsKept() = runBlocking {
        val live = withContext(main) { open("one") }
        until("connected") { hub.sockets.size == 1 }
        withContext(main) {
            // The letter is on the screen, but the editor hasn't been told of it yet.
            body = "one!"; caret = 4
            hub.type("zero one")
        }
        until("both") { body == "zero one!" && DraftText.body(hub.doc) == "zero one!" }
        assertEquals(9, caret)
        withContext(main) { live.close() }
    }

    @Test
    fun theTitleGoesOutWithoutBeingFinished() = runBlocking {
        val live = withContext(main) { open("text") }
        withContext(main) { title = "Tit"; live.edited() }
        until("the title") { DraftText.title(hub.doc) == "Tit" }
        withContext(main) { live.close() }
    }

    @Test
    fun aNewConnectionOpensAfterSleep() = runBlocking {
        val live = withContext(main) { open("one") }
        until("connected") { hub.sockets.size == 1 }
        withContext(main) {
            hub.sockets[0].dead = true
            body = "one two"; live.edited()
        }
        kotlinx.coroutines.delay(400)
        assertEquals("one", DraftText.body(hub.doc))
        // The clock jumped: the phone was asleep.
        withContext(main) { now += 60_000 }
        until("sent") { DraftText.body(hub.doc) == "one two" }
        assertEquals(2, hub.sockets.size)
        withContext(main) { live.close() }
    }

    @Test
    fun keepingWritesWhatIsOnTheScreenAtOnce() = runBlocking {
        withContext(main) { open("one").also { body = "one two" }.keep() }
        assertEquals("one two", DraftStore(folder).drafts().single().body)
    }

    @Test
    fun theCaretStaysBetweenItsLetters() {
        val doc = Document()
        DraftText.create(doc, id)
        DraftText.setBody(doc, "👋 one two")
        fun after(offset: Int, vararg texts: String): Int {
            val copy = doc.fork()
            val place = DraftText.hold(copy, offset)
            texts.forEach { DraftText.setBody(copy, it) }
            return DraftText.find(copy, place)
        }
        // Changes before and after it in one go, which a comparison of the two texts can't tell apart from one big change.
        assertEquals("👋 so one".length, after("👋 one".length, "👋 so one two", "👋 so one two three"))
        assertEquals("👋 one two".length, after("👋 one two".length, "👋 one two three"))
        assertEquals("👋 ".length, after("👋 one".length, "👋  two"))
        assertEquals(0, after(0, "Hi 👋 one two"))
        assertNotEquals(0, after("👋 one two".length, "👋 "))
    }
}
