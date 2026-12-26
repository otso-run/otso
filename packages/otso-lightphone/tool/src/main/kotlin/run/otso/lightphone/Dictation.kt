package run.otso.lightphone

import ai.moonshine.voice.JNI
import ai.moonshine.voice.TranscriptEvent
import ai.moonshine.voice.Transcriber
import com.thelightphone.sdk.audio.CaptureConfig
import com.thelightphone.sdk.audio.LightAudio
import com.thelightphone.sdk.audio.MicSource
import java.io.File
import java.util.function.Consumer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Voice typing on the phone: the microphone (through the Light SDK) into Moonshine's streaming speech recognizer,
 * with no network. LightOS doesn't offer its own dictation to tools.
 *
 * The model ships inside the tool as Java resources and is copied to the tool's files the first time it's used,
 * because the recognizer reads it from files.
 */
class Dictation(private val audio: LightAudio, private val filesDir: File) {
    enum class State { Idle, Loading, Listening }

    val state = MutableStateFlow(State.Idle)

    /** Everything heard in the current session so far, then null when the session ends. Read on the main thread. */
    val heard = Channel<String?>(Channel.UNLIMITED)
    /** Why the last session stopped early, if it did. */
    val problem = MutableStateFlow<String?>(null)

    @OptIn(ExperimentalCoroutinesApi::class)
    private val engine = Dispatchers.Default.limitedParallelism(1)
    private var transcriber: Transcriber? = null
    /** The tool's own class loader, which holds the model; taken on the main thread, where it's the tool's. */
    private val resources = Thread.currentThread().contextClassLoader
    private var session: Job? = null

    val listening get() = session?.isActive == true

    fun start(scope: CoroutineScope) {
        if (listening) return
        problem.value = null
        val before = session
        session = scope.launch(engine) {
            // Pausing and going on again quickly: the last session hears out its words first.
            before?.join()
            var started = false
            try {
                val recognizer = transcriber ?: run {
                    state.value = State.Loading
                    CrashLog.step("voice: loading the model")
                    load().also { transcriber = it; CrashLog.step("voice: model loaded") }
                }
                val lines = sortedMapOf<Long, String>()
                recognizer.removeAllListeners()
                recognizer.addListener(Consumer { event ->
                    val line = when (event) {
                        is TranscriptEvent.LineStarted -> event.line
                        is TranscriptEvent.LineTextChanged -> event.line
                        is TranscriptEvent.LineCompleted -> event.line
                        else -> null
                    } ?: return@Consumer
                    lines[line.id] = line.text.orEmpty().trim()
                    heard.trySend(lines.values.filter { it.isNotEmpty() }.joinToString(" "))
                })
                recognizer.start()
                started = true
                state.value = State.Listening
                CrashLog.step("voice: listening")
                val capture = audio.newCapture(CaptureConfig(sampleRate = RATE, bufferFrames = RATE / 10, source = MicSource.Mic))
                capture.asFlow().buffer(Channel.UNLIMITED).collect { pcm ->
                    recognizer.addAudio(FloatArray(pcm.size) { pcm[it] / 32768f }, RATE)
                }
            } catch (e: Throwable) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                problem.value = "Voice typing stopped: ${e.message ?: e}"
                CrashLog.step("voice: error $e")
            } finally {
                withContext(NonCancellable) {
                    // Stopping hears out the last words.
                    if (started) runCatching { transcriber?.stop() }
                    heard.trySend(null)
                    state.value = State.Idle
                    CrashLog.step("voice: stopped")
                }
            }
        }
    }

    fun stop() {
        session?.cancel()
    }

    /** Frees the recognizer; call when the editor closes. */
    fun close() {
        val job = session
        job?.cancel()
        CoroutineScope(engine).launch {
            job?.join()
            transcriber?.close()
            transcriber = null
        }
    }

    private fun load(): Transcriber {
        val folder = File(filesDir, "moonshine/$MODEL-$VERSION")
        val ready = File(folder, ".ready")
        if (!ready.exists()) {
            folder.deleteRecursively()
            folder.mkdirs()
            for (name in FILES) {
                val source = resources?.getResourceAsStream("moonshine/$MODEL/$name")
                    ?: error("the voice model is missing from this build ($name)")
                val part = File(folder, "$name.part")
                source.use { input -> part.outputStream().use { input.copyTo(it, 1 shl 16) } }
                check(part.renameTo(File(folder, name))) { "couldn't save the voice model" }
            }
            ready.writeText(MODEL)
        }
        return Transcriber().apply { loadFromFiles(folder.path, JNI.MOONSHINE_MODEL_ARCH_SMALL_STREAMING) }
    }

    companion object {
        private const val RATE = 16_000
        /** Must match the folder build.sh downloads into. */
        const val MODEL = "small-streaming-en"
        /** The model's release, from build.sh; a new one is copied out again. */
        private const val VERSION = "quantized_26_11_02"
        val FILES = listOf(
            "adapter.ort", "cross_kv.ort", "decoder_kv.ort", "encoder.ort",
            "frontend.model.ort", "frontend.weights.ort", "streaming_config.json", "tokenizer.bin",
        )
    }
}
