package run.otso.android

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import run.otso.core.OtsoEntry
import run.otso.core.OtsoException
import run.otso.core.OtsoPairing
import run.otso.core.OtsoServerClient
import run.otso.core.OtsoServerInfo
import java.net.URI

/** The optional second connection beside the website: an Otso server on the person's Mac, paired with `otso pair`. */
class OtsoServerState(private val storage: Storage) {
    var server by mutableStateOf(storage.prefs.getString("otsoServer", null))
        private set
    private var api = storage.prefs.getString("otsoApi", null)
    var info by mutableStateOf<OtsoServerInfo?>(null)
        private set
    /** A pairing link waiting for the person to confirm it. */
    var pending by mutableStateOf<OtsoPairing?>(null)
    var connecting by mutableStateOf(false)
        private set
    var problem by mutableStateOf<String?>(null)
    /** The entry shown on the document screen. */
    var opened by mutableStateOf<OtsoEntry?>(null)

    val isConnected: Boolean get() = server != null
    val host: String? get() = server?.let { runCatching { URI(it).rawAuthority }.getOrNull() ?: it }

    val client: OtsoServerClient? get() {
        val server = server ?: return null
        val api = api ?: return null
        val token = storage.secrets.token(account(server)) ?: return null
        return OtsoServerClient(api, token, cache = storage.archive)
    }

    /** What was saved from this server, for when the Mac can't be reached. */
    val archive get() = storage.archive

    private fun account(server: String) = "otso-server:$server"

    /** Opens an otso://pair link: it is shown for confirmation, never used silently. */
    fun receive(link: String) {
        try { pending = OtsoPairing.parse(link) } catch (e: OtsoException) { problem = e.message }
    }

    suspend fun confirm() {
        val pairing = pending ?: return
        connecting = true
        try {
            val api = OtsoServerClient.discover(pairing.server)
            val info = OtsoServerClient(api, pairing.token).info()
            server?.let {
                if (it != pairing.server) {
                    storage.secrets.delete(account(it))
                    // What was saved came from the other Mac.
                    storage.archive.clear()
                }
            }
            storage.secrets.save(pairing.token, account(pairing.server))
            storage.prefs.edit().putString("otsoServer", pairing.server).putString("otsoApi", api).apply()
            this.api = api
            this.info = info
            server = pairing.server
            pending = null
        } catch (e: OtsoException) {
            problem = e.message
        } finally {
            connecting = false
        }
    }

    /** Reads what the server offers. Quiet when the Mac is out of reach, since that is often expected. */
    suspend fun refresh() {
        val client = client ?: return
        try { info = client.info() } catch (e: OtsoException) { if (e.status == 401) problem = e.message } catch (_: Exception) {}
    }

    fun disconnect() {
        server?.let { storage.secrets.delete(account(it)) }
        storage.prefs.edit().remove("otsoServer").remove("otsoApi").apply()
        // The saved copies are of that server's archive; they go with it.
        storage.archive.clear()
        server = null; api = null; info = null
    }

    /** A feature is offered when the server lists it. Before the first answer, assume the v1 basics. */
    /** Capture needs the server to say so, since older servers don't take it. */
    val canCapture: Boolean get() = info?.canCapture ?: false

    fun offers(feature: String): Boolean = info?.has(feature) ?: (feature in setOf("search", "documents", "on-this-day", "sources"))
}
