package run.otso.lightphone

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.style.TextOverflow
import androidx.lifecycle.viewModelScope
import com.thelightphone.sdk.InitialScreen
import com.thelightphone.sdk.LightScreen
import com.thelightphone.sdk.LightViewModel
import com.thelightphone.sdk.SealedLightActivity
import com.thelightphone.sdk.SimpleLightScreen
import com.thelightphone.sdk.rememberKeyboardOptions
import com.thelightphone.sdk.textentry.LightTextEditResult
import com.thelightphone.sdk.ui.LightBarButton
import com.thelightphone.sdk.ui.LightBottomBar
import com.thelightphone.sdk.ui.LightIcons
import com.thelightphone.sdk.ui.LightScrollView
import com.thelightphone.sdk.ui.LightText
import com.thelightphone.sdk.ui.LightTextField
import com.thelightphone.sdk.ui.LightTextInputEditor
import com.thelightphone.sdk.ui.LightTextVariant
import com.thelightphone.sdk.ui.LightTheme
import com.thelightphone.sdk.ui.LightThemeController
import com.thelightphone.sdk.ui.LightThemeTokens
import com.thelightphone.sdk.ui.LightTopBar
import com.thelightphone.sdk.ui.LightTopBarCenter
import com.thelightphone.sdk.ui.LocalExternalTextEntry
import com.thelightphone.sdk.ui.gridUnitsAsDp
import com.thelightphone.sdk.ui.lightClickable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import run.otso.core.TextDiff

@Composable
private fun Themed(content: @Composable () -> Unit) {
    val colors by LightThemeController.colors.collectAsState()
    LightTheme(colors = colors) { content() }
}

/** Every draft, newest first. Tapping one opens it; NEW starts one. */
@InitialScreen
class DraftsScreen(sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
    init { Otso.start(lightContext.filesDir, lightContext.fileShare) }

    override fun willShow() {
        Otso.importSignIn()
        Otso.refresh()
        Otso.schedule(0)
        Otso.listen()
    }

    override fun willHide() { Otso.stopListening() }

    private fun open(id: String) = navigateTo({ EditorScreen(it, id) })

    @Composable
    override fun Content() {
        val drafts by Otso.drafts.collectAsState()
        val problem by Otso.problem.collectAsState()
        val signIn by Otso.signIn.collectAsState()
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    center = LightTopBarCenter.Text("Drafts"),
                    rightButton = LightBarButton.LightIcon(LightIcons.SETTINGS, onClick = { navigateTo({ SignInScreen(it) }) }),
                )
                val note = if (signIn == null) "Not syncing yet. Tap the gear to connect your drafts hub." else problem
                note?.let {
                    LightText(it, LightTextVariant.Detail, lighten = true, modifier = Modifier.padding(horizontal = 1f.gridUnitsAsDp()))
                }
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    if (drafts.isEmpty()) {
                        LightText("No drafts yet.", LightTextVariant.Copy, lighten = true,
                            modifier = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 1f.gridUnitsAsDp()))
                    }
                    for (draft in drafts) {
                        LightText(
                            draft.heading, LightTextVariant.Copy, maxLines = 2, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.fillMaxWidth().lightClickable { open(draft.id) }
                                .padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.75f.gridUnitsAsDp()),
                        )
                    }
                }
                LightBottomBar(listOf(LightBarButton.Text("NEW", onClick = { open(Otso.store.newId()) })))
            }
        }
    }
}

class EditorViewModel(id: String) : LightViewModel<Unit>() {
    val body = TextFieldState()
    val title = MutableStateFlow("")
    val status = MutableStateFlow(LiveEditor.Status.Connecting)
    private val live = LiveEditor(viewModelScope, Otso.store, Otso.signIn.value, id, ::arrived) { status.value = it }

    init {
        title.value = live.title
        body.setTextAndPlaceCursorAtEnd(live.body)
        // Every change to the text goes to the document, and from there to the other devices, as it is typed.
        viewModelScope.launch { snapshotFlow { body.text.toString() }.collect { live.edit(title.value, it) } }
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
        live.close()
        Otso.refresh()
        Otso.schedule()
        super.onCleared()
    }
}

/**
 * One draft, full screen with the keyboard. It always uses the keyboard built into the tool rather than the
 * keyboard app, because only that one hands over each keystroke as it is typed; that is what makes the editing live.
 */
class EditorScreen(sealedActivity: SealedLightActivity, private val id: String) : LightScreen<Unit, EditorViewModel>(sealedActivity) {
    override val viewModelClass: Class<EditorViewModel>
        get() = EditorViewModel::class.java

    override fun createViewModel() = EditorViewModel(id)

    private fun editTitle() {
        editText(title = "Title", text = viewModel.title.value, singleLine = true, submitLabel = "DONE") { result ->
            if (result is LightTextEditResult.Submitted) viewModel.rename(result.text)
        }
    }

    @Composable
    override fun Content() {
        val title by viewModel.title.collectAsState()
        val status by viewModel.status.collectAsState()
        val keyboard = rememberKeyboardOptions()
        val heading = title.ifBlank { "Draft" } + when (status) {
            LiveEditor.Status.Offline -> " · offline"
            LiveEditor.Status.SignedOut -> " · sign in again"
            else -> ""
        }
        Themed {
            CompositionLocalProvider(LocalExternalTextEntry provides null) {
                LightTextInputEditor(
                    title = heading,
                    state = viewModel.body,
                    onSubmit = { goBack() },
                    onBack = { goBack() },
                    keyboardOptionsFlow = keyboard,
                    modifier = Modifier.background(LightThemeTokens.colors.background),
                    submitLabel = "DONE",
                    leftBottomBarItem = LightBarButton.Text("TITLE", onClick = { editTitle() }),
                )
            }
        }
    }
}

/**
 * Where the drafts hub is and the token for it. Typing a token on the phone works, but the Tool Manager's form on a
 * computer is easier: it takes a pasted token.
 */
class SignInScreen(sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
    @Composable
    override fun Content() {
        val signIn by Otso.signIn.collectAsState()
        var url by remember { mutableStateOf(signIn?.url.orEmpty()) }
        var token by remember { mutableStateOf(signIn?.token.orEmpty()) }
        fun keep() { if (url.isNotBlank() && token.isNotBlank()) Otso.setSignIn(HubSignIn(run.otso.core.DraftHub.normalize(url), token.trim())) }
        val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Drafts hub"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    LightText(
                        if (signIn == null) "Easiest from a computer: open the Tool Manager, choose Otso Drafts, then Sign in, and paste your hub’s address and a token from your site’s account page with the create scope."
                        else "Syncing with ${signIn!!.url.removePrefix("https://")}.",
                        LightTextVariant.Detail, modifier = pad,
                    )
                    LightTextField("Hub address", url.removePrefix("https://"), "drafts.example.com", onClick = {
                        editText(title = "Hub address", text = url, singleLine = true, autoCapitalize = false, submitLabel = "DONE") { result ->
                            if (result is LightTextEditResult.Submitted) { url = result.text.trim(); keep() }
                        }
                    }, modifier = pad)
                    LightTextField("Token", if (token.isEmpty()) "" else "••••••••", "Paste or type", onClick = {
                        editText(title = "Token", text = "", singleLine = true, autoCapitalize = false, password = true, submitLabel = "DONE") { result ->
                            if (result is LightTextEditResult.Submitted && result.text.isNotBlank()) { token = result.text.trim(); keep() }
                        }
                    }, modifier = pad)
                }
                if (signIn != null) {
                    LightBottomBar(listOf(LightBarButton.Text("DISCONNECT", onClick = { url = ""; token = ""; Otso.setSignIn(null) })))
                }
            }
        }
    }
}
