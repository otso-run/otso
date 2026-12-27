package run.otso.android

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import run.otso.core.Attachment
import run.otso.core.Draft
import run.otso.core.DraftExport
import run.otso.core.DraftMirror
import run.otso.core.GitHubClient
import run.otso.core.GitHubDeviceCode
import run.otso.core.GitHubDeviceFlow
import run.otso.core.GitHubRepository
import run.otso.core.OtsoException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import java.util.UUID

/**
 * Keeps drafts in a GitHub repository the person picks, both ways: drafts saved here are written there, and drafts
 * written there by the iPhone, the reMarkable or another phone are read in. Separate from posting to their site.
 */
class GitHubBackup(
    private val storage: Storage,
    private val scope: CoroutineScope,
    /** The draft open in the composer, which is never replaced under the cursor. */
    private val openDraft: () -> String? = { null },
    /** Called after drafts were added, changed or removed from the repository. */
    private val pulled: () -> Unit = {},
) {
    @Serializable
    data class Connection(val login: String, val repository: GitHubRepository? = null, val folder: String = "drafts")

    var connection by mutableStateOf(storage.read(Connection.serializer(), "github"))
        private set
    var syncing by mutableStateOf(false)
        private set
    var synced by mutableStateOf(storage.long("githubSynced"))
        private set
    /** Drafts read from the repository in the last pass that read any. */
    var received by mutableStateOf(0)
        private set
    /** The last failure, shown in Settings. Drafts stay on the device and are tried again on the next save. */
    var problem by mutableStateOf<String?>(null)
        private set

    /**
     * GitHub turned the saved sign-in away, or it can't be read. Settings then offers to sign in again, which keeps the
     * repository, the folder and what has already been synced.
     */
    var needsSignIn by mutableStateOf(false)
        private set

    private var pending: Job? = null
    /** Drafts with a newer version on GitHub, held back while open in the composer. */
    private var waiting = emptySet<String>()

    fun waitsFor(id: String): Boolean = id in waiting
    private var again = false
    private val tokenAccount = "github:token"

    val isOn: Boolean get() = connection?.repository != null
    private val client: GitHubClient? get() = storage.secrets.token(tokenAccount)?.let(::GitHubClient)
    /** No token is saved. One that can't be read right now isn't missing and mustn't ask for a new sign-in. */
    private val tokenMissing: Boolean get() = !storage.secrets.has(tokenAccount)

    init {
        if (connection != null && tokenMissing) rejected()
    }

    companion object {
        /** The OAuth app's public client ID. Without one, only a token can be used. */
        val clientId: String? = BuildConfig.OTSO_GITHUB_CLIENT_ID.trim().ifEmpty { null }
        const val SIGN_IN_AGAIN = "GitHub no longer accepts this sign-in. Sign in again to keep syncing."
    }

    // Signing in

    suspend fun startSignIn(): GitHubDeviceCode {
        val id = clientId ?: throw OtsoException("This build has no GitHub client ID. Use a token instead.")
        return GitHubDeviceFlow().start(id)
    }

    suspend fun finishSignIn(code: GitHubDeviceCode) {
        val id = clientId ?: return
        signIn(GitHubDeviceFlow().token(id, code))
    }

    suspend fun signIn(token: String) {
        val value = token.trim()
        if (value.isEmpty()) throw OtsoException("Enter a token.")
        val login = GitHubClient(value).login()
        storage.secrets.save(value, tokenAccount)
        // Signing in again as the same account keeps the repository, the folder and what was synced. Another account
        // picks its repository again.
        if (!connection?.login.equals(login, ignoreCase = true)) save(Connection(login))
        needsSignIn = false
        problem = null
        schedule(0)
    }

    /** Forgets the sign-in and the repository. Files already in the repository stay there. */
    fun disconnect() {
        pending?.cancel(); pending = null
        storage.secrets.delete(tokenAccount)
        storage.write(Connection.serializer(), "github", null)
        storage.write(DraftMirror.serializer(), "githubMirror", null)
        storage.setLong("githubSynced", null)
        connection = null; synced = null; problem = null; needsSignIn = false
    }

    // Repository

    suspend fun repositories(): List<GitHubRepository> = signedIn { it.repositories() }

    suspend fun createRepository(name: String): GitHubRepository = signedIn { it.createPrivateRepository(name) }

    /** Runs a call with the saved sign-in, and asks for a new one when GitHub turns it away. */
    private suspend fun <T> signedIn(work: suspend (GitHubClient) -> T): T {
        val client = client ?: run {
            if (!tokenMissing) throw OtsoException("Couldn’t read your GitHub sign-in. Try again.")
            rejected(); throw OtsoException(SIGN_IN_AGAIN)
        }
        try { return work(client) }
        catch (e: OtsoException) { if (e.status == 401) { rejected(client); throw OtsoException(SIGN_IN_AGAIN, 401) }; throw e }
    }

    /**
     * The token was revoked, expired or lost. Drafts stay here and sync again once the person signs in. A 401 for a
     * token that a new sign-in has since replaced says nothing about the new one, so it is ignored.
     */
    private fun rejected(used: GitHubClient? = null) {
        if (connection == null) return
        val current = client?.token
        if (used != null && current != null && current != used.token) return
        needsSignIn = true
        problem = SIGN_IN_AGAIN
    }

    /** Starts copying every draft to this repository. */
    fun choose(repository: GitHubRepository) {
        val current = connection ?: return
        save(current.copy(repository = repository))
        problem = null
        schedule(0)
    }

    fun setFolder(folder: String) {
        val current = connection ?: return
        val normalized = DraftMirror.normalize(folder)
        if (normalized == current.folder) return
        save(current.copy(folder = normalized))
        schedule(0)
    }

    private fun save(value: Connection) {
        connection = value
        storage.write(Connection.serializer(), "github", value)
    }

    // Syncing

    /** Sends draft changes shortly, so several saves in a row become one pass. */
    fun schedule(delayMillis: Long = 1000) {
        if (!isOn) return
        if (syncing) { again = true; return }
        pending?.cancel()
        pending = scope.launch { delay(delayMillis); sync() }
    }

    suspend fun sync() {
        val connection = connection ?: return
        val repository = connection.repository ?: return
        if (syncing) return
        val client = client ?: run { if (tokenMissing) rejected(); return }
        syncing = true
        try {
            var mirror = storage.read(DraftMirror.serializer(), "githubMirror") ?: DraftMirror.create(repository.fullName, connection.folder)
            // Another repository or folder starts over. What is in the old one stays there.
            if (mirror.repository != repository.fullName || mirror.folder != DraftMirror.normalize(connection.folder)) {
                mirror = DraftMirror.create(repository.fullName, connection.folder)
            }
            // Drafts from other devices first, so a draft changed there isn't overwritten by the copy here.
            val deferred = mutableSetOf<String>()
            mirror = pull(client, mirror, deferred)
            // A draft whose newer version waits until it's closed isn't written either, or it would replace that version.
            waiting = deferred
            val steps = mirror.plan(storage.drafts.load()).filter { it.id !in deferred }
            if (steps.isNotEmpty()) {
                // A repository made public since it was chosen should say so in Settings.
                val current = client.repository(repository.fullName)
                if (current != repository && this.connection?.repository == repository) save(connection.copy(repository = current))
            }
            for (step in steps) {
                for ((path, data) in step.writes) {
                    stillWriting(mirror)
                    val sha = client.put(path, data, "Save draft: ${step.title}", mirror.drafts[step.id]?.files?.get(path), mirror.repository)
                    stillWriting(mirror)
                    mirror = mirror.wrote(path, sha, step.id); store(mirror)
                }
                for ((path, sha) in step.removals) {
                    stillWriting(mirror)
                    client.delete(path, "Remove draft: ${step.title}", sha, mirror.repository)
                    stillWriting(mirror)
                    mirror = mirror.removed(path, step.id); store(mirror)
                }
                mirror = mirror.finished(step); store(mirror)
            }
            problem = null
            needsSignIn = false
            synced = System.currentTimeMillis(); storage.setLong("githubSynced", synced)
        } catch (e: CancellationException) {
            // Disconnected or moved while writing.
        } catch (e: OtsoException) {
            if (e.status == 401) rejected(client) else problem = e.message
        } catch (e: Exception) {
            problem = e.message
        } finally {
            syncing = false
            if (again) { again = false; schedule() }
        }
    }

    /**
     * Reads the folder and brings in what other devices changed: new drafts, edits to drafts unchanged here, and
     * removals. A draft changed in both places keeps this device's copy, and the other one arrives as its own draft.
     */
    private suspend fun pull(client: GitHubClient, start: DraftMirror, deferred: MutableSet<String>): DraftMirror {
        var mirror = start
        val prefix = if (mirror.folder.isEmpty()) "" else "${mirror.folder}/"
        // A missing folder is an empty one only if the repository is still there; otherwise every draft would look deleted.
        val items = client.list(mirror.folder, mirror.repository) ?: run { client.repository(mirror.repository); emptyList() }
        val remote = items.filter { it.isFile && it.path.endsWith(".md") }.associate { it.path to it.sha }
        val media = if (items.any { !it.isFile && it.path == prefix + "media" }) {
            client.list(prefix + "media", mirror.repository).orEmpty().filter { it.isFile }.associate { it.path to it.sha }
        } else emptyMap()
        val pull = mirror.reconcile(remote, storage.drafts.load(), complete = items.size < GitHubClient.LIST_LIMIT)
        val open = openDraft()
        var count = 0
        // Drafts already saved are shown even if a later file can't be read.
        try {
            suspend fun read(path: String, id: String): Pair<Draft, List<String>>? {
                val text = client.read(path, mirror.repository)?.toString(Charsets.UTF_8) ?: return null
                val parsed = DraftExport.parse(text, id) ?: return null
                val attachments = mutableListOf<Attachment>(); val files = mutableListOf<String>()
                for ((attachment, file) in parsed.draft.attachments.zip(parsed.files)) {
                    stillWriting(mirror)
                    // A picture missing from the repository is left out rather than holding up the draft.
                    val data = client.read(prefix + file, mirror.repository) ?: continue
                    attachments += attachment.copy(data = data); files += file
                }
                // Its date is when the file last changed there, not when it was read here.
                val changed = client.changed(path, mirror.repository) ?: parsed.draft.modified
                return parsed.draft.copy(attachments = attachments, modified = changed) to files
            }

            for (path in pull.imports) {
                stillWriting(mirror)
                val (draft, files) = read(path, DraftExport.idImporting(path)) ?: continue
                stillWriting(mirror)
                storage.drafts.save(draft)
                mirror = mirror.read(draft, path, remote.getValue(path), files, media); store(mirror)
                count++
            }
            // The person may have opened or edited a draft while files were being read, so each is checked again just before
            // it is replaced or removed. One that changed meanwhile keeps its edits, and the other version arrives beside it.
            fun stillUnchanged(id: String): Boolean =
                id != openDraft() && storage.drafts.load().firstOrNull { it.id == id }?.let { mirror.unchanged(it) } == true
            fun keepBeside(draft: Draft) {
                storage.drafts.save(draft.copy(id = newId(), title = draft.title.ifEmpty { draft.displayTitle.take(40) } + " (other device)"))
            }
            for ((id, path) in pull.updates) {
                if (id == open) { deferred += id; continue } // Read on a later pass, once it's closed.
                stillWriting(mirror)
                val (draft, files) = read(path, id) ?: continue
                stillWriting(mirror)
                if (!stillUnchanged(id)) {
                    if (id == openDraft()) { deferred += id; continue }
                    // Now a conflict: this copy is written over the file, knowing its current version.
                    keepBeside(draft.copy(original = storage.drafts.load().firstOrNull { it.id == id }?.original)); count++
                    mirror = mirror.wrote(path, remote.getValue(path), id); store(mirror)
                    continue
                }
                // What the post looked like when it was opened for editing, and the custom social text, aren't in the
                // file, so this device's are kept.
                val local = storage.drafts.load().firstOrNull { it.id == id }
                val kept = draft.copy(original = local?.original, socialCopy = local?.socialCopy, position = local?.position)
                storage.drafts.save(kept)
                mirror = mirror.read(kept, path, remote.getValue(path), files, media); store(mirror)
                count++
            }
            for (path in pull.conflicts) {
                stillWriting(mirror)
                val (draft, _) = read(path, newId()) ?: continue
                stillWriting(mirror)
                // The other version is a new draft, written as a file of its own; this copy is written over the file.
                val owner = mirror.drafts.entries.firstOrNull { path in it.value.files }?.key
                keepBeside(draft.copy(original = owner?.let { id -> storage.drafts.load().firstOrNull { it.id == id }?.original }))
                owner?.let { mirror = mirror.wrote(path, remote.getValue(path), it); store(mirror) }
                count++
            }
            for (id in pull.deletions) {
                stillWriting(mirror)
                if (id == openDraft()) { deferred += id; continue }
                if (!stillUnchanged(id)) continue
                storage.drafts.delete(id)
                mirror = mirror.copy(drafts = mirror.drafts - id); store(mirror)
                count++
            }
            // A draft here whose file is already there, as after signing in again, takes the file over; this copy is written.
            for ((id, path) in pull.matches) { stillWriting(mirror); mirror = mirror.wrote(path, remote.getValue(path), id); store(mirror) }
            if (pull.forget.isNotEmpty()) { stillWriting(mirror); mirror = mirror.forgetting(pull.forget); store(mirror) }
        } finally {
            if (count > 0) { received = count; pulled() }
        }
        return mirror
    }

    private fun newId() = UUID.randomUUID().toString().uppercase()

    /** Stops a pass when the person disconnects or picks another repository or folder while it runs. */
    private fun stillWriting(mirror: DraftMirror) {
        val c = connection
        if (c == null || c.repository?.fullName != mirror.repository || DraftMirror.normalize(c.folder) != mirror.folder) throw CancellationException()
    }

    private fun store(mirror: DraftMirror) = storage.write(DraftMirror.serializer(), "githubMirror", mirror)
}
