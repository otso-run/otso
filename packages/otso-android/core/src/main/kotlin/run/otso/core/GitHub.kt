package run.otso.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URLEncoder
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Base64

/** A repository the signed-in person can write to. */
@Serializable
data class GitHubRepository(val fullName: String, val isPrivate: Boolean) {
    companion object {
        fun fromApi(value: JsonElement?): GitHubRepository? {
            val o = value.obj ?: return null
            val name = o["full_name"].str ?: return null
            // Only repositories the token can write to.
            val push = o["permissions"].obj?.get("push")
            if (push != null && push.bool != true) return null
            return GitHubRepository(name, o["private"].bool != false)
        }
    }
}

/** The code a person enters on github.com to let the app write for them. */
data class GitHubDeviceCode(val deviceCode: String, val userCode: String, val verificationURL: String, val interval: Int, val expires: Long)

/** The person declined on GitHub. */
class GitHubDeclined : Exception("Declined on GitHub.")

/**
 * Sign-in with GitHub's device flow, which needs only the app's public client ID and no secret.
 * https://docs.github.com/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow
 */
class GitHubDeviceFlow(private val transport: Transport = Network.transport, private val now: () -> Long = System::currentTimeMillis) {
    suspend fun start(clientId: String, scope: String = "repo"): GitHubDeviceCode {
        val value = post("https://github.com/login/device/code", mapOf("client_id" to clientId, "scope" to scope))
        val deviceCode = value["device_code"].str
        val userCode = value["user_code"].str
        val verification = value["verification_uri"].str
        if (deviceCode == null || userCode == null || verification == null || !verification.startsWith("https://")) {
            throw OtsoException(value["error_description"].str ?: "GitHub didn’t start sign-in.")
        }
        return GitHubDeviceCode(deviceCode, userCode, verification, maxOf(5, number(value["interval"]) ?: 5),
            now() + 1000L * (number(value["expires_in"]) ?: 900))
    }

    /** Waits until the person approves the code on GitHub, then returns the token. */
    suspend fun token(clientId: String, code: GitHubDeviceCode): String {
        var interval = code.interval
        while (now() < code.expires) {
            delay(interval * 1000L)
            val value = try {
                post("https://github.com/login/oauth/access_token", mapOf(
                    "client_id" to clientId, "device_code" to code.deviceCode, "grant_type" to "urn:ietf:params:oauth:grant-type:device_code"))
            } catch (e: CancellationException) {
                throw e
            } catch (e: OtsoException) {
                // The connection dropped, often while the app was in the background. Ask again.
                if (e.status == null) continue else throw e
            }
            value["access_token"].str?.takeIf { it.isNotEmpty() }?.let { return it }
            when (value["error"].str) {
                "authorization_pending" -> continue
                "slow_down" -> interval = maxOf(interval + 5, number(value["interval"]) ?: 0)
                "access_denied" -> throw GitHubDeclined()
                "expired_token" -> throw OtsoException("The code expired. Try again.")
                else -> throw OtsoException(value["error_description"].str ?: "GitHub didn’t finish sign-in.")
            }
        }
        throw OtsoException("The code expired. Try again.")
    }

    private fun number(value: JsonElement?): Int? = value.num?.toInt() ?: value.str?.toIntOrNull()

    private suspend fun post(url: String, form: Map<String, String>): JsonObject {
        val response = transport.send(HttpRequest(url, "POST",
            mapOf("Accept" to "application/json", "Content-Type" to "application/x-www-form-urlencoded"), Form.encode(form).toByteArray()))
        val value = parseJson(response.text).obj ?: JsonObject(emptyMap())
        // Errors such as a disabled device flow come back as 4xx with a JSON body.
        if (response.status !in 200..299 && value["error"] == null) throw OtsoException("GitHub returned HTTP ${response.status}.", response.status)
        return value
    }
}

/** The few REST calls that keep drafts in a repository. */
class GitHubClient(val token: String, private val transport: Transport = Network.transport) {
    suspend fun login(): String = call("GET", "/user").obj?.get("login").str ?: throw OtsoException("GitHub didn’t say who you are.")

    /** Repositories the person can push to, most recently pushed first. */
    suspend fun repositories(): List<GitHubRepository> {
        val all = mutableListOf<GitHubRepository>()
        for (page in 1..5) {
            val items = call("GET", "/user/repos?per_page=100&sort=pushed&page=$page").arr.orEmpty()
            all += items.mapNotNull { GitHubRepository.fromApi(it) }
            if (items.size < 100) break
        }
        return all
    }

    suspend fun repository(fullName: String): GitHubRepository =
        GitHubRepository.fromApi(call("GET", "/repos/$fullName")) ?: throw OtsoException("GitHub can’t find $fullName.")

    suspend fun createPrivateRepository(name: String): GitHubRepository {
        val body = JsonObject(mapOf("name" to JsonPrimitive(name), "private" to JsonPrimitive(true), "auto_init" to JsonPrimitive(true),
            "description" to JsonPrimitive("Drafts from Otso")))
        return GitHubRepository.fromApi(call("POST", "/user/repos", body)) ?: throw OtsoException("GitHub didn’t create the repository.")
    }

    /** The blob SHA of a file, or null when there is none. */
    suspend fun sha(path: String, repository: String): String? = try {
        call("GET", contents(path, repository)).obj?.get("sha").str
    } catch (e: OtsoException) {
        if (e.status == 404) null else throw e
    }

    /** Creates or replaces a file and returns its new SHA. An out-of-date SHA is looked up and the write tried once more, since the app's copy wins. */
    suspend fun put(path: String, data: ByteArray, message: String, sha: String?, repository: String): String {
        suspend fun write(sha: String?): String {
            val body = mutableMapOf<String, JsonElement>("message" to JsonPrimitive(message), "content" to JsonPrimitive(Base64.getEncoder().encodeToString(data)))
            if (sha != null) body["sha"] = JsonPrimitive(sha)
            return call("PUT", contents(path, repository), JsonObject(body)).obj?.get("content").obj?.get("sha").str ?: throw OtsoException("GitHub didn’t save $path.")
        }
        return try { write(sha) } catch (e: OtsoException) {
            if (e.status == 409 || e.status == 422) write(sha(path, repository)) else throw e
        }
    }

    suspend fun delete(path: String, message: String, sha: String?, repository: String) {
        suspend fun remove(sha: String) { call("DELETE", contents(path, repository), JsonObject(mapOf("message" to JsonPrimitive(message), "sha" to JsonPrimitive(sha)))) }
        try {
            val current = sha ?: sha(path, repository) ?: return
            remove(current)
        } catch (e: OtsoException) {
            when (e.status) {
                404 -> return
                409, 422 -> sha(path, repository)?.let { remove(it) }
                else -> throw e
            }
        }
    }

    /** One item of a folder listing. */
    data class Item(val path: String, val sha: String, val isFile: Boolean)

    companion object {
        /** The most items GitHub returns for one folder; a listing this long may be missing some. */
        const val LIST_LIMIT = 1000
    }

    /** A folder's files and folders, or null when there is no such folder (or no such repository). */
    suspend fun list(path: String, repository: String): List<Item>? = try {
        call("GET", contents(path, repository)).arr.orEmpty().mapNotNull { value ->
            val o = value.obj ?: return@mapNotNull null
            val itemPath = o["path"].str ?: return@mapNotNull null
            Item(itemPath, o["sha"].str.orEmpty(), o["type"].str == "file")
        }
    } catch (e: OtsoException) {
        if (e.status == 404) null else throw e
    }

    /** A file's bytes, or null when there is none. */
    suspend fun read(path: String, repository: String): ByteArray? = try {
        send("GET", contents(path, repository), null, "application/vnd.github.raw").body
    } catch (e: OtsoException) {
        if (e.status == 404) null else throw e
    }

    /** When a file last changed in the repository, in milliseconds since 1970, or null when GitHub doesn't say. */
    suspend fun changed(path: String, repository: String): Long? = try {
        val commit = call("GET", "/repos/$repository/commits?per_page=1&path=" + URLEncoder.encode(path, "UTF-8")).arr?.firstOrNull().obj?.get("commit").obj
        Iso8601.parse(commit?.get("committer").obj?.get("date").str)?.toEpochMilli()
    } catch (e: OtsoException) {
        // The draft itself matters more than its date. A sign-in that ended still has to be heard of.
        if (e.status == 401) throw e else null
    }

    private fun contents(path: String, repository: String) =
        "/repos/$repository/contents/" + path.split('/').joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }

    private suspend fun call(method: String, path: String, body: JsonElement? = null): JsonElement {
        val response = send(method, path, body)
        return if (response.body.isEmpty()) JsonNull else parseJson(response.text) ?: JsonNull
    }

    private suspend fun send(method: String, path: String, body: JsonElement?, accept: String = "application/vnd.github+json"): HttpResponse {
        val headers = mutableMapOf("Authorization" to "Bearer $token", "Accept" to accept, "X-GitHub-Api-Version" to "2022-11-28")
        if (body != null) headers["Content-Type"] = "application/json"
        val response = transport.send(HttpRequest("https://api.github.com$path", method, headers, body?.toString()?.toByteArray()))
        if (response.status !in 200..299) {
            val message = parseJson(response.text).obj?.get("message").str
            throw when {
                response.status == 401 -> OtsoException("Your GitHub sign-in has expired. Sign in again.", 401)
                response.status == 403 && response.header("x-ratelimit-remaining") == "0" -> OtsoException("GitHub’s rate limit was reached. Drafts will sync later.", 403)
                else -> OtsoException("GitHub returned HTTP ${response.status}" + (message?.let { ": $it" } ?: "."), response.status)
            }
        }
        return response
    }
}

/**
 * What has been written to (or read from) a repository for each draft, so that saving a draft sends only what changed,
 * and so that drafts changed there by other devices can be told apart from drafts changed here.
 */
@Serializable
data class DraftMirror(
    val repository: String,
    val folder: String,
    /** Keyed by draft ID. */
    val drafts: Map<String, Entry> = emptyMap(),
) {
    @Serializable
    data class Entry(
        /** The SHA-256 of the Markdown last written or read. */
        val digest: String = "",
        /** Path to blob SHA for each file written or read for the draft. */
        val files: Map<String, String> = emptyMap(),
        /** For a draft read from the repository: its file, which keeps its name. */
        val markdown: String? = null,
        /** For a draft read from the repository: attachment ID to the attachment's file. */
        val attachments: Map<String, String> = emptyMap(),
        /** When the draft was last written or read, in milliseconds since 1970. */
        val synced: Long? = null,
    )

    /** One draft's changes: files to write, files to remove, and the digest to record once they are done. */
    data class Step(
        val id: String,
        val title: String,
        /** Attachments first, so the Markdown file never points at a file that isn't there yet. */
        val writes: List<Pair<String, ByteArray>>,
        val removals: List<Pair<String, String>>,
        /** Null when the draft is gone and its files are removed. */
        val digest: String?,
    ) {
        val removesDraft: Boolean get() = digest == null
    }

    /** What reading the folder found, compared with the drafts on this device. */
    data class Pull(
        /** Files no draft here has: drafts started on other devices. */
        val imports: List<String> = emptyList(),
        /** Draft ID to file, for files changed elsewhere while the draft is unchanged here. */
        val updates: Map<String, String> = emptyMap(),
        /** Files changed both here and elsewhere. The other version comes in as a draft of its own. */
        val conflicts: List<String> = emptyList(),
        /** Drafts whose file was removed elsewhere while unchanged here. */
        val deletions: List<String> = emptyList(),
        /** Drafts whose file was removed elsewhere but which changed here, so they are written again. */
        val forget: List<String> = emptyList(),
        /**
         * Draft ID to file, for drafts here with no record that already have a file where they would be written,
         * as after signing out and in again. The draft takes the file over instead of arriving twice.
         */
        val matches: Map<String, String> = emptyMap(),
    )

    private val prefix: String get() = if (folder.isEmpty()) "" else "$folder/"

    /** A draft's files, keeping the names of drafts that came from the repository. */
    fun pathsFor(draft: Draft): DraftExport.Paths {
        val paths = DraftExport.paths(draft, folder)
        val entry = drafts[draft.id] ?: return paths
        return DraftExport.Paths(
            entry.markdown ?: paths.markdown,
            draft.attachments.zip(paths.attachments).map { (attachment, path) -> entry.attachments[attachment.id] ?: path },
        )
    }

    fun markdownFor(draft: Draft): String =
        DraftExport.markdown(draft, pathsFor(draft).attachments.map { it.removePrefix(prefix) })

    /**
     * What a draft was when last written or read. Its social text stays on this device, so it counts too: a draft
     * whose only change is its social text is still changed here, and isn't replaced or removed.
     */
    fun digest(draft: Draft): String = digest(markdownFor(draft), draft)

    private fun digest(markdown: String, draft: Draft): String =
        draft.socialCopy?.let { DraftExport.digest(markdown + "\n" + it.toJson()) } ?: DraftExport.digest(markdown)

    /** The writes and removals that make the repository match these drafts. */
    fun plan(drafts: List<Draft>): List<Step> {
        val steps = mutableListOf<Step>()
        for (draft in drafts) {
            val entry = this.drafts[draft.id] ?: Entry()
            val markdown = markdownFor(draft)
            val digest = digest(markdown, draft)
            val paths = pathsFor(draft)
            // Attachments never change once added, so only new ones are sent.
            val writes = paths.attachments.zip(draft.attachments).filter { entry.files[it.first] == null }.map { it.first to it.second.data }.toMutableList()
            if (digest != entry.digest || entry.files[paths.markdown] == null) writes += paths.markdown to markdown.toByteArray()
            val current = (listOf(paths.markdown) + paths.attachments).toSet()
            val removals = entry.files.filterKeys { it !in current }.toSortedMap().map { it.key to it.value }
            if (writes.isNotEmpty() || removals.isNotEmpty()) steps += Step(draft.id, draft.displayTitle, writes, removals, digest)
        }
        val kept = drafts.map { it.id }.toSet()
        for ((key, entry) in this.drafts.toSortedMap()) {
            if (key in kept || entry.files.isEmpty()) continue
            val title = entry.files.keys.firstOrNull { it.endsWith(".md") }?.substringAfterLast('/') ?: key
            steps += Step(key, title, emptyList(), entry.files.toSortedMap().map { it.key to it.value }, null)
        }
        return steps
    }

    fun wrote(path: String, sha: String, id: String): DraftMirror {
        val entry = drafts[id] ?: Entry()
        return copy(drafts = drafts + (id to entry.copy(files = entry.files + (path to sha))))
    }

    fun removed(path: String, id: String): DraftMirror {
        val entry = drafts[id] ?: return this
        return copy(drafts = drafts + (id to entry.copy(files = entry.files - path)))
    }

    /** Records that every file of a step is done. */
    fun finished(step: Step, now: Long = System.currentTimeMillis()): DraftMirror =
        if (step.digest != null) copy(drafts = drafts + (step.id to (drafts[step.id] ?: Entry()).copy(digest = step.digest, synced = now)))
        else copy(drafts = drafts - step.id)

    /**
     * Compares the folder's Markdown files ([remote], path to blob SHA) with the drafts here.
     * A draft counts as changed here when its Markdown differs from what was last written or read.
     * When [complete] is false (GitHub lists at most 1,000 files in a folder), nothing missing from [remote] counts as removed.
     */
    fun reconcile(remote: Map<String, String>, drafts: List<Draft>, complete: Boolean = true, now: Long = System.currentTimeMillis()): Pull {
        val owner = mutableMapOf<String, String>()
        for ((id, entry) in this.drafts) for (path in entry.files.keys) if (path.endsWith(".md")) owner[path] = id
        val byId = drafts.associateBy { it.id }
        fun changedHere(id: String): Boolean = byId[id]?.let { digest(it) != this.drafts[id]?.digest } ?: false
        val imports = mutableListOf<String>(); val updates = mutableMapOf<String, String>(); val conflicts = mutableListOf<String>()
        val matches = mutableMapOf<String, String>()
        val unrecorded = drafts.filter { this.drafts[it.id]?.files.isNullOrEmpty() }.associateBy { pathsFor(it).markdown }
        for ((path, sha) in remote.toSortedMap()) {
            val id = owner[path]
            if (id == null) {
                val match = unrecorded[path]
                if (match != null) matches[match.id] = path else imports += path
                continue
            }
            if (this.drafts[id]?.files?.get(path) == sha) continue
            if (id !in byId) continue // Deleted here: the push removes the file.
            if (changedHere(id)) conflicts += path else updates[id] = path
        }
        val deletions = mutableListOf<String>(); val forget = mutableListOf<String>()
        for ((path, id) in owner.toSortedMap()) {
            if (!complete || path in remote || id !in byId) continue
            // A file just written may not be listed yet, so recent ones are left alone.
            val synced = this.drafts[id]?.synced
            if (synced != null && now - synced < 180_000) continue
            if (changedHere(id)) forget += id else deletions += id
        }
        return Pull(imports, updates, conflicts, deletions, forget, matches)
    }

    /**
     * Records a draft read from [path] (blob [sha]), with its attachments' files relative to the folder
     * and the blob SHAs of the media folder, so the draft keeps its files and isn't sent back unchanged.
     */
    fun read(draft: Draft, path: String, sha: String, files: List<String>, media: Map<String, String>, now: Long = System.currentTimeMillis()): DraftMirror {
        val attachments = draft.attachments.zip(files).associate { (attachment, file) -> attachment.id to prefix + file }
        val known = attachments.values.mapNotNull { file -> media[file]?.let { file to it } }.toMap()
        val entry = Entry(files = known + (path to sha), markdown = path, attachments = attachments, synced = now)
        val next = copy(drafts = drafts + (draft.id to entry))
        return next.copy(drafts = next.drafts + (draft.id to entry.copy(digest = next.digest(draft))))
    }

    /** True when the draft's Markdown is what was last written or read, so a newer copy from elsewhere can replace it. */
    fun unchanged(draft: Draft): Boolean = digest(draft) == drafts[draft.id]?.digest

    /** Forgets what was written for these drafts, so they are written again. */
    fun forgetting(ids: Collection<String>): DraftMirror =
        copy(drafts = drafts + ids.map { it to (drafts[it] ?: Entry()).copy(digest = "", files = emptyMap()) })

    companion object {
        fun create(repository: String, folder: String) = DraftMirror(repository, normalize(folder))

        fun normalize(folder: String): String =
            folder.split('/').map { it.trim() }.filter { it.isNotEmpty() && it != "." && it != ".." }.joinToString("/")
    }
}

/** How a draft looks in a repository: a Markdown file with YAML front matter, plus its photos and recordings beside it. */
object DraftExport {
    data class Paths(val markdown: String, val attachments: List<String>)

    /** An id for a draft read from [path]. When the name ends in the 8-character id the apps write, the id starts
     *  with it, so the draft's own file name is [path] again and it is matched to that file after signing in anew. */
    fun idImporting(path: String): String {
        val random = java.util.UUID.randomUUID().toString().uppercase()
        val name = path.substringAfterLast('/')
        if (!name.endsWith(".md")) return random
        val short = name.removeSuffix(".md").substringAfterLast('-')
        if (short.length != 8 || !short.all { it in '0'..'9' || it.lowercaseChar() in 'a'..'f' }) return random
        return short.uppercase() + random.drop(8)
    }

    fun paths(draft: Draft, folder: String): Paths {
        val prefix = if (folder.isEmpty()) "" else "$folder/"
        val short = draft.id.take(8).lowercase()
        // Named by title only, since a name taken from the body would change, and move the file, with each edit.
        val name = slug(draft.title).ifEmpty { draft.kind.raw }
        val attachments = draft.attachments.map { prefix + "media/$short-${it.id.take(8).lowercase()}.${fileExtension(it)}" }
        return Paths("$prefix$name-$short.md", attachments)
    }

    /** [attachmentFiles] are the attachments' files relative to the folder, when they differ from [paths]. */
    fun markdown(draft: Draft, attachmentFiles: List<String>? = null): String {
        val lines = mutableListOf("---", "type: ${draft.kind.raw}")
        fun add(key: String, value: String) { if (value.isNotBlank()) lines += "$key: ${quote(value)}" }
        add("title", draft.title)
        add("target", draft.target)
        if (draft.tagList.isNotEmpty()) lines += "tags: [" + draft.tagList.joinToString(", ") { quote(it) } + "]"
        add("slug", draft.slug)
        add("published", draft.published)
        add("visibility", draft.visibility)
        add("channel", draft.channel)
        add("location", draft.location)
        if (draft.syndication.isNotEmpty()) lines += "syndicate-to: [" + draft.syndication.joinToString(", ") { quote(it) } + "]"
        if (draft.remoteDraft) lines += "post-status: draft"
        if (draft.isHTML) lines += "html: true"
        val fields = draft.fields.filter { it.value.isNotEmpty() }.toSortedMap()
        if (fields.isNotEmpty()) {
            lines += "fields:"
            lines += fields.map { "  ${quote(it.key)}: ${quote(it.value)}" }
        }
        if (draft.legs.isNotEmpty()) {
            lines += "legs:"
            for (leg in draft.legs) {
                val values = listOf("transit-type" to leg.transitType, "operator" to leg.operatorName, "number" to leg.number, "origin" to leg.origin,
                    "destination" to leg.destination, "departure" to leg.departure, "arrival" to leg.arrival).filter { it.second.isNotEmpty() }
                lines += "  - {" + values.joinToString(", ") { "${quote(it.first)}: ${quote(it.second)}" } + "}"
            }
        }
        if (draft.attachments.isNotEmpty()) {
            lines += "attachments:"
            val files = attachmentFiles?.takeIf { it.size == draft.attachments.size } ?: paths(draft, "").attachments
            for ((attachment, path) in draft.attachments.zip(files)) {
                lines += "  - file: ${quote(path)}"
                lines += "    type: ${quote(attachment.mimeType)}"
                if (attachment.alt.isNotEmpty()) lines += "    alt: ${quote(attachment.alt)}"
                attachment.remoteURL?.let { lines += "    url: ${quote(it)}" }
            }
        }
        draft.editURL?.let { add("edits", it) }
        draft.accountURL?.let { add("site", it) }
        lines += "---"
        val body = draft.content.trim('\n', '\r')
        return lines.joinToString("\n") + "\n" + (if (body.isEmpty()) "" else "\n$body\n")
    }

    /** A draft read from a file written by [markdown], with its attachments' files relative to the folder. */
    data class Parsed(val draft: Draft, val files: List<String>)

    /**
     * Reads a file written by [markdown] on any device. Attachments come back without their data, which the caller
     * reads from [Parsed.files]. Returns null when the file has no front matter.
     */
    fun parse(source: String, id: String = java.util.UUID.randomUUID().toString().uppercase()): Parsed? {
        val text = source.replace("\r\n", "\n")
        if (!text.startsWith("---\n")) return null
        val end = text.indexOf("\n---", 3)
        if (end < 0) return null
        // Empty front matter ("---\n---") ends before the header would start.
        val lines = if (end <= 4) emptyList() else text.substring(4, end).split('\n')
        val body = text.substring(end + 4).substringAfter('\n', "").trim('\n')

        val values = mutableMapOf<String, JsonElement>()
        val fields = sortedMapOf<String, String>()
        val legs = mutableListOf<Leg>()
        val attachments = mutableListOf<MutableMap<String, String>>()
        var section = ""
        val keyValue = Regex("^([A-Za-z0-9_-]+):\\s*(.*)$")
        for (line in lines) {
            if (line.isBlank()) continue
            if (!line.startsWith(" ")) {
                section = ""
                val m = keyValue.find(line) ?: continue
                val (key, raw) = m.destructured
                if (raw.isEmpty()) { section = key; continue }
                values[key] = scalar(raw)
                continue
            }
            val item = line.trim()
            when (section) {
                "fields" -> parseJson("{$item}").obj?.forEach { (k, v) -> text(v)?.let { fields[k] = it } }
                "legs" -> if (item.startsWith("- ")) scalar(item.substring(2)).obj?.let { o ->
                    fun v(key: String) = text(o[key]).orEmpty()
                    legs += Leg(transitType = v("transit-type").ifEmpty { "air" }, operatorName = v("operator"), number = v("number"),
                        origin = v("origin"), destination = v("destination"), departure = v("departure"), arrival = v("arrival"))
                }
                "attachments" -> {
                    var rest = item
                    if (rest.startsWith("- ")) { attachments += mutableMapOf(); rest = rest.substring(2) }
                    val m = keyValue.find(rest) ?: continue
                    attachments.lastOrNull()?.put(m.groupValues[1], text(scalar(m.groupValues[2])).orEmpty())
                }
            }
        }
        fun value(key: String) = text(values[key]).orEmpty()
        val withFiles = attachments.filter { !it["file"].isNullOrEmpty() }
        val draft = Draft(
            id = id,
            kind = PostKind.fromRaw(value("type")) ?: PostKind.NOTE,
            title = value("title"),
            content = body,
            isHTML = value("html") == "true",
            target = value("target"),
            tags = list(values["tags"]).joinToString(", "),
            slug = value("slug"),
            visibility = value("visibility"),
            channel = value("channel"),
            syndication = list(values["syndicate-to"]),
            location = value("location"),
            published = value("published"),
            remoteDraft = value("post-status") == "draft",
            fields = fields,
            legs = legs,
            attachments = withFiles.map { a ->
                val file = a.getValue("file")
                Attachment(data = ByteArray(0), filename = file.substringAfterLast('/'), mimeType = a["type"].orEmpty().ifEmpty { mimeType(file) },
                    alt = a["alt"].orEmpty(), remoteURL = a["url"]?.ifEmpty { null })
            },
            editURL = value("edits").ifEmpty { null },
            accountURL = value("site").ifEmpty { null },
        )
        return Parsed(draft, withFiles.map { it.getValue("file") })
    }

    /** A YAML scalar as [markdown] writes it: a JSON string, array or object, or a bare word. */
    private fun scalar(raw: String): JsonElement {
        val v = raw.trim()
        if (v.startsWith("\"") || v.startsWith("[") || v.startsWith("{")) parseJson(v)?.let { return it }
        if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return JsonPrimitive(v.substring(1, v.length - 1).replace("''", "'"))
        return JsonPrimitive(v)
    }

    private fun text(value: JsonElement?): String? = (value as? JsonPrimitive)?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.content

    private fun list(value: JsonElement?): List<String> = when (value) {
        is kotlinx.serialization.json.JsonArray -> value.mapNotNull { text(it) }
        null -> emptyList()
        else -> text(value).orEmpty().split(',')
    }.map { it.trim() }.filter { it.isNotEmpty() }

    private fun mimeType(file: String): String = when (file.substringAfterLast('.', "").lowercase()) {
        "jpg", "jpeg" -> "image/jpeg"
        "png" -> "image/png"
        "heic" -> "image/heic"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "m4a" -> "audio/mp4"
        else -> "application/octet-stream"
    }

    fun digest(markdown: String): String =
        MessageDigest.getInstance("SHA-256").digest(markdown.toByteArray()).joinToString("") { "%02x".format(it) }

    /** A double-quoted YAML string. JSON's string escapes are valid YAML. */
    fun quote(value: String): String = JsonPrimitive(value).toString()

    fun slug(value: String): String {
        val folded = Normalizer.normalize(value, Normalizer.Form.NFKD).replace(Regex("\\p{M}+"), "").lowercase()
        val result = StringBuilder()
        for (c in folded) {
            if (c in 'a'..'z' || c in '0'..'9') result.append(c)
            else if (result.isNotEmpty() && !result.endsWith("-")) result.append('-')
            if (result.length >= 50) break
        }
        return result.toString().trim('-')
    }

    fun fileExtension(attachment: Attachment): String {
        val named = attachment.filename.substringAfterLast('.', "").lowercase()
        if (named.isNotEmpty() && named.all { it in 'a'..'z' || it in '0'..'9' }) return named
        return when (attachment.mimeType.lowercase()) {
            "image/jpeg" -> "jpg"
            "image/png" -> "png"
            "image/heic" -> "heic"
            "image/gif" -> "gif"
            "audio/mp4", "audio/m4a", "audio/x-m4a" -> "m4a"
            else -> "bin"
        }
    }
}
