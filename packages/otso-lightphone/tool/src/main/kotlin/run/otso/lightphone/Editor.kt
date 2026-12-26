package run.otso.lightphone

import androidx.compose.foundation.background
import android.content.ClipData
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import com.thelightphone.sdk.ui.lightClickable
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
import androidx.compose.ui.keepScreenOn
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import run.otso.voice.LockScreen
import run.otso.core.ContentFormat
import run.otso.core.PostKind
import run.otso.core.PostLinks
import run.otso.core.Suggestion
import run.otso.core.TextDiff
import run.otso.core.TextEdit
import run.otso.core.WritingHelp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.withContext
import androidx.compose.ui.text.style.TextOverflow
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

class EditorViewModel(private val id: String, newKind: String, typing: Boolean, audio: LightAudio, filesDir: File) : LightViewModel<Unit>() {
    val body = TextFieldState()
    val title = MutableStateFlow("")
    val status = MutableStateFlow(LiveEditor.Status.Connecting)
    /** A note under the title (voice typing), until the next edit. */
    val notice = MutableStateFlow<String?>(null)
    val dictation = Dictation(audio, filesDir)
    /** Whether the keyboard is up. A draft with text opens for reading, like Notes; tapping the text starts editing. */
    val editing = MutableStateFlow(false)
    private val dictated = DictationText()
    /** Voice typing was paused, from the lock screen or by a long silence, and can go on from there. */
    val paused = MutableStateFlow(false)
    /** The person took this draft off the lock screen; it comes back the next time the draft is on screen. */
    private val dismissed = MutableStateFlow(false)
    /** Pauses voice typing after a long silence, and ends a pause nobody comes back from. */
    private var waiting: Job? = null
    private val controls = object : LockScreen.Controls {
        override fun pause() = pauseDictation()
        override fun resume() { if (paused.value) startDictation() }
        override fun stop() { dismissed.value = true; stopDictation() }
    }
    /** What `[[` and `@` offer, or null in code and in HTML written by hand. */
    val help = MutableStateFlow<WritingHelp?>(null)
    /** The other devices with this draft open, and where they are in it. */
    val others get() = live.others
    private val live = LiveEditor(viewModelScope, Otso.store, Otso.signIn.value, id, newKind, ::arrived) { status.value = it }

    init {
        CrashLog.step("opened a draft")
        title.value = live.title
        body.setTextAndPlaceCursorAtEnd(live.body)
        editing.value = typing || live.body.isBlank()
        // Every change to the text goes to the document, and from there to the other devices, as it is typed.
        viewModelScope.launch { snapshotFlow { body.text.toString() }.collect { live.edit(title.value, it) } }
        Otso.refreshFollows()
        viewModelScope.launch {
            // The format and type can change in the draft's options.
            combine(Otso.posts, Otso.follows, Otso.changed) { posts, follows, _ -> posts to follows }.collectLatest { (posts, follows) ->
                help.value = withContext(Dispatchers.Default) {
                    val draft = Otso.draft(id)
                    val format = draft?.format ?: Otso.newFormat.value
                    // A new draft isn't kept until something is written, so its type is the one it was started with.
                    val code = if (draft != null) draft.kind == PostKind.CODE else newKind.equals(PostKind.CODE.name, ignoreCase = true)
                    if (code || format == ContentFormat.HTML) null
                    // Asking for one post builds the index here, off the main thread.
                    else WritingHelp(PostLinks(posts).also { it.matching("", 1) }, follows, format == ContentFormat.MARKDOWN)
                }
            }
        }
        // Where the caret is goes to the other devices with this draft open, so they can show it.
        viewModelScope.launch { snapshotFlow { body.selection.start }.collect { live.moved(it) } }
        // What the microphone hears goes in at the caret as it's recognized, and on to the other devices like typing.
        viewModelScope.launch {
            var active = false
            for (heard in dictation.heard) {
                if (heard == null) { active = false; continue }
                if (dictation.listening) waitForWords()
                if (!active) { dictated.begin(body.selection.start); active = true }
                val edit = dictated.place(body.text.toString(), body.selection.start, heard) ?: continue
                body.edit {
                    replace(edit.start, edit.end, edit.text)
                    selection = TextRange(edit.caret)
                }
            }
        }
        // The draft on the lock screen, for as long as it's open.
        LockScreen.onProblem = { CrashLog.step("voice: can't go on when locked: $it") }
        viewModelScope.launch {
            val name = combine(title, snapshotFlow { body.text.toString() }) { title, body -> OnLockScreen.name(title, body) }
            combine(dictation.state, paused, dismissed, name, OnLockScreen::of).distinctUntilChanged().collect { shown ->
                if (shown == null) LockScreen.hide() else LockScreen.show(shown.mode, shown.heading, shown.title, controls)
            }
        }
        // Voice typing that stopped by itself doesn't need the microphone kept.
        viewModelScope.launch { dictation.problem.collect { if (it != null) stopDictation() } }
    }

    /** The microphone key: starts listening, or stops. */
    fun toggleDictation() {
        notice.value = null
        if (dictation.listening) stopDictation() else startDictation()
    }

    /** Listens until told to stop, also with the phone locked. */
    private fun startDictation() {
        paused.value = false
        LockScreen.keepMicrophone()
        dictation.start(viewModelScope)
        waitForWords()
    }

    private fun stopDictation() {
        waiting?.cancel()
        paused.value = false
        dictation.stop()
        LockScreen.releaseMicrophone()
    }

    /** Stops listening but keeps the right to the microphone, which can't be had again while the phone is locked. */
    private fun pauseDictation() {
        if (!dictation.listening) return
        paused.value = true
        dictation.stop()
        waiting?.cancel()
        waiting = viewModelScope.launch { delay(PAUSE_ENDS); stopDictation() }
    }

    /** Starts the silence over: a microphone forgotten in a pocket shouldn't stay on all day. */
    private fun waitForWords() {
        waiting?.cancel()
        waiting = viewModelScope.launch { delay(SILENCE); pauseDictation() }
    }

    override fun onScreenShow(screen: SimpleLightScreen<Unit>) {
        dismissed.value = false
    }

    /** Another screen of the tool opened. Locking the phone isn't this, so voice typing goes on then. */
    override fun onScreenHide(screen: SimpleLightScreen<Unit>) {
        stopDictation()
    }

    /** The keyboard goes away and the text can be read and scrolled. Everything typed is already kept. */
    fun stopEditing() {
        stopDictation()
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
        stopDictation()
        LockScreen.hide()
        dictation.close()
        live.close()
        CrashLog.step("left the editor")
        Otso.dropIfUnchanged(id)
        Otso.refresh()
        Otso.schedule()
        super.onCleared()
    }

    private companion object {
        const val SILENCE = 10 * 60_000L
        const val PAUSE_ENDS = 15 * 60_000L
    }
}

/**
 * [caret] as an offset into [layout]'s text. The layout is from the last time the text was drawn, so right after a
 * keystroke or another device's edit it can be shorter than the text: asking it about an offset past its end crashes.
 */
private fun caretIn(layout: TextLayoutResult, caret: Int) = caret.coerceIn(0, layout.layoutInput.text.length)

/**
 * The text field's keyboard callback, with what this editor adds ([Typing]): the microphone key starts and stops voice
 * typing, two spaces end a sentence or indent an empty list item, return carries a list on, a contraction typed
 * without its apostrophe gets one when the word ends, quotes curl when [curly] says so, and `]]` typed after a post's
 * exact name makes the link ([close]).
 */
private class EditorKeys(
    private val inner: TextFieldKeyboardCallback,
    private val haptic: () -> Unit,
    private val voice: () -> Unit,
    private val curly: () -> Boolean,
    private val close: (String, Int) -> TextEdit?,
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

    /** Runs [make] on the text and caret when nothing is selected, and makes its edit. True when it made one. */
    private fun tryEdit(make: (String, Int) -> DictationText.Edit?): Boolean {
        val state = inner.state
        if (!state.selection.collapsed) return false
        val edit = make(state.text.toString(), state.selection.start) ?: return false
        apply(edit)
        return true
    }

    /** The word just typed ends: put a contraction's apostrophe back. */
    private fun endWord() { tryEdit { text, caret -> Typing.contraction(text, caret, curly()) } }

    override fun onSpecialKeyPressed(key: SpecialKey) {
        if (key == SpecialKey.Voice) { afterSpace = false; return voice() }
        if (key == SpecialKey.Space && afterSpace) {
            afterSpace = false
            if (tryEdit(Typing::indent) || tryEdit(Typing::doubleSpace)) return haptic()
        } else {
            afterSpace = key == SpecialKey.Space
            if (key == SpecialKey.Space) endWord()
        }
        inner.onSpecialKeyPressed(key)
    }

    override fun onSpecialKeyReleased(key: SpecialKey) {
        if (key == SpecialKey.Return) {
            endWord()
            if (tryEdit(Typing::newLine)) return
        }
        inner.onSpecialKeyReleased(key)
    }

    override fun onKeyReleased(code: Int) {
        afterSpace = false
        if (code < 0x10000 && code.toChar() in ".,!?;:)") endWord()
        if (code == '"'.code || code == '\''.code) {
            if (curly() && tryEdit { text, caret -> Typing.smartQuote(text, caret, code.toChar()) }) return
        }
        inner.onKeyReleased(code)
        if (code == ']'.code) tryEdit { text, caret -> close(text, caret)?.let { DictationText.Edit(it.start, it.end, it.text, it.caret) } }
    }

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
class EditorScreen(
    private val sealedActivity: SealedLightActivity, private val id: String,
    /** The type the draft gets if it is new. */
    private val newKind: String = DraftText.NEW_KIND,
    /** Opens with the keyboard up, for a post whose text was just read. */
    private val typing: Boolean = false,
) : LightScreen<Unit, EditorViewModel>(sealedActivity) {
    override val viewModelClass: Class<EditorViewModel>
        get() = EditorViewModel::class.java

    override fun createViewModel() = EditorViewModel(id, newKind, typing, DefaultLightAudio(sealedActivity), lightContext.filesDir)

    private var keyboard: Lp3KeyboardViewModel<*>? = null
    private var keys: TextFieldKeyboardCallback? = null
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
        keys = text
        val callback = EditorKeys(
            text, ::haptic, ::dictate, curly = { Otso.smartQuotes.value },
            close = { all, caret -> viewModel.help.value?.typed("", all, caret) },
        )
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
        navigateTo({ DraftOptionsScreen(it, id, inEditor = true) }) { deleted ->
            // With the keyboard up, going back would only put it away.
            if (deleted == true) { viewModel.stopEditing(); goBack() }
        }
    }

    @Composable
    override fun Content() { Themed { Editor() } }

    @Composable
    private fun Editor() {
        val title by viewModel.title.collectAsState()
        val status by viewModel.status.collectAsState()
        val notice by viewModel.notice.collectAsState()
        val listening by viewModel.dictation.state.collectAsState()
        val paused by viewModel.paused.collectAsState()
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
        val clipboard = LocalClipboard.current
        val scope = rememberCoroutineScope()
        // A list item held and being dragged: its lines, and the line under the finger now.
        var lifted by remember { mutableStateOf<IntRange?>(null) }
        var over by remember { mutableStateOf<Int?>(null) }
        // Where a held word's selection started, so dragging after the hold grows it.
        var anchor by remember { mutableStateOf<IntRange?>(null) }
        val selecting = !body.selection.collapsed
        // Edit actions asked for by a hold, shown until the next tap: how to paste with nothing selected.
        var menu by remember { mutableStateOf(false) }
        // The text's latest layout, set while it is laid out, so drawing in the same frame always matches the text.
        val drawn = remember { DrawnText() }

        // The keyboard capitalizes at the start of a sentence after a tap moves the caret. Typing updates it itself.
        LaunchedEffect(keyboard) {
            snapshotFlow { body.selection }.collect { keys?.updateCapsMode() }
        }

        val text = body.text.toString()
        // The posts or people to pick from while a `[[` link or an `@` mention is typed.
        val help by viewModel.help.collectAsState()
        val linking = editing && !selecting && help != null && PostLinks.query(text, body.selection.start) != null
        val offers = remember(text, body.selection, editing, help) {
            if (!editing || !body.selection.collapsed) emptyList() else help?.suggestions(text, body.selection.start).orEmpty().take(OFFERS)
        }
        // The first link typed in a draft fetches the posts that are new on the site.
        LaunchedEffect(linking) { if (linking) Otso.refreshPosts() }
        fun pick(offer: Suggestion) {
            // It only fits the text it was made for; another device may have just changed that.
            if (body.text.toString() != text) return
            haptic()
            body.edit {
                replace(offer.edit.start, offer.edit.end, offer.edit.text)
                selection = TextRange(offer.edit.caret)
            }
        }
        // The marks show on the line being typed on; everywhere else only the formatting shows.
        val caretLine = if (!editing) null else body.selection.start.let { at ->
            val clamped = at.coerceIn(0, text.length)
            val start = text.lastIndexOf('\n', clamped - 1) + 1
            val end = text.indexOf('\n', clamped).let { if (it < 0) text.length else it }
            start..end
        }
        val styled = remember(text, colors, caretLine) { markdown(text.ifEmpty { " " }, colors.contentSecondary, caretLine) }
        // The layout of exactly what is shown now, or null for the frame between a change and its new layout.
        val current = layout?.takeIf { it.layoutInput.text == styled }
        // Only for scrolling the caret into view; the caret itself is drawn with the text (below).
        val caret = current?.getCursorRect(caretIn(current, body.selection.start))

        // Keeps the caret in view as the text grows.
        LaunchedEffect(caret, viewport, editing) {
            if (!editing) return@LaunchedEffect
            val rect = caret ?: return@LaunchedEffect
            val bottom = rect.bottom.toInt() + 16
            if (bottom > scroll.value + viewport) scroll.scrollTo(bottom - viewport)
            else if (rect.top < scroll.value) scroll.scrollTo(rect.top.toInt())
        }

        fun offsetAt(position: Offset): Int? = layout?.getOffsetForPosition(position)?.coerceIn(0, body.text.length)
        fun lineAt(position: Offset): Int? = offsetAt(position)?.let { at -> body.text.toString().substring(0, at).count { it == '\n' } }

        fun tap(position: Offset) {
            menu = false
            val at = offsetAt(position) ?: return
            // A tap on a checklist item's box ticks it, and doesn't move the caret or bring up the keyboard.
            Typing.toggleTask(body.text.toString(), at)?.let { edit ->
                haptic()
                body.edit { replace(edit.start, edit.end, edit.text) }
                return
            }
            // A tap puts the caret there, and brings the keyboard up if it was down.
            body.edit { selection = TextRange(at) }
            viewModel.editing.value = true
        }

        fun hold(position: Offset) {
            val at = offsetAt(position) ?: return
            haptic()
            menu = true
            val all = body.text.toString()
            // A list item lifts, to be dragged to another line. Let go without moving and its word is selected instead.
            lifted = Typing.item(all, at)
            over = null
            val word = Typing.word(all, at)
            anchor = word
            if (lifted == null) body.edit { selection = TextRange(word.first, word.last + 1) }
        }

        fun holdMoved(position: Offset) {
            val block = lifted
            if (block != null) {
                val line = lineAt(position) ?: return
                if (line != over && (over != null || line !in block)) { over = line; haptic() }
                return
            }
            val start = anchor ?: return
            val at = offsetAt(position) ?: return
            body.edit { selection = TextRange(minOf(start.first, at), maxOf(start.last + 1, at)) }
        }

        fun letGo() {
            val block = lifted
            val to = over
            lifted = null
            over = null
            if (block == null) return
            val all = body.text.toString()
            if (to == null) {
                // Held without dragging: select the word, as on any other line.
                anchor?.let { word -> body.edit { selection = TextRange(word.first, word.last + 1) } }
                return
            }
            val (moved, start) = Typing.move(all, block, to) ?: return
            haptic()
            body.edit {
                replace(0, length, moved)
                selection = TextRange(start)
            }
        }

        fun copy(cut: Boolean) {
            val range = body.selection
            if (range.collapsed) return
            val chosen = body.text.substring(range.min, range.max)
            scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Draft text", chosen))) }
            body.edit {
                if (cut) replace(range.min, range.max, "")
                selection = TextRange(if (cut) range.min else range.max)
            }
        }

        fun paste() {
            scope.launch {
                val pasted = clipboard.getClipEntry()?.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString() ?: return@launch
                val range = body.selection
                body.edit {
                    replace(range.min, range.max, pasted)
                    selection = TextRange(range.min + pasted.length)
                }
                viewModel.editing.value = true
                menu = false
            }
        }

        // The screen stays on while listening; the power button still locks the phone, and voice typing goes on.
        val awake = if (listening == Dictation.State.Idle) Modifier else Modifier.keepScreenOn()
        Column(Modifier.fillMaxSize().then(awake).background(colors.background)) {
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
                else -> if (paused) "Voice typing paused. Tap the mic to go on." else null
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
                val highlight = colors.contentSecondary.copy(alpha = 0.3f)
                val marker = colors.content
                BasicText(
                    text = styled,
                    style = style,
                    onTextLayout = { layout = it; drawn.layout = it },
                    modifier = Modifier.fillMaxWidth()
                        // Drawn from the layout made in this same frame, so the selection and the caret never lag the
                        // text: a caret worked out from the previous frame's layout sat on the wrong line for a frame.
                        .drawWithContent {
                            val result = drawn.layout ?: return@drawWithContent drawContent()
                            val length = result.layoutInput.text.length
                            // The selection, shaded.
                            if (selecting) {
                                drawPath(result.getPathForRange(body.selection.min.coerceIn(0, length), body.selection.max.coerceIn(0, length)), highlight)
                            }
                            // A dragged list item, shaded, and a bar where it will go.
                            val block = lifted
                            val to = over
                            if (block != null && to != null) {
                                val all = result.layoutInput.text.text
                                val from = Typing.lineStart(all, block.first)
                                val until = (Typing.lineStart(all, block.last + 1) - 1).coerceAtLeast(from)
                                drawPath(result.getPathForRange(from, until), highlight)
                                val target = Typing.lineStart(all, to).coerceIn(0, length)
                                val visual = result.getLineForOffset(target)
                                val y = if (to > block.last) result.getLineBottom(result.getLineForOffset((Typing.lineStart(all, to + 1) - 1).coerceIn(0, length)))
                                    else result.getLineTop(visual)
                                drawRect(marker, topLeft = Offset(0f, y - 1.5.dp.toPx()), size = Size(size.width, 3.dp.toPx()))
                            }
                            drawContent()
                            if (editing && !selecting) {
                                val rect = result.getCursorRect(caretIn(result, body.selection.start))
                                drawRect(marker, topLeft = Offset(rect.left, rect.top), size = Size(2.dp.toPx(), rect.height))
                            }
                        }
                        .pointerInput(Unit) {
                            // A long press is the hold below, so it isn't also a tap.
                            detectTapGestures(onTap = { tap(it) }, onLongPress = {})
                        }
                        .pointerInput(Unit) {
                            detectDragGesturesAfterLongPress(
                                onDragStart = { hold(it) },
                                onDrag = { change, _ -> change.consume(); holdMoved(change.position) },
                                onDragEnd = { letGo() },
                                onDragCancel = { letGo() },
                            )
                        },
                )
                if (body.text.isEmpty()) {
                    BasicText("Start typing", style = style.copy(color = colors.contentSecondary))
                }
                val density = LocalDensity.current
                // The other devices' cursors: a thin grey bar with the device's name above it.
                current?.let { result ->
                    for (other in others) {
                        val rect = result.getCursorRect(caretIn(result, other.offset))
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
              }
            }
            // With text selected: what can be done with it. Paste also works with nothing selected, at the caret.
            if (selecting) {
                Row(Modifier.fillMaxWidth().background(colors.background), horizontalArrangement = Arrangement.SpaceEvenly) {
                    if (editing) EditAction("CUT") { copy(cut = true) }
                    EditAction("COPY") { copy(cut = false) }
                    if (editing) EditAction("PASTE") { paste() }
                    EditAction("ALL") { body.edit { selection = TextRange(0, length) } }
                    EditAction("DONE") { body.edit { selection = TextRange(selection.max) } }
                }
            } else if (menu && editing) {
                Row(Modifier.fillMaxWidth().background(colors.background), horizontalArrangement = Arrangement.SpaceEvenly) {
                    EditAction("PASTE") { paste() }
                    EditAction("ALL") { body.edit { selection = TextRange(0, length) } }
                }
            }
            if (linking && offers.isEmpty()) NoPosts()
            for (offer in offers) OfferRow(offer, link = linking) { pick(offer) }
            if (editing) Keyboard(keyboard)
        }
    }
}

/** How many posts or people are offered at once: more would leave no room for the text above the keyboard. */
private const val OFFERS = 3

@Composable
private fun OfferRow(offer: Suggestion, link: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().lightClickable(onClick = onClick).padding(horizontal = 2f.gridUnitsAsDp(), vertical = 0.4f.gridUnitsAsDp()),
        horizontalArrangement = Arrangement.spacedBy(0.5f.gridUnitsAsDp()),
    ) {
        // A post's title says more than its address; a person's handle matters as much as their name.
        LightText(offer.title, LightTextVariant.Detail, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(if (link) 2f else 1f))
        LightText(offer.detail, LightTextVariant.Detail, lighten = true, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
    }
}

/** Why there is no post to pick, when none are on the phone. */
@Composable
private fun NoPosts() {
    val posts by Otso.posts.collectAsState()
    val loading by Otso.postsLoading.collectAsState()
    val problem by Otso.postsProblem.collectAsState()
    if (posts.isNotEmpty()) return
    val why = if (loading) "Getting your posts…" else problem ?: return
    LightText(why, LightTextVariant.Detail, lighten = true, modifier = Modifier.padding(horizontal = 2f.gridUnitsAsDp(), vertical = 0.4f.gridUnitsAsDp()))
}

/** The text's layout from its latest layout pass, read while drawing; not state, so setting it redraws nothing. */
private class DrawnText { var layout: TextLayoutResult? = null }

@Composable
private fun EditAction(label: String, onClick: () -> Unit) {
    LightText(
        label, LightTextVariant.Detail,
        modifier = Modifier.lightClickable(onClick = onClick).padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp()),
    )
}

/**
 * The keyboard on its own, so typing (which redraws the text) doesn't redraw it too: a keyboard redrawn mid-press can
 * lose or repeat the key.
 */
@Composable
internal fun Keyboard(keyboard: Lp3KeyboardViewModel<*>) {
    LightEmbeddedLp3Keyboard(viewModel = keyboard, additionalBottomHeight = 2f.gridUnitsAsDp())
}

/**
 * Follows the person's keyboard settings. On its own for the same reason as [Keyboard]: the SDK asks the keyboard app
 * for them again every time the composable around it redraws, which was every keystroke.
 */
@Composable
internal fun KeyboardSettings(options: MutableStateFlow<KeyboardOptions>, voice: Boolean = true) {
    val system = rememberKeyboardOptions(allowDictationKey = voice)
    LaunchedEffect(system) { system.collect { options.value = forEditor(it, voice) } }
}

/** Swipe typing is off: the embedded keyboard draws the swipe but has nothing to turn it into words. */
internal fun forEditor(options: KeyboardOptions, voice: Boolean = true) = options.copy(displayVoice = voice, swipeEnabled = false)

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
    // A ticked checklist item reads as done: faded and struck through.
    var lineStart = 0
    for (line in source.split('\n')) {
        if (Typing.ticked(line) && !Typing.inCode(source, lineStart)) {
            val box = line.indexOf(']') + 1
            if (box < line.length) styled.addStyle(SpanStyle(color = faded, textDecoration = TextDecoration.LineThrough), lineStart + box, lineStart + line.length)
        }
        lineStart += line.length + 1
    }
    return styled.toAnnotatedString()
}
