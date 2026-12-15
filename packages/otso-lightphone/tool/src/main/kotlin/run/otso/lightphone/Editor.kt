package run.otso.lightphone

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.thelightphone.sdk.ui.LightScrollView
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.thelightphone.lp3Keyboard.ui.KeyboardOptions
import com.thelightphone.lp3Keyboard.ui.LayoutOptions
import com.thelightphone.lp3Keyboard.ui.SpecialKey
import com.thelightphone.lp3Keyboard.ui.viewmodel.EnQwertyLp3KeyboardViewModel
import com.thelightphone.lp3Keyboard.ui.viewmodel.Lp3KeyboardViewModel
import com.thelightphone.lp3Keyboard.ui.viewmodel.Lp3RepeatableKeyboardCallback
import com.thelightphone.lp3Keyboard.ui.viewmodel.TextFieldKeyboardCallback
import com.thelightphone.sdk.LightScreen
import com.thelightphone.sdk.LightViewModel
import com.thelightphone.sdk.SealedLightActivity
import com.thelightphone.sdk.rememberKeyboardOptions
import com.thelightphone.sdk.textentry.LightTextEditResult
import com.thelightphone.sdk.ui.LightBarButton
import com.thelightphone.sdk.ui.LightBottomBar
import com.thelightphone.sdk.ui.keyboard.LightEmbeddedLp3Keyboard
import com.thelightphone.sdk.ui.LightIcons
import com.thelightphone.sdk.ui.LightText
import com.thelightphone.sdk.ui.LightTextVariant
import com.thelightphone.sdk.ui.LightThemeTokens
import com.thelightphone.sdk.ui.LightTopBar
import com.thelightphone.sdk.ui.LightTopBarCenter
import com.thelightphone.sdk.ui.gridUnitsAsDp
import android.Manifest
import com.thelightphone.sdk.SimpleLightScreen
import com.thelightphone.sdk.audio.DefaultLightAudio
import com.thelightphone.sdk.audio.LightAudio
import com.thelightphone.sdk.checkPermission
import com.thelightphone.sdk.rememberPermissionRequestLauncher
import com.thelightphone.sdk.shared.LightServiceMethod
import com.thelightphone.sdk.shared.asKotlinResult
import java.io.File
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import run.otso.core.TextDiff

class EditorViewModel(id: String, audio: LightAudio, filesDir: File) : LightViewModel<Unit>() {
    val body = TextFieldState()
    val title = MutableStateFlow("")
    val status = MutableStateFlow(LiveEditor.Status.Connecting)
    /** A note under the title (voice typing), until the next edit. */
    val notice = MutableStateFlow<String?>(null)
    val dictation = Dictation(audio, filesDir)
    /** Whether the keyboard is up. A draft with text opens for reading, like Notes; tapping the text starts editing. */
    val editing = MutableStateFlow(false)
    private val dictated = DictationText()
    private val live = LiveEditor(viewModelScope, Otso.store, Otso.signIn.value, id, ::arrived) { status.value = it }

    init {
        CrashLog.step("opened a draft")
        title.value = live.title
        body.setTextAndPlaceCursorAtEnd(live.body)
        editing.value = live.body.isBlank()
        // Every change to the text goes to the document, and from there to the other devices, as it is typed.
        viewModelScope.launch { snapshotFlow { body.text.toString() }.collect { live.edit(title.value, it) } }
        // What the microphone hears goes in at the caret as it's recognized, and on to the other devices like typing.
        viewModelScope.launch {
            var active = false
            for (heard in dictation.heard) {
                if (heard == null) { active = false; continue }
                if (!active) { dictated.begin(body.selection.start); active = true }
                val edit = dictated.place(body.text.toString(), body.selection.start, heard) ?: continue
                body.edit {
                    replace(edit.start, edit.end, edit.text)
                    selection = TextRange(edit.caret)
                }
            }
        }
    }

    /** The microphone key: starts listening, or stops. */
    fun toggleDictation() {
        notice.value = null
        if (dictation.listening) dictation.stop() else dictation.start(viewModelScope)
    }

    override fun onScreenHide(screen: SimpleLightScreen<Unit>) {
        dictation.stop()
    }

    /** DONE: the keyboard goes away and the text can be read and scrolled. Everything typed is already kept. */
    fun stopEditing() {
        dictation.stop()
        editing.value = false
    }

    fun rename(value: String) {
        title.value = value.lines().joinToString(" ").trim()
        live.edit(title.value, body.text.toString())
    }

    /** Another device typed: its change goes into the text, and the caret stays with the words around it. */
    private fun arrived(newTitle: String, newBody: String) {
        title.value = newTitle
        val old = body.text.toString()
        val splice = TextDiff.splice(old, newBody) ?: return
        val caret = TextDiff.moveCaret(old, newBody, body.selection.start)
        body.edit {
            replace(splice.start, splice.start + splice.removed, splice.inserted)
            selection = TextRange(caret)
        }
    }

    override fun onCleared() {
        dictation.close()
        live.close()
        CrashLog.step("left the editor")
        Otso.refresh()
        Otso.schedule()
        super.onCleared()
    }
}

/**
 * [caret] as an offset into [layout]'s text. The layout is from the last time the text was drawn, so right after a
 * keystroke or another device's edit it can be shorter than the text: asking it about an offset past its end crashes.
 */
private fun caretIn(layout: TextLayoutResult, caret: Int) = caret.coerceIn(0, layout.layoutInput.text.length)

/** The text field's keyboard callback, with the keyboard's microphone key starting and stopping voice typing. */
private class VoiceKeyCallback(private val inner: TextFieldKeyboardCallback, private val voice: () -> Unit) :
    Lp3RepeatableKeyboardCallback by inner {
    override fun onSpecialKeyPressed(key: SpecialKey) {
        if (key == SpecialKey.Voice) voice() else inner.onSpecialKeyPressed(key)
    }
}

/**
 * One draft: its title in the top bar (tap it to edit), the text below in reading size, and the Light keyboard.
 *
 * Typing uses the keyboard built into the tool, because only that one hands over each keystroke as it is typed, which
 * is what makes the editing live. The keyboard's microphone key starts voice typing on the phone ([Dictation]); the
 * words appear at the caret as they're recognized.
 */
class EditorScreen(private val sealedActivity: SealedLightActivity, private val id: String) : LightScreen<Unit, EditorViewModel>(sealedActivity) {
    override val viewModelClass: Class<EditorViewModel>
        get() = EditorViewModel::class.java

    override fun createViewModel() = EditorViewModel(id, DefaultLightAudio(sealedActivity), lightContext.filesDir)

    private var keyboard: Lp3KeyboardViewModel<*>? = null
    private var typing: TextFieldKeyboardCallback? = null
    private var askForMicrophone: (() -> Unit)? = null

    private fun editTitle() {
        editText(title = "Title", text = viewModel.title.value, singleLine = true, submitLabel = "DONE") { result ->
            if (result is LightTextEditResult.Submitted) viewModel.rename(result.text)
        }
    }

    /** The microphone key. LightOS asks for the microphone the first time. */
    private fun dictate() {
        if (viewModel.dictation.listening) return viewModel.toggleDictation()
        viewModel.viewModelScope.launch {
            val granted = checkPermission(Manifest.permission.RECORD_AUDIO).asKotlinResult
                .map { it.permissionResult == LightServiceMethod.GetPermission.Result.Granted }
                .getOrDefault(false)
            if (granted) viewModel.toggleDictation()
            else {
                viewModel.notice.value = "Allow the microphone, then tap the mic again."
                askForMicrophone?.invoke()
            }
        }
    }

    private fun keyboardFor(options: StateFlow<KeyboardOptions>): Lp3KeyboardViewModel<*> {
        keyboard?.let { return it }
        val text = TextFieldKeyboardCallback(
            state = viewModel.body,
            singleLine = false,
            onReturn = {},
            onHaptic = {},
            onCapsModeChange = { caps -> keyboard?.setCapsMode(caps) },
        )
        typing = text
        val callback = VoiceKeyCallback(text, ::dictate)
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = EnQwertyLp3KeyboardViewModel<Unit>(
                callback,
                keyboardOptionsFlow = options,
                optionsForLayout = { LayoutOptions(!it.isRootLayout) },
            ) as T
        }
        return ViewModelProvider(this, factory)["otso-keyboard", EnQwertyLp3KeyboardViewModel::class.java].also { keyboard = it }
    }

    @Composable
    override fun Content() { Themed { Editor() } }

    @Composable
    private fun Editor() {
        val title by viewModel.title.collectAsState()
        val status by viewModel.status.collectAsState()
        val notice by viewModel.notice.collectAsState()
        val listening by viewModel.dictation.state.collectAsState()
        val voiceProblem by viewModel.dictation.problem.collectAsState()
        val permission = rememberPermissionRequestLauncher(Manifest.permission.RECORD_AUDIO)
        askForMicrophone = permission?.let { launcher -> { launcher.launch() } }
        // The user's keyboard settings, always with the microphone key: voice typing is the tool's own.
        val system = rememberKeyboardOptions(allowDictationKey = true)
        val options = remember { MutableStateFlow(system.value.copy(displayVoice = true)) }
        LaunchedEffect(system) { system.collect { options.value = it.copy(displayVoice = true) } }
        val keyboard = remember { keyboardFor(options) }
        val colors = LightThemeTokens.colors
        val editing by viewModel.editing.collectAsState()
        // Smaller than the SDK's paragraph style, as in Notes, so more of a draft fits on the small screen.
        val style = LightThemeTokens.typography.paragraph.copy(color = colors.content, fontSize = 17.sp, lineHeight = 21.sp, letterSpacing = 0.sp)
        val body = viewModel.body
        var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
        val scroll = rememberScrollState()
        var viewport by remember { mutableIntStateOf(0) }

        // The keyboard capitalizes at the start of a sentence, after a tap moves the caret too.
        LaunchedEffect(keyboard) {
            snapshotFlow { body.selection to body.text.toString() }.collect { typing?.updateCapsMode() }
        }
        // Keeps the caret in view as the text grows.
        LaunchedEffect(layout, body.selection, viewport, editing) {
            if (!editing) return@LaunchedEffect
            val rect = layout?.let { it.getCursorRect(caretIn(it, body.selection.start)) } ?: return@LaunchedEffect
            val bottom = rect.bottom.toInt() + 16
            if (bottom > scroll.value + viewport) scroll.scrollTo(bottom - viewport)
            else if (rect.top < scroll.value) scroll.scrollTo(rect.top.toInt())
        }

        run {
            Column(Modifier.fillMaxSize().background(colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text(title.ifBlank { "Add title" }, onClick = { editTitle() }),
                )
                val line = when (listening) {
                    Dictation.State.Loading -> "Getting voice typing ready…"
                    Dictation.State.Listening -> "Listening. Tap the mic to stop."
                    else -> null
                } ?: voiceProblem ?: notice ?: when (status) {
                    LiveEditor.Status.Offline -> "Offline. Your typing is kept and syncs later."
                    LiveEditor.Status.SignedOut -> "The hub didn’t accept the token. Sign in again."
                    else -> null
                }
                line?.let { LightText(it, LightTextVariant.Detail, lighten = true, modifier = Modifier.padding(horizontal = 2f.gridUnitsAsDp())) }
                LightScrollView(
                    Modifier.weight(1f).fillMaxWidth().onSizeChanged { viewport = it.height },
                    scrollState = scroll,
                ) {
                  Box(Modifier.fillMaxWidth().padding(start = 2f.gridUnitsAsDp(), end = 1f.gridUnitsAsDp(), top = 0.5f.gridUnitsAsDp(), bottom = 1f.gridUnitsAsDp())) {
                    BasicText(
                        text = body.text.toString().ifEmpty { " " },
                        style = style,
                        onTextLayout = { layout = it },
                        // A tap puts the caret there, and brings the keyboard up if it was down.
                        modifier = Modifier.fillMaxWidth().pointerInput(Unit) {
                            detectTapGestures { position ->
                                layout?.let { result ->
                                    val offset = result.getOffsetForPosition(position).coerceIn(0, body.text.length)
                                    body.edit { selection = TextRange(offset) }
                                }
                                viewModel.editing.value = true
                            }
                        },
                    )
                    if (body.text.isEmpty()) {
                        BasicText("Start typing", style = style.copy(color = colors.contentSecondary))
                    }
                    if (editing) layout?.let { result ->
                        val rect = result.getCursorRect(caretIn(result, body.selection.start))
                        Box(
                            Modifier.offset { IntOffset(rect.left.toInt(), rect.top.toInt()) }
                                .width(2.dp)
                                .height(with(LocalDensity.current) { rect.height.toDp() })
                                .background(colors.content),
                        )
                    }
                  }
                }
                if (editing)                 LightEmbeddedLp3Keyboard(
                    viewModel = keyboard,
                    additionalBottomHeight = 5f.gridUnitsAsDp(),
                    bottomBar = {
                        LightBottomBar(listOf(
                            null,
                            LightBarButton.Text("DONE", onClick = { viewModel.stopEditing() }),
                            null,
                        ))
                    },
                )
            }
        }
    }
}
