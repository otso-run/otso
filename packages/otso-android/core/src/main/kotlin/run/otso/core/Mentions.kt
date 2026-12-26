package run.otso.core

import kotlinx.serialization.Serializable
import java.io.File
import java.net.URI
import java.net.URLEncoder

/** Someone the person follows, offered when they type @. */
@Serializable
data class FollowedAccount(
    val service: String,
    /** A Bluesky handle such as `alice.bsky.social`, or a Mastodon address such as `alice@example.social`. */
    val handle: String,
    val name: String,
)

/** The person's own account on a network, which their follows are read from. */
data class SocialAccount(
    val service: SocialService,
    /** A Bluesky handle or DID, or a Mastodon username. */
    val handle: String,
    /** The Mastodon instance, such as `https://social.example`. */
    val instance: String? = null,
) {
    companion object {
        /** Reads a profile or post link: `bsky.app/profile/<handle>/…` or `https://<instance>/@<user>/…`. */
        fun of(link: String): SocialAccount? {
            val uri = runCatching { URI(link.trim()) }.getOrNull() ?: return null
            val host = uri.host?.lowercase() ?: return null
            val parts = uri.path.orEmpty().split('/').filter { it.isNotEmpty() }
            val first = parts.firstOrNull() ?: return null
            return when {
                host == "bsky.app" -> if (first == "profile" && parts.size >= 2) SocialAccount(SocialService.BLUESKY, parts[1]) else null
                first.length > 1 && first.startsWith("@") && '@' !in first.drop(1) -> SocialAccount(SocialService.MASTODON, first.drop(1), "https://$host")
                first == "users" && parts.size >= 2 -> SocialAccount(SocialService.MASTODON, parts[1], "https://$host")
                else -> null
            }
        }

        /** The account the server names for a network, else the one most of the site's syndicated copies belong to. */
        fun find(service: SocialService, targets: List<SyndicationTarget>, posts: List<Post>): SocialAccount? =
            targets.filter { SocialService.of(it) == service }.firstNotNullOfOrNull { t -> t.user?.let(::of) }
                ?: posts.flatMap { it.syndication }.mapNotNull(::of).filter { it.service == service }
                    .groupingBy { it }.eachCount().maxWithOrNull(compareBy({ it.value }, { it.key.handle }))?.key
    }
}

/** Suggests followed accounts while an @mention is typed. Keep the rules the same as OtsoKit's SocialText. */
object Mentions {
    data class Query(val start: Int, val end: Int, val text: String)

    /** The handle being typed just before the caret, after an @ that stands on its own: an email address isn't a mention. */
    fun query(text: String, caret: Int): Query? {
        if (caret > text.length) return null
        var start = caret
        while (start > 0 && text[start - 1].let { it.isLetterOrDigit() || it in "_.-@" }) start--
        if (start >= caret || text[start] != '@') return null
        if (start > 0 && !text[start - 1].isWhitespace() && text[start - 1] !in "(—") return null
        return Query(start, caret, text.substring(start + 1, caret).lowercase())
    }

    /** Followed accounts that match what was typed, best first. */
    fun matching(query: String, follows: List<FollowedAccount>, services: List<SocialService> = SocialService.entries, limit: Int = 8): List<FollowedAccount> {
        val keys = services.map { it.key }
        fun rank(a: FollowedAccount) = when {
            a.handle.startsWith(query, ignoreCase = true) -> 0
            a.name.startsWith(query, ignoreCase = true) -> 1
            else -> 2
        }
        return follows.filter { it.service in keys && (query.isEmpty() || it.handle.contains(query, true) || it.name.contains(query, true)) }
            .sortedWith(compareBy({ rank(it) }, { it.handle.lowercase() })).take(limit)
    }

    fun suggestions(text: String, caret: Int, follows: List<FollowedAccount>, services: List<SocialService> = SocialService.entries, limit: Int = 8): List<Suggestion> {
        val query = query(text, caret) ?: return emptyList()
        return matching(query.text, follows, services, limit)
            // A handle typed in full needs no help.
            .filter { !it.handle.equals(query.text, ignoreCase = true) }
            .map { Suggestion(it.name, "@" + it.handle, insert(text, query, it)) }
    }

    /** Puts the handle in, with a space after it. */
    fun insert(text: String, query: Query, account: FollowedAccount): TextEdit {
        val spaced = text.getOrNull(query.end)?.isWhitespace() == true
        val handle = "@" + account.handle + if (spaced) "" else " "
        return TextEdit(query.start, query.end, handle, query.start + handle.length + if (spaced) 1 else 0)
    }
}

/** Reads who the person follows, from each network's public API. */
object SocialFollows {
    suspend fun fetch(account: SocialAccount, maxPages: Int = 50, transport: Transport = Network.transport): List<FollowedAccount> {
        suspend fun get(url: String): HttpResponse {
            val response = transport.send(HttpRequest(url, headers = mapOf("Accept" to "application/json"), timeoutMillis = 20_000))
            Network.check(response)
            return response
        }
        fun encode(value: String) = URLEncoder.encode(value, "UTF-8")
        val found = mutableListOf<FollowedAccount>()
        val seen = mutableSetOf<String>()
        when (account.service) {
            SocialService.BLUESKY -> {
                val base = "https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?limit=100&actor=${encode(account.handle)}"
                var cursor = ""
                for (i in 0 until maxPages) {
                    val page = parseJson(get(if (cursor.isEmpty()) base else "$base&cursor=${encode(cursor)}").text).obj ?: break
                    for (item in page["follows"].arr.orEmpty()) {
                        val handle = item.obj?.get("handle").str?.takeIf { it != "handle.invalid" } ?: continue
                        found += FollowedAccount(account.service.key, handle, item.obj?.get("displayName").str.orEmpty().trim().ifEmpty { handle })
                    }
                    cursor = page["cursor"].str.orEmpty()
                    if (cursor.isEmpty() || !seen.add(cursor)) break
                }
            }
            SocialService.MASTODON -> {
                val instance = account.instance?.takeIf { it.startsWith("https://") } ?: throw OtsoException("No Mastodon instance.")
                val host = WebUrl.host(instance)
                val id = parseJson(get("$instance/api/v1/accounts/lookup?acct=${encode(account.handle)}").text).obj?.get("id").str
                    ?: throw OtsoException("Mastodon didn’t find @${account.handle}.")
                var next: String? = "$instance/api/v1/accounts/${encode(id)}/following?limit=80"
                // Only the instance itself is followed to the next page.
                while (next != null && next.startsWith("https://") && WebUrl.host(next) == host && seen.add(next) && seen.size <= maxPages) {
                    val response = get(next)
                    for (item in parseJson(response.text).arr.orEmpty()) {
                        val acct = item.obj?.get("acct").str ?: continue
                        found += FollowedAccount(account.service.key, if ('@' in acct) acct else "$acct@$host", item.obj?.get("display_name").str.orEmpty().trim().ifEmpty { acct })
                    }
                    next = response.header("Link")?.let(::nextLink)
                }
            }
        }
        return found.distinctBy { it.handle.lowercase() }
    }

    internal fun nextLink(header: String): String? =
        Regex("<([^>]*)>[^<]*?rel=\"?next\"?").find(header)?.groupValues?.get(1)
}

/** Followed accounts kept in [file], so mentions work offline and the networks are asked at most daily. */
class FollowStore(private val file: File) {
    @Serializable
    private data class Saved(val site: String, val accounts: List<FollowedAccount> = emptyList(), /** When each network was read. */ val updated: Map<String, Long> = emptyMap())

    private fun read(site: String): Saved =
        runCatching { OtsoJson.decodeFromString(Saved.serializer(), file.readText()) }.getOrNull()?.takeIf { it.site == site } ?: Saved(site)

    fun load(site: String): List<FollowedAccount> = read(site).accounts

    private fun Saved.stale(now: Long) = SocialService.entries.filter { val age = now - (updated[it.key] ?: 0); age < 0 || age > SiteTags.DAY }

    fun due(site: String, now: Long = System.currentTimeMillis()): Boolean = read(site).stale(now).isNotEmpty()

    /**
     * Reads again the networks not read in the last day, and gives everyone kept. A network that can't be read keeps
     * who is already here. When neither the server nor [posts] say whose account it is, the site's latest posts might.
     */
    suspend fun refresh(site: String, client: MicropubClient, targets: List<SyndicationTarget>, posts: List<Post>,
                        now: Long = System.currentTimeMillis(), transport: Transport = Network.transport): List<FollowedAccount> {
        var saved = read(site)
        var latest: List<Post>? = null
        for (service in saved.stale(now)) {
            val account = SocialAccount.find(service, targets, posts) ?: run {
                val recent = latest ?: (attempt { client.posts(limit = 100)?.posts }.orEmpty()).also { latest = it }
                SocialAccount.find(service, targets, recent)
            }
            val found = account?.let { attempt { SocialFollows.fetch(it, transport = transport) } } ?: continue
            saved = saved.copy(accounts = saved.accounts.filter { it.service != service.key } + found, updated = saved.updated + (service.key to now))
            write(saved)
        }
        return saved.accounts
    }

    private suspend fun <T> attempt(work: suspend () -> T): T? =
        try { work() } catch (e: kotlin.coroutines.cancellation.CancellationException) { throw e } catch (_: Exception) { null }

    private fun write(saved: Saved) {
        file.parentFile?.mkdirs()
        val temp = File(file.parentFile, file.name + ".tmp")
        temp.writeText(OtsoJson.encodeToString(Saved.serializer(), saved))
        if (!temp.renameTo(file)) { file.delete(); temp.renameTo(file) }
    }

    fun clear() { file.delete() }
}

/** What to offer while a post is written: the site's posts after `[[`, and followed accounts after `@`. */
class WritingHelp(
    private val links: PostLinks, private val follows: List<FollowedAccount>, private val markdown: Boolean,
    private val services: List<SocialService> = SocialService.entries,
) {
    fun suggestions(text: String, caret: Int): List<Suggestion> =
        links.suggestions(text, caret, markdown).ifEmpty { Mentions.suggestions(text, caret, follows, services) }

    /** The link for brackets just typed shut around a post's exact name. Deleting never makes one. */
    fun typed(before: String, after: String, caret: Int): TextEdit? = if (after.length <= before.length) null else links.closed(after, caret, markdown)
}
