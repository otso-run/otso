package run.otso.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.File
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneId

/**
 * What the app saw from the Otso server, kept on the phone so the archive and
 * the On This Day widget still have something to show when the Mac is out of
 * reach. Answers are kept as the server sent them and read back with the same
 * parsers, so a saved copy reads like a fresh one. It never holds the token.
 * OtsoKit's OtsoArchiveCache.swift is the iOS twin.
 */
class OtsoArchiveCache(val dir: File, private val maxSearches: Int = 30, private val maxDocuments: Int = 300) {
    data class Saved<T>(val savedAt: Instant, val value: T)

    // On this day

    internal fun saveOnThisDay(day: String, answer: JsonObject, now: Instant = Instant.now()) = write(File(dir, "on-this-day.json"), day, answer, now)

    /** The saved answer for [now]'s day in [zone], or null when the saved one is for another day. */
    fun onThisDay(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): Saved<OtsoOnThisDay>? {
        val day = OtsoServerClient.dayQuery(now, zone).first
        val (savedAt, key, value) = read(File(dir, "on-this-day.json")) ?: return null
        if (key != day) return null
        return Saved(savedAt, OtsoServerClient.parseOnThisDay(value, day))
    }

    // Searches

    private fun searchKey(query: String) = query.trim().lowercase()
    private fun searchFile(query: String) = File(dir, "searches/${hash(searchKey(query))}.json")

    internal fun saveSearch(query: String, answer: JsonObject, now: Instant = Instant.now()) {
        write(searchFile(query), searchKey(query), answer, now)
        trim(File(dir, "searches"), maxSearches)
    }

    fun search(query: String): Saved<OtsoSearchPage>? {
        val (savedAt, key, value) = read(searchFile(query)) ?: return null
        if (key != searchKey(query)) return null
        return Saved(savedAt, OtsoServerClient.parseSearch(value, query))
    }

    /** Searches saved earlier, newest first, for offering when offline. */
    fun savedSearches(): List<String> = files(File(dir, "searches"))
        .mapNotNull { f -> read(f)?.let { it.first to (it.third["query"].str ?: it.second) } }
        .sortedByDescending { it.first }.map { it.second }

    // Entries

    private fun documentFile(id: Long) = File(dir, "documents/$id.json")

    internal fun saveDocument(id: Long, answer: JsonObject, now: Instant = Instant.now()) {
        write(documentFile(id), id.toString(), answer, now)
        trim(File(dir, "documents"), maxDocuments)
    }

    fun document(id: Long): Saved<OtsoDocument>? {
        val (savedAt, _, value) = read(documentFile(id)) ?: return null
        return Saved(savedAt, OtsoServerClient.parseDocument(value, id))
    }

    /** Forgets everything, as when the phone is unpaired. */
    fun clear() { dir.deleteRecursively() }

    // Files: {"savedAt": ISO 8601, "key": what it answers, "value": the server's answer}

    private fun write(file: File, key: String, answer: JsonObject, now: Instant) {
        runCatching {
            file.parentFile?.mkdirs()
            val text = JsonObject(mapOf("savedAt" to JsonPrimitive(now.toString()), "key" to JsonPrimitive(key), "value" to answer)).toString()
            val tmp = File(file.parentFile, file.name + ".tmp")
            tmp.writeText(text)
            if (!tmp.renameTo(file)) { file.delete(); tmp.renameTo(file) }
        }
    }

    private fun read(file: File): Triple<Instant, String, JsonObject>? {
        val o = runCatching { parseJson(file.readText()) }.getOrNull().obj ?: return null
        val savedAt = instant(o["savedAt"].str) ?: return null
        val value = o["value"].obj ?: return null
        return Triple(savedAt, o["key"].str ?: "", value)
    }

    private fun files(folder: File): List<File> = folder.listFiles { f -> f.name.endsWith(".json") }?.toList() ?: emptyList()

    /** Keeps the newest [max] files in [folder], by when they were saved. */
    private fun trim(folder: File, max: Int) {
        val all = files(folder)
        if (all.size <= max) return
        all.map { it to (read(it)?.first ?: Instant.EPOCH) }.sortedBy { it.second }.take(all.size - max).forEach { it.first.delete() }
    }

    private fun hash(s: String): String = MessageDigest.getInstance("SHA-1").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }.take(20)
}

/** One entry to show, from the earliest year that has one with a title. */
val OtsoOnThisDay.highlight: Pair<Int, OtsoEntry>?
    get() {
        for (year in years.sortedBy { it.year }) {
            val entry = year.entries.firstOrNull { it.title.isNotEmpty() } ?: year.entries.firstOrNull()
            if (entry != null) return year.year to entry
        }
        return null
    }
