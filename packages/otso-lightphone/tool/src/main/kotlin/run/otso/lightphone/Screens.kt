package run.otso.lightphone

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.style.TextOverflow
import com.thelightphone.sdk.InitialScreen
import com.thelightphone.sdk.SealedLightActivity
import com.thelightphone.sdk.SimpleLightScreen
import com.thelightphone.sdk.textentry.LightTextEditResult
import com.thelightphone.sdk.ui.LightBarButton
import com.thelightphone.sdk.ui.LightBottomBar
import com.thelightphone.sdk.ui.LightIcons
import com.thelightphone.sdk.ui.LightScrollView
import com.thelightphone.sdk.ui.LightText
import com.thelightphone.sdk.ui.LightTextField
import com.thelightphone.sdk.ui.LightTextVariant
import com.thelightphone.sdk.ui.LightTheme
import com.thelightphone.sdk.ui.LightThemeController
import com.thelightphone.sdk.ui.LightThemeTokens
import com.thelightphone.sdk.ui.LightTopBar
import com.thelightphone.sdk.ui.LightTopBarCenter
import com.thelightphone.sdk.ui.gridUnitsAsDp
import com.thelightphone.sdk.ui.lightClickable

@Composable
internal fun Themed(content: @Composable () -> Unit) {
    val colors by LightThemeController.colors.collectAsState()
    LightTheme(colors = colors) { content() }
}

/** Every draft, in the order SORT picks. Tapping one opens it, holding one shows what else it can do; NEW starts one. */
@InitialScreen
class DraftsScreen(private val sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
    init { Otso.start(lightContext.filesDir, lightContext.fileShare) }

    override fun willShow() {
        CrashLog.step("list shown")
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
        val crashed by CrashLog.shown.collectAsState()
        val sort by Otso.sort.collectAsState()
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
                if (crashed) {
                    LightText(
                        "The tool stopped last time. Tap to see why.", LightTextVariant.Detail,
                        modifier = Modifier.fillMaxWidth().lightClickable { navigateTo({ CrashScreen(it) }) }
                            .padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp()),
                    )
                }
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    if (drafts.isEmpty()) {
                        LightText("No drafts yet.", LightTextVariant.Copy, lighten = true,
                            modifier = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 1f.gridUnitsAsDp()))
                    }
                    for (draft in drafts) {
                        LightText(
                            draft.heading, LightTextVariant.Copy, maxLines = 2, overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.fillMaxWidth()
                                .pointerInput(draft.id) {
                                    detectTapGestures(
                                        onTap = { open(draft.id) },
                                        onLongPress = { sealedActivity.vibrator.click(); navigateTo({ DraftOptionsScreen(it, draft.id, inEditor = false) }) },
                                    )
                                }
                                .padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.75f.gridUnitsAsDp()),
                        )
                    }
                }
                LightBottomBar(listOf(
                    LightBarButton.Text(sort.label, onClick = { Otso.nextSort() }),
                    LightBarButton.Text("NEW", onClick = { open(Otso.store.newId()) }),
                    null,
                ))
            }
        }
    }
}

/** Why the tool stopped last time, to screenshot. CLEAR forgets it. */
class CrashScreen(sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
    @Composable
    override fun Content() {
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Last crash"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    LightText(
                        CrashLog.report.orEmpty(), LightTextVariant.Detail,
                        modifier = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp()),
                    )
                }
                LightBottomBar(listOf(LightBarButton.Text("CLEAR", onClick = { CrashLog.clear(); goBack() })))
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
        var site by remember { mutableStateOf(signIn?.site.orEmpty()) }
        fun keep() {
            if (url.isNotBlank() && token.isNotBlank()) {
                Otso.setSignIn(HubSignIn(run.otso.core.DraftHub.normalize(url), token.trim(), site.trim().ifEmpty { null }))
            }
        }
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
                    LightTextField("Site to post to", site, signIn?.copy(site = null)?.siteURL()?.removePrefix("https://") ?: "example.com", onClick = {
                        editText(title = "Site to post to", text = site, singleLine = true, autoCapitalize = false, submitLabel = "DONE") { result ->
                            if (result is LightTextEditResult.Submitted) { site = result.text.trim(); keep() }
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

/**
 * What can be done to one draft besides editing it: its kind of post, its place in the custom order (from the list),
 * and deleting it. The result is true when the draft was deleted.
 */
class DraftOptionsScreen(sealedActivity: SealedLightActivity, private val id: String, private val inEditor: Boolean) :
    SimpleLightScreen<Boolean>(sealedActivity) {
    @Composable
    override fun Content() {
        val drafts by Otso.drafts.collectAsState()
        val draft = drafts.firstOrNull { it.id == id }
        var confirming by remember { mutableStateOf(false) }
        var posting by remember { mutableStateOf(Posting.Idle) }
        var problem by remember { mutableStateOf<String?>(null) }
        val scope = rememberCoroutineScope()
        val signIn by Otso.signIn.collectAsState()
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack(false) }),
                    center = LightTopBarCenter.Text(draft?.heading ?: "Draft"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    val site = signIn?.siteURL()?.removePrefix("https://")
                    OptionRow(when (posting) {
                        Posting.Idle -> "Post to ${site ?: "your site"}"
                        Posting.Confirming -> "Tap again to post now"
                        Posting.Sending -> "Posting…"
                    }) {
                        when (posting) {
                            Posting.Idle -> { problem = null; posting = Posting.Confirming }
                            Posting.Confirming -> {
                                posting = Posting.Sending
                                scope.launch {
                                    try {
                                        Otso.publish(id)
                                        goBack(true)
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (e: Exception) {
                                        problem = e.message ?: "Couldn’t post."
                                        posting = Posting.Idle
                                    }
                                }
                            }
                            Posting.Sending -> Unit
                        }
                    }
                    problem?.let {
                        LightText(it, LightTextVariant.Detail, modifier = Modifier.padding(horizontal = 1f.gridUnitsAsDp()))
                    }
                    OptionRow("Type: ${kindLabel(draft?.kind ?: "note")}") { navigateTo({ TypeScreen(it, id) }) }
                    if (!inEditor) {
                        OptionRow("Move to top") { Otso.move(id, Int.MIN_VALUE); goBack(false) }
                        OptionRow("Move up") { Otso.move(id, -1) }
                        OptionRow("Move down") { Otso.move(id, 1) }
                    }
                    OptionRow(if (confirming) "Tap again to delete everywhere" else "Delete draft") {
                        if (!confirming) confirming = true
                        else { Otso.delete(id); goBack(true) }
                    }
                }
            }
        }
    }
}

/** The kinds of post a draft can be, as the other apps name them. */
class TypeScreen(sealedActivity: SealedLightActivity, private val id: String) : SimpleLightScreen<Unit>(sealedActivity) {
    @Composable
    override fun Content() {
        val drafts by Otso.drafts.collectAsState()
        val current = drafts.firstOrNull { it.id == id }?.kind ?: "note"
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Type"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    for (kind in KINDS) {
                        OptionRow((if (kind == current) "• " else "") + kindLabel(kind)) { Otso.setType(id, kind); goBack() }
                    }
                }
            }
        }
    }
}

private enum class Posting { Idle, Confirming, Sending }

private val KINDS = listOf("note", "article", "photo", "reply", "bookmark", "like", "repost", "event", "review", "code")

private fun kindLabel(kind: String) = kind.replaceFirstChar { it.uppercase() }

@Composable
private fun OptionRow(text: String, onClick: () -> Unit) {
    LightText(
        text, LightTextVariant.Copy, maxLines = 2, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.fillMaxWidth().lightClickable(onClick = onClick)
            .padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.75f.gridUnitsAsDp()),
    )
}
