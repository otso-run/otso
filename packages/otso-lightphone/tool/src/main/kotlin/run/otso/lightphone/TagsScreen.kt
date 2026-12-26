package run.otso.lightphone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import com.thelightphone.lp3Keyboard.ui.LayoutOptions
import com.thelightphone.lp3Keyboard.ui.viewmodel.EnQwertyLp3KeyboardViewModel
import com.thelightphone.lp3Keyboard.ui.viewmodel.Lp3KeyboardViewModel
import com.thelightphone.lp3Keyboard.ui.viewmodel.Lp3RepeatableKeyboardCallback
import com.thelightphone.lp3Keyboard.ui.viewmodel.TextFieldKeyboardCallback
import com.thelightphone.sdk.LightScreen
import com.thelightphone.sdk.LightViewModel
import com.thelightphone.sdk.SealedLightActivity
import com.thelightphone.sdk.ui.LightBarButton
import com.thelightphone.sdk.ui.LightIcons
import com.thelightphone.sdk.ui.LightScrollView
import com.thelightphone.sdk.ui.LightText
import com.thelightphone.sdk.ui.LightTextVariant
import com.thelightphone.sdk.ui.LightThemeTokens
import com.thelightphone.sdk.ui.LightTopBar
import com.thelightphone.sdk.ui.LightTopBarCenter
import com.thelightphone.sdk.ui.LocalHapticsEnabled
import com.thelightphone.sdk.ui.defaultKeyboardOptions
import com.thelightphone.sdk.ui.gridUnitsAsDp
import com.thelightphone.sdk.ui.lightClickable
import kotlinx.coroutines.flow.MutableStateFlow
import run.otso.core.Tags

class TagsViewModel : LightViewModel<Unit>() {
    val input = TextFieldState()
    /** Whether a tag is being typed, with the keyboard up. */
    val typing = MutableStateFlow(false)

    fun stopTyping() { input.clearText(); typing.value = false }

    /** Back puts the keyboard away first, then leaves. */
    override fun onBackPressed(): Boolean {
        if (!typing.value) return false
        stopTyping()
        return true
    }
}

/** The keyboard for a tag: a comma ends it, as return does. */
private class TagKeys(private val inner: TextFieldKeyboardCallback, private val add: () -> Unit) : Lp3RepeatableKeyboardCallback by inner {
    override fun onKeyReleased(code: Int) { if (code == ','.code) add() else inner.onKeyReleased(code) }
}

/**
 * A draft's tags, as pills that a tap takes off. Below them, a field for another one and the tags to pick from: the
 * draft's own when the screen opened, the other drafts', then the ones on the site's posts. Typing narrows them down.
 */
class TagsScreen(private val sealedActivity: SealedLightActivity, private val id: String) : LightScreen<Unit, TagsViewModel>(sealedActivity) {
    override val viewModelClass: Class<TagsViewModel> get() = TagsViewModel::class.java
    override fun createViewModel() = TagsViewModel()

    override fun willShow() { Otso.refreshSiteTags() }

    private var haptics = false
    private val options = MutableStateFlow(forEditor(defaultKeyboardOptions(), voice = false))
    private var keyboard: Lp3KeyboardViewModel<*>? = null

    private fun keyboard(): Lp3KeyboardViewModel<*> {
        keyboard?.let { return it }
        val text = TextFieldKeyboardCallback(
            state = viewModel.input,
            singleLine = true,
            onReturn = ::addTyped,
            onHaptic = { if (haptics) sealedActivity.vibrator.click() },
            // Tags start in lower case.
            onCapsModeChange = {},
        )
        val callback = TagKeys(text, ::addTyped)
        val factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = EnQwertyLp3KeyboardViewModel<Unit>(
                callback, keyboardOptionsFlow = options, optionsForLayout = { LayoutOptions(!it.isRootLayout) },
            ) as T
        }
        return ViewModelProvider(this, factory)["otso-tag-keyboard", EnQwertyLp3KeyboardViewModel::class.java].also { keyboard = it }
    }

    /** Return adds what was typed and waits for the next tag. With nothing typed, it puts the keyboard away. */
    private fun addTyped() {
        val tag = viewModel.input.text.toString().trim()
        if (tag.isEmpty()) viewModel.stopTyping() else add(tag)
    }

    private fun add(tag: String) {
        Otso.addTags(id, tag)
        viewModel.input.clearText()
    }

    @Composable
    override fun Content() {
        val changed by Otso.changed.collectAsState()
        val drafts by Otso.drafts.collectAsState()
        val tags = remember(changed, drafts) { Otso.summary(id)?.tags.orEmpty() }
        // The rows keep their places while tags are ticked, so a second tap lands on the same one.
        val first = remember { tags }
        val site by Otso.siteTags.collectAsState()
        val known = remember(drafts, site) { Otso.tags() + site }
        // The list isn't lazy, so only the site's most used tags get a row. Typing looks through all of them.
        val listed = remember(drafts, site) { Otso.tags() + site.take(200) }
        // Tags that come in while the screen is open go below the ones already there.
        val shown = remember { linkedMapOf<String, String>() }
        val rows = remember(tags, listed) { (first + listed + tags).forEach { shown.putIfAbsent(it.lowercase(), it) }; shown.values.toList() }
        fun has(tag: String) = tags.any { it.equals(tag, ignoreCase = true) }

        val typing by viewModel.typing.collectAsState()
        val input = viewModel.input.text.toString()
        haptics = LocalHapticsEnabled.current
        val keyboard = remember { keyboard() }
        KeyboardSettings(options, voice = false)
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Tags"),
                )
                Pills(tags) { Otso.removeTag(id, it) }
                Field(input, typing) { viewModel.typing.value = true }
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    if (input.isBlank()) {
                        for (tag in rows) key(tag.lowercase()) { CheckRow(tag, has(tag)) { if (has(tag)) Otso.removeTag(id, tag) else Otso.addTags(id, tag) } }
                    } else {
                        for (tag in Tags.suggestions(input, tags.joinToString(","), emptyList(), known)) key(tag.lowercase()) { OptionRow(tag) { add(tag) } }
                        val new = input.trim()
                        if (!has(new) && known.none { it.equals(new, ignoreCase = true) }) OptionRow("Add “$new”") { add(new) }
                    }
                }
                if (typing) Keyboard(keyboard)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Pills(tags: List<String>, remove: (String) -> Unit) {
    if (tags.isEmpty()) return
    val line = LightThemeTokens.colors.content
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.25f.gridUnitsAsDp()),
        horizontalArrangement = Arrangement.spacedBy(0.5f.gridUnitsAsDp()), verticalArrangement = Arrangement.spacedBy(0.5f.gridUnitsAsDp()),
    ) {
        for (tag in tags) LightText(
            "$tag ×", LightTextVariant.Detail, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.border(1.dp, line, RoundedCornerShape(50)).lightClickable { remove(tag) }
                .padding(horizontal = 0.75f.gridUnitsAsDp(), vertical = 0.35f.gridUnitsAsDp()),
        )
    }
}

/** What is being typed, with the caret after it, on a line of its own. */
@Composable
private fun Field(input: String, typing: Boolean, onClick: () -> Unit) {
    val colors = LightThemeTokens.colors
    Column(Modifier.fillMaxWidth().lightClickable(onClick = onClick).padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (input.isNotEmpty()) LightText(input, LightTextVariant.Copy, maxLines = 1, overflow = TextOverflow.StartEllipsis, modifier = Modifier.weight(1f, fill = false))
            if (typing) Box(Modifier.width(2.dp).height(22.dp).background(colors.content))
            if (input.isEmpty()) LightText("Add a tag", LightTextVariant.Copy, lighten = true, modifier = Modifier.padding(start = 4.dp))
        }
        Box(Modifier.fillMaxWidth().padding(top = 4.dp).height(1.dp).background(colors.contentSecondary))
    }
}
