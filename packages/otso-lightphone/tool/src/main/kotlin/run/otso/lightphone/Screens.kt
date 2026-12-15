package run.otso.lightphone

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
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

/** Every draft, newest first. Tapping one opens it; NEW starts one. */
@InitialScreen
class DraftsScreen(sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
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
