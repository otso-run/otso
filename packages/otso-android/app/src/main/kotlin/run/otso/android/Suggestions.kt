package run.otso.android

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import run.otso.core.Draft
import run.otso.core.PostKind
import run.otso.core.Suggestion
import run.otso.core.Tags
import run.otso.core.TextEdit
import run.otso.core.WritingHelp

/** What the focused editor offers at its caret. The composer shows it above the keyboard. */
class Offers {
    var items by mutableStateOf(emptyList<Suggestion>())
        private set
    private var apply: (TextEdit) -> Unit = {}

    fun show(found: List<Suggestion>, apply: (TextEdit) -> Unit) { items = found; this.apply = apply }
    fun clear() { items = emptyList() }
    fun pick(suggestion: Suggestion) { val apply = apply; clear(); apply(suggestion.edit) }
}

/** Keeps [offers] up to date with an editor's text and caret. [edit] makes the change that is picked. */
@Composable
fun OffersFor(value: TextFieldValue, focused: Boolean, help: WritingHelp?, offers: Offers?, edit: (TextEdit) -> Unit) {
    if (offers == null) return
    val latest by rememberUpdatedState(value)
    val change by rememberUpdatedState(edit)
    LaunchedEffect(value.text, value.selection, focused, help) {
        val text = value.text
        if (!focused || help == null || !value.selection.collapsed) offers.clear()
        // An edit only fits the text it was made for.
        else offers.show(help.suggestions(text, value.selection.start)) { if (latest.text == text) change(it) }
    }
    DisposableEffect(offers) { onDispose { offers.clear() } }
}

/** The posts or people to pick from, best match first. */
@Composable
fun OffersList(offers: Offers, modifier: Modifier = Modifier) {
    val items = offers.items
    if (items.isEmpty()) return
    Surface(
        shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, tonalElevation = 3.dp, shadowElevation = 2.dp,
        modifier = modifier.fillMaxWidth().testTag("suggestions"),
    ) {
        // A new list starts at its top. Three and a half rows show that there are more.
        key(items) {
            Column(Modifier.heightIn(max = 190.dp).verticalScroll(rememberScrollState()).padding(vertical = 4.dp)) {
                for (item in items) Column(Modifier.fillMaxWidth().clickable { offers.pick(item) }.padding(horizontal = 20.dp, vertical = 8.dp)) {
                    Text(item.title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(item.detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/** A post's tags as pills that tapping removes, a field for the next one, and the site's tags that match it. */
@Composable
fun TagEditor(tags: String, onTags: (String) -> Unit, input: String, onInput: (String) -> Unit, known: List<String>, modifier: Modifier = Modifier, limit: Int = 12) {
    fun add(tag: String) { onTags(Tags.add(tags, tag)); onInput("") }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val list = remember(tags) { Draft(kind = PostKind.NOTE, tags = tags).tagList }
        if (list.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            for (tag in list) InputChip(selected = true, onClick = { onTags(Tags.remove(tags, tag)) }, label = { Text(tag) },
                trailingIcon = { Icon(Icons.Outlined.Close, "Remove $tag", Modifier.size(16.dp)) })
        }
        OutlinedTextField(
            input, { value -> if (value.endsWith(",")) add(value) else onInput(value) },
            singleLine = true, label = { Text("Add Tag") }, modifier = Modifier.fillMaxWidth().testTag("draft-tags"),
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { add(input) }),
        )
        val suggestions = Tags.suggestions(input, tags, emptyList(), known, limit)
        if (suggestions.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            for (tag in suggestions) SuggestionChip(onClick = { add(tag) }, label = { Text(tag) })
        }
    }
}
