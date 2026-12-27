package run.otso.lightphone

import androidx.compose.foundation.background
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import com.thelightphone.sdk.SealedLightActivity
import com.thelightphone.sdk.SimpleLightScreen
import com.thelightphone.sdk.rememberKeyboardOptions
import com.thelightphone.sdk.ui.LightTextInputEditor
import com.thelightphone.sdk.ui.LightThemeTokens
import com.thelightphone.sdk.ui.LocalExternalTextEntry

/**
 * Text on a screen of its own, kept however the screen is left: DONE, the back arrow and the phone's back all
 * do the same. The SDK's editText only hands the text over for DONE and drops it otherwise. It also uses the keyboard app,
 * which doesn't show what is typed until it's done; the keyboard here is the tool's own, so [state] changes with each key.
 */
class KeptTextScreen(
    sealedActivity: SealedLightActivity,
    private val heading: String,
    private val state: TextFieldState,
    private val autoCapitalize: Boolean = true,
    private val singleLine: Boolean = true,
    private val left: () -> Unit,
) : SimpleLightScreen<Unit>(sealedActivity) {
    override fun onScreenDestroy() = left()

    @Composable
    override fun Content() {
        val options = rememberKeyboardOptions()
        Themed {
            CompositionLocalProvider(LocalExternalTextEntry provides null) {
                LightTextInputEditor(
                    title = heading,
                    state = state,
                    onSubmit = { goBack() },
                    onBack = { goBack() },
                    keyboardOptionsFlow = options,
                    modifier = Modifier.background(LightThemeTokens.colors.background),
                    submitLabel = "DONE",
                    singleLine = singleLine,
                    autoCapitalize = autoCapitalize,
                )
            }
        }
    }
}
