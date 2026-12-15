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
import androidx.compose.foundation.verticalScroll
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
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.thelightphone.lp3Keyboard.textentry.TextEntryMode
import com.thelightphone.lp3Keyboard.textentry.TextEntryRequest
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
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import run.otso.core.TextDiff

class EditorViewModel(id: String) : LightViewModel<Unit>() {
    val body = TextFieldState()
    val title = MutableStateFlow("")
    val status = MutableStateFlow(LiveEditor.Status.Connecting)
    /** Why voice typing couldn't start, until the next edit. */
    val notice = MutableStateFlow<String?>(null)
    private val live = LiveEditor(viewModelScope, Otso.store, Otso.signIn.value, id, ::arrived) { status.value = it }

    init {
        title.value = live.title
        body.setTextAndPlaceCursorAtEnd(live.body)
        // Every change to the text goes to the document, and from there to the other devices, as it is typed.
        viewModelScope.launch { snapshotFlow { body.text.toString() }.collect { notice.value = null; live.edit(title.value, it) } }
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

    /**
     * The keyboard app gave back [result] for text that read [before] when it opened. What it changed goes into the
     * text as it reads now, which other devices may have changed meanwhile.
     */
    fun dictated(before: String, result: String) {
        val splice = TextDiff.splice(before, result) ?: return
        val current = body.text.toString()
        val start = TextDiff.moveCaret(before, current, splice.start)
        val end = maxOf(start, TextDiff.moveCaret(before, current, splice.start + splice.removed))
        body.edit {
            replace(start, end, splice.inserted)
            selection = TextRange(start + splice.inserted.length)
        }
    }

    override fun onCleared() {
        live.close()
        Otso.refresh()
        Otso.schedule()
        super.onCleared()
    }
}

/** The text field's keyboard callback, with the keyboard's microphone key opening voice typing. */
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
 * is what makes the editing live. Voice typing (the microphone) opens the Light keyboard app, which has dictation;
 * what it adds arrives when it closes.
 */
class EditorScreen(sealedActivity: SealedLightActivity, private val id: String) : LightScreen<Unit, EditorViewModel>(sealedActivity) {
    override val viewModelClass: Class<EditorViewModel>
        get() = EditorViewModel::class.java

    override fun createViewModel() = EditorViewModel(id)

    private var keyboard: Lp3KeyboardViewModel<*>? = null
    private var typing: TextFieldKeyboardCallback? = null

    private fun editTitle() {
        editText(title = "Title", text = viewModel.title.value, singleLine = true, submitLabel = "DONE") { result ->
            if (result is LightTextEditResult.Submitted) viewModel.rename(result.text)
        }
    }

    private fun dictate() {
        val before = viewModel.body.text.toString()
        viewModel.viewModelScope.launch {
            val result = runCatching {
                lightContext.textEntry.enterText(before, TextEntryRequest(title = viewModel.title.value.ifBlank { "Draft" }, mode = TextEntryMode.Multi))
            }.getOrElse {
                viewModel.notice.value = "Voice typing needs the Light keyboard app."
                return@launch
            } ?: return@launch
            viewModel.dictated(before, result.text)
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
        // The microphone key shows when LightOS has voice typing on.
        val options = rememberKeyboardOptions(allowDictationKey = true)
        val keyboard = remember { keyboardFor(options) }
        val colors = LightThemeTokens.colors
        val style = LightThemeTokens.typography.paragraph.copy(color = colors.content)
        val body = viewModel.body
        var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
        val scroll = rememberScrollState()
        var viewport by remember { mutableIntStateOf(0) }

        // The keyboard capitalizes at the start of a sentence, after a tap moves the caret too.
        LaunchedEffect(keyboard) {
            snapshotFlow { body.selection to body.text.toString() }.collect { typing?.updateCapsMode() }
        }
        // Keeps the caret in view as the text grows.
        LaunchedEffect(layout, body.selection, viewport) {
            val rect = layout?.getCursorRect(body.selection.start.coerceIn(0, body.text.length)) ?: return@LaunchedEffect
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
                val line = notice ?: when (status) {
                    LiveEditor.Status.Offline -> "Offline. Your typing is kept and syncs later."
                    LiveEditor.Status.SignedOut -> "The hub didn’t accept the token. Sign in again."
                    else -> null
                }
                line?.let { LightText(it, LightTextVariant.Detail, lighten = true, modifier = Modifier.padding(horizontal = 2f.gridUnitsAsDp())) }
                Box(
                    Modifier.weight(1f).fillMaxWidth().padding(horizontal = 2f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())
                        .onSizeChanged { viewport = it.height }
                        .verticalScroll(scroll),
                ) {
                    BasicText(
                        text = body.text.toString().ifEmpty { " " },
                        style = style,
                        onTextLayout = { layout = it },
                        modifier = Modifier.fillMaxWidth().pointerInput(Unit) {
                            detectTapGestures { position ->
                                layout?.let { result ->
                                    val offset = result.getOffsetForPosition(position).coerceIn(0, body.text.length)
                                    body.edit { selection = TextRange(offset) }
                                }
                            }
                        },
                    )
                    if (body.text.isEmpty()) {
                        LightText("Start typing", LightTextVariant.Paragraph, lighten = true)
                    }
                    layout?.let { result ->
                        val rect = result.getCursorRect(body.selection.start.coerceIn(0, body.text.length))
                        Box(
                            Modifier.offset { IntOffset(rect.left.toInt(), rect.top.toInt()) }
                                .width(2.dp)
                                .height(with(LocalDensity.current) { rect.height.toDp() })
                                .background(colors.content),
                        )
                    }
                }
                LightEmbeddedLp3Keyboard(
                    viewModel = keyboard,
                    additionalBottomHeight = 5f.gridUnitsAsDp(),
                    bottomBar = {
                        LightBottomBar(listOf(
                            LightBarButton.LightIcon(LightIcons.MICROPHONE, onClick = { dictate() }, contentDescription = "Voice typing"),
                            LightBarButton.Text("DONE", onClick = { goBack() }),
                            null,
                        ))
                    },
                )
            }
        }
    }
}
