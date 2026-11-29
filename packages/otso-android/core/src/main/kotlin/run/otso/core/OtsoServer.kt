package run.otso.core

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URI
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.UUID

// The Otso API (/api/v1 on Otso Search), as the app uses it. The contract is
// specs/protocols/otso-api-v1.md in the repository; OtsoKit's OtsoServer.swift
// is the iOS twin. Keep the three in step.

/** A server address and token from `otso pair`, read from an otso://pair link. */
data class OtsoPairing(val server: String, val token: String, val name: String? = null) {
    val isInsecure: Boolean get() = server.startsWith("http://")

    companion object {
        fun parse(link: String): OtsoPairing {
            val uri = runCatching { URI(link.trim()) }.getOrNull()
            if (uri == null || uri.scheme?.lowercase() != "otso" || uri.host?.lowercase() != "pair") {
                throw OtsoException("This isn't an Otso pairing link. Run otso pair on your Mac and scan its code.")
            }
            val items = Form.decode(uri.rawQuery ?: "")
            fun value(name: String) = items.firstOrNull { it.first == name }?.second
            val server = value("server"); val token = value("token")
            if (server == null || token == null) throw OtsoException("The pairing link is missing the server or the token. Run otso pair again.")
            return OtsoPairing(origin(server), checkedToken(token), value("name")?.takeIf { it.isNotEmpty() }?.take(60))
        }

        /** An http(s) origin: no path, query, user or password. */
        fun origin(raw: String): String {
            val uri = URI(WebUrl.parse(raw))
            if (!(uri.rawPath.isNullOrEmpty() || uri.rawPath == "/") || uri.rawQuery != null || uri.rawFragment != null) {
                throw OtsoException("Enter only the server address, like https://my-mac.example.ts.net:5180")
            }
            return uri.scheme.lowercase() + "://" + uri.rawAuthority
        }

        fun checkedToken(raw: String): String {
            val token = raw.trim()
            if (!token.startsWith("otso_") || token.length > 200 || !token.all { it.isLetterOrDigit() || it == '_' || it == '-' }) {
                throw OtsoException("That doesn't look like an Otso token. Run otso pair again.")
            }
            return token
        }
    }
}

data class OtsoEntry(val id: Long, val source: String, val type: String, val title: String, val snippet: String, val date: Instant?, val url: String?) {
    companion object {
        fun from(e: JsonElement?): OtsoEntry? {
            val o = e.obj ?: return null
            val id = o["id"].num?.toLong() ?: return null
            return OtsoEntry(id, o["source"].str ?: return null, o["type"].str ?: "", o["title"].str ?: "", o["snippet"].str ?: "", instant(o["date"].str), WebUrl.parseOrNull(o["url"].str))
        }
    }
}

data class OtsoDocument(val id: Long, val source: String, val type: String, val title: String, val content: String, val date: Instant?, val url: String?, val details: Map<String, String>)

data class OtsoFacet(val source: String, val count: Int)

data class OtsoSearchPage(val query: String, val results: List<OtsoEntry>, val facets: List<OtsoFacet>, val total: Int, val nextOffset: Int?)

data class OtsoDayYear(val year: Int, val count: Int, val entries: List<OtsoEntry>)

data class OtsoOnThisDay(val date: String, val years: List<OtsoDayYear>)

data class OtsoLastSync(val at: Instant?, val ok: Boolean, val error: String?, val device: String?)

data class OtsoSource(
    val name: String,
    val total: Int,
    val undated: Int,
    val firstDate: String?,
    val lastDate: String?,
    val archived: Boolean,
    val lastSync: OtsoLastSync?,
) {
    /** Days since the newest entry, from `lastDate` (YYYY-MM-DD, UTC). */
    fun quietDays(now: Instant = Instant.now()): Long? {
        val day = lastDate?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: return null
        return maxOf(0, ChronoUnit.DAYS.between(day.atStartOfDay(ZoneOffset.UTC).toInstant(), now))
    }
}

data class OtsoServerInfo(val version: Int, val features: List<String>, val tokenName: String, val scopes: List<String>) {
    fun has(feature: String) = feature in features
    val canArchive: Boolean get() = "archive" in scopes && has("archive")
    val canCapture: Boolean get() = "capture" in scopes && has("capture")
}

/** A note or link saved into the archive's capture source, without publishing it. */
data class OtsoCapture(val id: String, val source: String, val type: String, val title: String?, val text: String?, val url: String?, val date: Instant?)

/** Turns an API snippet (escaped text with matches in <mark>) into text and highlighted parts. */
object OtsoSnippet {
    data class Part(val text: String, val highlighted: Boolean)

    fun parts(snippet: String): List<Part> {
        val out = mutableListOf<Part>()
        var rest = snippet
        var highlighted = false
        while (rest.isNotEmpty()) {
            val tag = if (highlighted) "</mark>" else "<mark>"
            val i = rest.indexOf(tag)
            if (i < 0) { out += Part(unescape(rest), highlighted); break }
            if (i > 0) out += Part(unescape(rest.substring(0, i)), highlighted)
            rest = rest.substring(i + tag.length)
            highlighted = !highlighted
        }
        return out
    }

    fun plain(snippet: String) = parts(snippet).joinToString("") { it.text }

    private fun unescape(s: String) = s.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

class OtsoServerClient(val api: String, private val token: String, private val transport: Transport = Network.transport) {
    companion object {
        /** Finds the API from a server address with /.well-known/otso. */
        suspend fun discover(server: String, transport: Transport = Network.transport): String {
            val response = transport.send(HttpRequest(server.trimEnd('/') + "/.well-known/otso", timeoutMillis = 15_000))
            if (response.status != 200) {
                throw OtsoException("No Otso server answered at ${runCatching { URI(server).host }.getOrNull() ?: server}. Is Otso Search running, and is the address right?", response.status)
            }
            val o = parseJson(response.text).obj?.get("otso").obj
            val api = o?.get("api").str?.let(WebUrl::parseOrNull)
            if (o == null || o["versions"].arr?.any { it.num == 1.0 } != true || api == null) {
                throw OtsoException("This server speaks a version of the Otso API this app doesn't. Update the app or Otso.")
            }
            // The API must live on the server that was paired, so the token never goes elsewhere.
            if (OtsoPairing.origin(server) != originOf(api)) throw OtsoException("The server pointed the app to a different address. Pair again with otso pair.")
            return api.trimEnd('/')
        }

        private fun originOf(url: String): String { val u = URI(url); return u.scheme.lowercase() + "://" + u.rawAuthority }

        /** The phone's day for `now` in `zone`, and that day's UTC offset in minutes. */
        fun dayQuery(now: Instant, zone: ZoneId): Pair<String, Int> =
            now.atZone(zone).toLocalDate().toString() to zone.rules.getOffset(now).totalSeconds / 60
    }

    suspend fun info(): OtsoServerInfo {
        val o = get("")
        val t = o["token"].obj
        return OtsoServerInfo(o["version"].num?.toInt() ?: 0, o["features"].arr?.mapNotNull { it.str } ?: emptyList(), t?.get("name").str ?: "", t?.get("scopes").arr?.mapNotNull { it.str } ?: emptyList())
    }

    suspend fun search(query: String, sources: List<String> = emptyList(), limit: Int = 50, offset: Int = 0): OtsoSearchPage {
        val params = mutableListOf("q" to query, "limit" to limit.toString(), "offset" to offset.toString())
        if (sources.isNotEmpty()) params += "sources" to sources.joinToString(",")
        val o = get("search", params)
        return OtsoSearchPage(
            o["query"].str ?: query,
            o["results"].arr?.mapNotNull(OtsoEntry::from) ?: emptyList(),
            o["facets"].arr?.mapNotNull { f -> f.obj?.let { OtsoFacet(it["source"].str ?: return@mapNotNull null, it["count"].num?.toInt() ?: 0) } } ?: emptyList(),
            o["total"].num?.toInt() ?: 0,
            o["nextOffset"].num?.toInt(),
        )
    }

    suspend fun document(id: Long): OtsoDocument {
        val o = get("documents/$id")
        val details = o["metadata"].obj?.mapNotNull { (k, v) -> text(v)?.let { k to it } }?.toMap() ?: emptyMap()
        return OtsoDocument(o["id"].num?.toLong() ?: id, o["source"].str ?: "", o["type"].str ?: "", o["title"].str ?: "", o["content"].str ?: "", instant(o["date"].str), WebUrl.parseOrNull(o["url"].str), details)
    }

    /** The same day as `now` in the phone's time zone, in earlier years. */
    suspend fun onThisDay(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), limit: Int = 20): OtsoOnThisDay {
        val (day, offset) = dayQuery(now, zone)
        val o = get("on-this-day", listOf("date" to day, "tzOffset" to offset.toString(), "limit" to limit.toString()))
        val years = o["years"].arr?.mapNotNull { y ->
            val yo = y.obj ?: return@mapNotNull null
            OtsoDayYear(yo["year"].num?.toInt() ?: return@mapNotNull null, yo["count"].num?.toInt() ?: 0, yo["entries"].arr?.mapNotNull(OtsoEntry::from) ?: emptyList())
        } ?: emptyList()
        return OtsoOnThisDay(o["date"].str ?: day, years)
    }

    suspend fun sources(): List<OtsoSource> = get("sources")["sources"].arr?.mapNotNull { s ->
        val o = s.obj ?: return@mapNotNull null
        val sync = o["lastSync"].obj?.let { OtsoLastSync(instant(it["at"].str), it["ok"].bool ?: true, it["error"].str, it["device"].str) }
        OtsoSource(o["name"].str ?: return@mapNotNull null, o["total"].num?.toInt() ?: 0, o["undated"].num?.toInt() ?: 0, o["firstDate"].str, o["lastDate"].str, o["archived"].bool ?: false, sync)
    } ?: emptyList()

    suspend fun setArchived(source: String, archived: Boolean): Boolean {
        val body = JsonObject(mapOf("archived" to JsonPrimitive(archived))).toString().toByteArray()
        val request = authed(HttpRequest("$api/sources/${Form.escape(source)}/archived", "PUT", mapOf("Content-Type" to "application/json"), body, 30_000))
        return send(request)["archived"].bool ?: archived
    }

    /** Saves a note or link into the archive. Reusing [id] for a retry never saves twice. */
    suspend fun capture(id: String = UUID.randomUUID().toString(), text: String? = null, url: String? = null, title: String? = null, date: Instant = Instant.now()): OtsoCapture {
        val fields = linkedMapOf<String, JsonElement>("id" to JsonPrimitive(id.lowercase()), "date" to JsonPrimitive(date.toString()))
        text?.trim()?.takeIf { it.isNotEmpty() }?.let { fields["text"] = JsonPrimitive(it) }
        title?.trim()?.takeIf { it.isNotEmpty() }?.let { fields["title"] = JsonPrimitive(it) }
        url?.let { fields["url"] = JsonPrimitive(WebUrl.parse(it)) }
        if ("text" !in fields && "url" !in fields) throw OtsoException("Write something or add a link to save.")
        val request = authed(HttpRequest("$api/capture", "POST", mapOf("Content-Type" to "application/json"), JsonObject(fields).toString().toByteArray(), 30_000))
        val c = send(request)["capture"].obj ?: throw OtsoException("Otso Search sent an answer this app couldn't read. Update the app or Otso.")
        return OtsoCapture(c["id"].str ?: id, c["source"].str ?: "capture", c["type"].str ?: "", c["title"].str, c["text"].str, WebUrl.parseOrNull(c["url"].str), instant(c["date"].str))
    }

    private fun authed(r: HttpRequest) = r.with("Authorization", "Bearer $token").with("Accept", "application/json")

    private suspend fun get(path: String, params: List<Pair<String, String>> = emptyList()): JsonObject {
        val base = if (path.isEmpty()) api else "$api/$path"
        val url = if (params.isEmpty()) base else base + "?" + Form.encode(params)
        return send(authed(HttpRequest(url, timeoutMillis = 30_000)))
    }

    private suspend fun send(request: HttpRequest): JsonObject {
        val response = transport.send(request)
        if (response.status !in 200..299) {
            val error = parseJson(response.text).obj?.get("error").obj
            val message = when (response.status) {
                401 -> "Your Mac no longer accepts this phone. Pair again with otso pair."
                403 -> "This phone isn't allowed to do that. Pair again with more scopes."
                503 -> "Otso Search couldn't read its index. Check the Mac that runs it."
                else -> error?.get("message").str?.take(300) ?: "Otso Search returned HTTP ${response.status}."
            }
            throw OtsoException(message, response.status)
        }
        return parseJson(response.text).obj ?: throw OtsoException("Otso Search sent an answer this app couldn't read. Update the app or Otso.")
    }
}

private fun instant(s: String?): Instant? = s?.let { runCatching { Instant.parse(it) }.getOrNull() }

private fun text(v: JsonElement): String? {
    v.str?.let { return it.ifEmpty { null } }
    v.arr?.let { a -> return a.mapNotNull(::text).takeIf { it.isNotEmpty() }?.joinToString(", ") }
    v.bool?.let { return if (it) "Yes" else "No" }
    v.num?.let { return numberText(it) }
    return null
}
