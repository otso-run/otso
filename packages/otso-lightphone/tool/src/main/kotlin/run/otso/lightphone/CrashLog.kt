package run.otso.lightphone

import java.io.File
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import kotlinx.coroutines.flow.MutableStateFlow
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * What the tool was doing when it last crashed, kept in its files and shown on the drafts list, since a sideloaded
 * tool on the Light Phone has no other way to report a crash. A crash in native code (Automerge, the speech recognizer)
 * kills the tool without running any Kotlin, so the last steps are written down as they happen too.
 */
object CrashLog {
    private var folder: File? = null
    private val steps = ArrayDeque<String>()
    private val time = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)

    /** The report from the last run, if it ended in a crash, until [clear]. */
    var report: String? = null
        private set
    /** Whether there's a [report] to show. */
    val shown = MutableStateFlow(false)

    fun install(filesDir: File) {
        if (folder != null) return
        folder = filesDir
        report = lastCrash(filesDir)
        shown.value = report != null
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching {
                File(filesDir, "crash.txt").writeText(
                    "${Date()} on ${thread.name}\n${error.stackTraceToString().take(4_000)}\n\nLast steps:\n${trail()}",
                )
            }
            previous?.uncaughtException(thread, error)
        }
    }

    /** One step, for working out a crash that left no report. */
    fun step(what: String) {
        val dir = folder ?: return
        synchronized(steps) {
            steps.addLast("${time.format(Date())} [${Thread.currentThread().name}] $what")
            while (steps.size > 30) steps.removeFirst()
            runCatching { File(dir, "steps.txt").writeText(steps.joinToString("\n")) }
        }
    }

    private fun trail() = synchronized(steps) { steps.joinToString("\n") }

    /**
     * The report from the last run, if it ended in a crash: the Kotlin crash report, or the steps of a run that stopped
     * without saying it closed (a native crash, or LightOS ending the tool).
     */
    private fun lastCrash(dir: File): String? {
        val crash = File(dir, "crash.txt").takeIf { it.exists() }?.readText()
        if (crash != null) return crash
        val previous = File(dir, "steps.txt").takeIf { it.exists() }?.readLines().orEmpty()
        val last = previous.lastOrNull() ?: return null
        if (last.endsWith("left the editor") || last.endsWith("list shown")) return null
        return "The tool stopped without a crash report (native code, or LightOS closed it).\n\nLast steps:\n" +
            previous.joinToString("\n")
    }

    /**
     * Sends the [report] to the drafts hub once, which writes it to its Worker's logs on Cloudflare, so a crash can be
     * read there without a screenshot.
     */
    fun send(signIn: HubSignIn) {
        val dir = folder ?: return
        val text = report ?: return
        val sent = File(dir, "crash.sent")
        val key = text.hashCode().toString()
        if (sent.exists() && sent.readText() == key) return
        val body = JSONObject().put("app", "lightphone").put("version", VERSION).put("report", text.take(30_000)).toString()
        val request = runCatching {
            Request.Builder().url(signIn.hub().base + "/v1/reports")
                .header("Authorization", "Bearer ${signIn.token}")
                .post(body.toRequestBody("application/json".toMediaType())).build()
        }.getOrNull() ?: return
        runCatching {
            LiveEditor.http.newCall(request).execute().use { if (it.isSuccessful) sent.writeText(key) }
        }
    }

    /** The tool's version, as in lighttool.toml, for crash reports. */
    const val VERSION = "0.3.2"

    fun clear() {
        val dir = folder ?: return
        report = null
        shown.value = false
        File(dir, "crash.txt").delete()
    }
}
