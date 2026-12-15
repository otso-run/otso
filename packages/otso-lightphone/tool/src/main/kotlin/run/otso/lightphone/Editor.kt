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
import kotlinx.coroutines.launch
import run.otso.core.TextDiff
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import com.thelightphone.sdk.ui.LocalHapticsEnabled
import com.thelightphone.sdk.ui.defaultKeyboardOptions
import run.otso.core.MarkdownSpan
import run.otso.core.MarkdownStyle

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
    /** The other devices with this draft open, and where they are in it. */
    val others get() = live.others
    private val live = LiveEditor(viewModelScope, Otso.store, Otso.signIn.value, id, ::arrived) { status.value = it }

    init {
        CrashLog.step("opened a draft")
        title.value = live.title
        body.setTextAndPlaceCursorAtEnd(live.body)
        editing.value = live.body.isBlank()
        // Every change to the text goes to the document, and from there to the other devices, as it is typed.
        viewModelScope.launch { snapshotFlow { body.text.toString() }.collect { live.edit(title.value, it) } }
        // Where the caret is goes to the other devices with this draft open, so they can show it.
        viewModelScope.launch { snapshotFlow { body.selection.start }.collect { live.moved(it) } }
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

    /** The keyboard goes away and the text can be read and scrolled. Everything typed is already kept. */
    fun stopEditing() {
        dictation.stop()
        editing.value = false
    }

    /** Back puts the keyboard away first, then leaves the draft. */
    override fun onBackPressed(): Boolean {
        if (!editing.value) return false
        stopEditing()
        return true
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

/**
 * The text field's keyboard callback, with what this editor adds: the microphone key starts and stops voice typing,
 * two spaces end a sentence, and return carries a list on to the next line ([Typing]).
 */
private class EditorKeys(
    private val inner: TextFieldKeyboardCallback,
    private val haptic: () -> Unit,
    private val voice: () -> Unit,
) : Lp3RepeatableKeyboardCallback by inner {
    /** The last key was a space typed on its own, so another one ends the sentence. */
    private var afterSpace = false

    private fun apply(edit: DictationText.Edit) {
        inner.state.edit {
            replace(edit.start, edit.end, edit.text)
            selection = TextRange(edit.caret)
        }
        inner.updateCapsMode()
    }

    override fun onSpecialKeyPressed(key: SpecialKey) {
        if (key == SpecialKey.Voice) { afterSpace = false; return voice() }
        if (key == SpecialKey.Space && afterSpace) {
            afterSpace = false
            val state = inner.state
            val edit = if (state.selection.collapsed) Typing.doubleSpace(state.text.toString(), state.selection.start) else null
            if (edit != null) { haptic(); return apply(edit) }
        } else {
            afterSpace = key == SpecialKey.Space
        }
        inner.onSpecialKeyPressed(key)
    }

    override fun onSpecialKeyReleased(key: SpecialKey) {
        if (key == SpecialKey.Return) {
            val state = inner.state
            val edit = if (state.selection.collapsed) Typing.newLine(state.text.toString(), state.selection.start) else null
            if (edit != null) return apply(edit)
        }
        inner.onSpecialKeyReleased(key)
    }

    override fun onKeyReleased(code: Int) { afterSpace = false; inner.onKeyReleased(code) }
    override fun onSubmitWord(word: CharSequence) { afterSpace = false; inner.onSubmitWord(word) }
    override fun onSpecialKeyRepeated(specialKey: SpecialKey) { afterSpace = false; inner.onSpecialKeyRepeated(specialKey) }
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

    /** Whether the person has key haptics on in Light's settings; read from the composition. */
    private var haptics = false
    /** The keyboard's settings: the person's, with the microphone key (voice typing is the tool's own) and no swipe. */
    private val options = MutableStateFlow(forEditor(defaultKeyboardOptions()))

    private fun haptic() { if (haptics) sealedActivity.vibrator.click() }

    private fun keyboard(): Lp3KeyboardViewModel<*> {
        keyboard?.let { return it }
        val text = TextFieldKeyboardCallback(
            state = viewModel.body,
            singleLine = false,
            onReturn = {},
            onHaptic = ::haptic,
            onCapsModeChange = { caps -> keyboard?.setCapsMode(caps) },
        )
        typing = text
        val callback = EditorKeys(text, ::haptic, ::dictate)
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

    private fun showOptions() {
        navigateTo({ DraftOptionsScreen(it, id, inEditor = true) }) { deleted -> if (deleted == true) goBack() }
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
        haptics = LocalHapticsEnabled.current
        val keyboard = remember { keyboard() }
        KeyboardSettings(options)
        val colors = LightThemeTokens.colors
        val editing by viewModel.editing.collectAsState()
        val others by viewModel.others.collectAsState()
        // Smaller than the SDK's paragraph style, as in Notes, so more of a draft fits on the small screen.
        val style = LightThemeTokens.typography.paragraph.copy(color = colors.content, fontSize = 15.sp, lineHeight = 19.sp, letterSpacing = 0.sp)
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

        Column(Modifier.fillMaxSize().background(colors.background)) {
            LightTopBar(
                // Back puts the keyboard away first (see the view model), then leaves.
                leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                center = LightTopBarCenter.Text(title.ifBlank { "Add title" }, onClick = { editTitle() }),
                rightButton = LightBarButton.LightIcon(LightIcons.SETTINGS, onClick = { showOptions() }),
            )
            // Voice typing gets a bar of its own, dark on light, so it's plain whether the phone is listening.
            val voice = when (listening) {
                Dictation.State.Loading -> "Getting voice typing ready…"
                Dictation.State.Listening -> "● Listening. Tap the mic to stop."
                else -> null
            }
            if (voice != null) {
                LightText(
                    voice, LightTextVariant.Detail, color = colors.background,
                    modifier = Modifier.fillMaxWidth().background(colors.content)
                        .padding(horizontal = 2f.gridUnitsAsDp(), vertical = 0.25f.gridUnitsAsDp()),
                )
            }
            val line = voiceProblem ?: notice ?: when (status) {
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
                val text = body.text.toString()
                // The marks show on the line being typed on; everywhere else only the formatting shows.
                val caretLine = if (!editing) null else body.selection.start.let { at ->
                    val clamped = at.coerceIn(0, text.length)
                    val start = text.lastIndexOf('\n', clamped - 1) + 1
                    val end = text.indexOf('\n', clamped).let { if (it < 0) text.length else it }
                    start..end
                }
                val styled = remember(text, colors, caretLine) { markdown(text.ifEmpty { " " }, colors.contentSecondary, caretLine) }
                BasicText(
                    text = styled,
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
                // The other devices' cursors: a thin grey bar with the device's name above it.
                layout?.let { result ->
                    for (other in others) {
                        val rect = result.getCursorRect(caretIn(result, other.offset))
                        val density = LocalDensity.current
                        Box(
                            Modifier.offset { IntOffset(rect.left.toInt(), rect.top.toInt()) }
                                .width(2.dp)
                                .height(with(density) { rect.height.toDp() })
                                .background(colors.contentSecondary),
                        )
                        BasicText(
                            other.name,
                            style = style.copy(fontSize = 9.sp, lineHeight = 10.sp, color = colors.background),
                            modifier = Modifier.offset { IntOffset(rect.left.toInt(), (rect.top - 10.sp.toPx()).toInt().coerceAtLeast(0)) }
                                .background(colors.contentSecondary).padding(horizontal = 2.dp),
                        )
                    }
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
            if (editing) Keyboard(keyboard)
        }
    }
}

/**
 * The keyboard on its own, so typing (which redraws the text) doesn't redraw it too: a keyboard redrawn mid-press can
 * lose or repeat the key.
 */
@Composable
private fun Keyboard(keyboard: Lp3KeyboardViewModel<*>) {
    LightEmbeddedLp3Keyboard(viewModel = keyboard, additionalBottomHeight = 2f.gridUnitsAsDp())
}

/**
 * Follows the person's keyboard settings. On its own for the same reason as [Keyboard]: the SDK asks the keyboard app
 * for them again every time the composable around it redraws, which was every keystroke.
 */
@Composable
private fun KeyboardSettings(options: MutableStateFlow<KeyboardOptions>) {
    val system = rememberKeyboardOptions(allowDictationKey = true)
    LaunchedEffect(system) { system.collect { options.value = forEditor(it) } }
}

/** Swipe typing is off: the embedded keyboard draws the swipe but has nothing to turn it into words. */
private fun forEditor(options: KeyboardOptions) = options.copy(displayVoice = true, swipeEnabled = false)

/**
 * The text with its Markdown shown as formatting: headings larger and bold, emphasis, code and quotes styled. The marks
 * themselves (`#`, `**`, a link's address) are shrunk to nothing and hidden, except on [reveal], the line being typed
 * on, where they show faded so they can be edited. The text itself is unchanged, so every offset still matches it.
 */
internal fun markdown(source: String, faded: androidx.compose.ui.graphics.Color, reveal: IntRange? = null): AnnotatedString {
    val styled = AnnotatedString.Builder(source)
    val order = listOf(
        MarkdownSpan.Kind.HEADING1, MarkdownSpan.Kind.HEADING2, MarkdownSpan.Kind.HEADING3, MarkdownSpan.Kind.QUOTE, MarkdownSpan.Kind.CODE_BLOCK,
        MarkdownSpan.Kind.STRONG, MarkdownSpan.Kind.EMPHASIS, MarkdownSpan.Kind.STRIKETHROUGH, MarkdownSpan.Kind.CODE, MarkdownSpan.Kind.LINK, MarkdownSpan.Kind.MARKER,
    )
    val spans = runCatching { MarkdownStyle.spans(source) }.getOrDefault(emptyList())
    for (span in spans.sortedBy { order.indexOf(it.kind) }) {
        if (span.start < 0 || span.end > source.length || span.start >= span.end) continue
        styled.addStyle(
            when (span.kind) {
                MarkdownSpan.Kind.HEADING1 -> SpanStyle(fontSize = 21.sp, fontWeight = FontWeight.Bold)
                MarkdownSpan.Kind.HEADING2 -> SpanStyle(fontSize = 18.sp, fontWeight = FontWeight.Bold)
                MarkdownSpan.Kind.HEADING3 -> SpanStyle(fontSize = 16.sp, fontWeight = FontWeight.Bold)
                MarkdownSpan.Kind.QUOTE -> SpanStyle(color = faded, fontStyle = FontStyle.Italic)
                MarkdownSpan.Kind.CODE_BLOCK, MarkdownSpan.Kind.CODE -> SpanStyle(fontFamily = FontFamily.Monospace)
                MarkdownSpan.Kind.STRONG -> SpanStyle(fontWeight = FontWeight.Bold)
                MarkdownSpan.Kind.EMPHASIS -> SpanStyle(fontStyle = FontStyle.Italic)
                MarkdownSpan.Kind.STRIKETHROUGH -> SpanStyle(textDecoration = TextDecoration.LineThrough)
                MarkdownSpan.Kind.LINK -> SpanStyle(textDecoration = TextDecoration.Underline)
                MarkdownSpan.Kind.MARKER ->
                    if (reveal != null && span.start <= reveal.last && reveal.first <= span.end) SpanStyle(color = faded)
                    else SpanStyle(color = androidx.compose.ui.graphics.Color.Transparent, fontSize = 0.5.sp, letterSpacing = 0.sp)
            },
            span.start, span.end,
        )
    }
    return styled.toAnnotatedString()
}
