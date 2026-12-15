package run.otso.lightphone

import com.thelightphone.sdk.LightFileShare
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import run.otso.core.DraftHubSignIn
import java.io.File

/**
 * The tool's one copy of its drafts and sign-in, shared by every screen. [start] runs once, with the tool's private
 * files folder and its Tool Manager share.
 */
object Otso {
    private lateinit var signIns: SignInStore
    private lateinit var share: LightFileShare
    lateinit var store: DraftStore
        private set

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private val _signIn = MutableStateFlow<HubSignIn?>(null)
    val signIn: StateFlow<HubSignIn?> = _signIn
    private val _drafts = MutableStateFlow<List<DraftSummary>>(emptyList())
    val drafts: StateFlow<List<DraftSummary>> = _drafts
    /** A line about syncing for the list, or null when all is well. */
    private val _problem = MutableStateFlow<String?>(null)
    val problem: StateFlow<String?> = _problem
    private val _syncing = MutableStateFlow(false)
    val syncing: StateFlow<Boolean> = _syncing

    private var started = false
    private var pending: Job? = null
    private var again = false
    private var events: WebSocket? = null
    private var listening = false

    fun start(filesDir: File, fileShare: LightFileShare) {
        if (started) return
        started = true
        CrashLog.install(filesDir)
        signIns = SignInStore(File(filesDir, "hub.json"))
        share = fileShare
        store = DraftStore(File(filesDir, "drafts"))
        _signIn.value = signIns.load()
        importSignIn()
        refresh()
        _signIn.value?.let { signIn -> scope.launch(Dispatchers.IO) { CrashLog.send(signIn) } }
    }

    /**
     * Takes a sign-in sent from the Tool Manager's form on a computer, then removes the form's file, so the token only
     * stays in the tool's private files.
     */
    fun importSignIn(): Boolean {
        if (!started) return false
        val files = share.list(HubSignIn.FORM_PATH).filter { it.isFile }.sortedBy { it.lastModified }
        var found: HubSignIn? = null
        for (file in files) {
            val path = "${HubSignIn.FORM_PATH}/${file.name}"
            share.read(path) { it.readText() }?.let(HubSignIn::fromForm)?.let { found = it }
            share.delete(path)
        }
        val signIn = found ?: return false
        setSignIn(signIn)
        return true
    }

    fun setSignIn(signIn: HubSignIn?) {
        if (signIn == null) signIns.clear() else signIns.save(signIn)
        _signIn.value = signIn
        _problem.value = null
        stopListening()
        if (signIn != null) { schedule(0); listen() }
    }

    /** Reads the list again, off the main thread: the first time, every draft's document is loaded from storage. */
    fun refresh() {
        scope.launch { _drafts.value = withContext(Dispatchers.IO) { store.drafts() } }
    }

    /** Syncs soon; several changes in a row make one round. */
    fun schedule(after: Long = 500) {
        if (_signIn.value == null) return
        if (_syncing.value) { again = true; return }
        pending?.cancel()
        pending = scope.launch { delay(after); sync() }
    }

    private suspend fun sync() {
        val signIn = _signIn.value ?: return
        _syncing.value = true
        try {
            val changed = withContext(Dispatchers.IO) { store.sync(signIn.hub()) }
            _problem.value = null
            if (changed) refresh()
        } catch (e: CancellationException) { throw e } catch (e: DraftHubSignIn) {
            _problem.value = "The hub didn’t accept the token. Sign in again."
        } catch (e: Exception) {
            _problem.value = "Offline. Drafts sync when the hub can be reached."
        } finally {
            _syncing.value = false
        }
        refresh()
        if (again) { again = false; schedule() }
    }

    // While the list is open, the hub says when any draft changes anywhere.

    fun listen() {
        listening = true
        val signIn = _signIn.value ?: return
        if (events != null) return
        val request = runCatching {
            Request.Builder().url(signIn.hub().eventsURL().replaceFirst("ws", "http")).header("Authorization", "Bearer ${signIn.token}").build()
        }.getOrElse { _problem.value = "The hub address isn’t valid."; return }
        events = LiveEditor.http.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) { scope.launch { schedule(300) } }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { scope.launch { retry(webSocket) } }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { scope.launch { retry(webSocket) } }
        })
    }

    private suspend fun retry(socket: WebSocket) {
        if (events !== socket) return
        events = null
        delay(15_000)
        if (listening) listen()
    }

    fun stopListening() {
        listening = false
        events?.close(1000, null)
        events = null
    }
}
