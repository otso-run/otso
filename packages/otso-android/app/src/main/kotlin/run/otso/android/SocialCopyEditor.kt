package run.otso.android

import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.automirrored.outlined.CallSplit
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.FormatQuote
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.VerticalAlignTop
import androidx.compose.material.icons.outlined.ViewAgenda
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomAppBar
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import run.otso.core.Draft
import run.otso.core.FollowedAccount
import run.otso.core.PostLinks
import run.otso.core.SocialCopy
import run.otso.core.SocialCounter
import run.otso.core.SocialDestination
import run.otso.core.TextDiff
import run.otso.core.WritingHelp
import run.otso.core.socialSource

/** The counts for each network, a note, and the button's label, as the composer shows them under the network chips. */
private fun SocialCounter.anyShortened(draft: Draft, list: List<SocialDestination>) = list.any { defaultCount(draft, it.service) > limit(it.service) }

/**
 * Under the composer's syndication chips: live counts for each network, as iOS's SocialCopySummary shows them, and the
 * way into writing the text. [onEdit] is null when the server can't take written text, so only the counts show.
 */
@Composable
fun SocialSummary(draft: Draft, destinations: List<SocialDestination>, counter: SocialCounter, onEdit: (() -> Unit)?) {
    val copy = draft.socialCopy ?: SocialCopy()
    val shortened = counter.anyShortened(draft, destinations)
    val note = when {
        !copy.isEmpty && copy.separate -> "Written for each network."
        !copy.isEmpty -> SocialCopy.written(copy.shared)?.takeIf { it.size > 1 }?.let { "A thread of ${it.size} posts." } ?: "Your own text."
        shortened -> "Too long for one post: it will be shortened with a link back, or write a thread."
        else -> null
    }
    Column(Modifier.fillMaxWidth().animateContentSize(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            for (destination in destinations) {
                val (count, limit) = counter.summary(draft, destination)
                val over = count > limit
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(destination.target.name, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("$count/$limit", style = MaterialTheme.typography.labelMedium,
                        color = if (!over) MaterialTheme.colorScheme.onSurfaceVariant else if (copy.isEmpty) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.error)
                }
            }
            Spacer(Modifier.weight(1f))
            if (onEdit != null) TextButton(onClick = onEdit, modifier = Modifier.testTag("composer.socialText")) {
                Text(if (!copy.isEmpty) "Edit" else if (shortened) "Write Thread" else "Customize")
            }
        }
        note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

/**
 * Writes a new post's text for Bluesky and Mastodon: one text or one for each, as a single post or a thread. A port of
 * iOS's SocialCopySheet. Cancel and Back leave the draft as it was; Done saves.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SocialCopySheet(draft: Draft, destinations: List<SocialDestination>, counter: SocialCounter, follows: List<FollowedAccount>, onDismiss: () -> Unit, onSave: (SocialCopy?) -> Unit) {
    val original = draft.socialCopy ?: SocialCopy()
    var copy by remember { mutableStateOf(original) }
    var confirmingCancel by rememberSaveable { mutableStateOf(false) }
    var options by remember { mutableStateOf(false) }
    val support = counter.support
    val maxPosts = support?.maxPosts ?: 20
    val linking = counter.linking(copy)
    val uids = destinations.map { it.uid }
    val canSeparate = destinations.size > 1 && support?.separates(uids) == true
    // Text already written for each network stays that way even when only one of them is still chosen.
    val separate = copy.separate && support?.separates(uids) == true
    val groups: List<Pair<String?, List<SocialDestination>>> = if (separate) destinations.map { it.uid to listOf(it) } else listOf(null to destinations)
    val source = draft.socialSource.let { (t, x) -> listOf(t, x).map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n\n") }
    fun posts(uid: String?): List<String> = (if (uid == null) copy.shared else copy.posts(uid)).ifEmpty { listOf("") }
    val invalid = groups.any { (uid, list) ->
        val posts = SocialCopy.written(if (uid == null) copy.shared else copy.posts(uid)) ?: return@any false
        posts.size > maxPosts || posts.indices.any { i -> posts[i].isEmpty() || !counter.fits(posts[i], linking && i == posts.size - 1, list) }
    }
    fun cancel() { if (copy != original) confirmingCancel = true else onDismiss() }
    fun save() {
        // Empty posts at the end of a thread are dropped rather than refused.
        fun tidy(p: List<String>): List<String> = p.toMutableList().also { while (it.size > 1 && it.last().isBlank()) it.removeAt(it.size - 1) }
        val saved = copy.copy(separate = separate, shared = tidy(copy.shared), targets = copy.targets.mapValues { tidy(it.value) })
        onSave(if (saved.isEmpty) null else saved)
    }
    fun toggleSeparate() {
        copy = if (separate) copy.copy(separate = false, shared = destinations.firstNotNullOfOrNull { d -> copy.targets[d.uid]?.takeIf { SocialCopy.written(it) != null } }.orEmpty())
        else copy.copy(separate = true, targets = copy.targets + destinations.associate { it.uid to copy.shared })
    }

    Dialog(onDismissRequest = ::cancel, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        BackHandler(onBack = ::cancel)
        Scaffold(
            topBar = {
                TopAppBar(
                    navigationIcon = { IconButton(onClick = ::cancel) { Icon(Icons.Outlined.Close, "Cancel") } },
                    title = { Text("Social Text") },
                    actions = { TextButton(onClick = ::save, enabled = !invalid, modifier = Modifier.testTag("socialText.done")) { Text("Done", fontWeight = FontWeight.SemiBold) } },
                )
            },
            bottomBar = {
                BottomAppBar(Modifier.imePadding()) {
                    if (canSeparate || separate) TextButton(onClick = ::toggleSeparate) {
                        Icon(if (separate) Icons.Outlined.Link else Icons.Outlined.ViewAgenda, null, Modifier.size(18.dp).padding(end = 4.dp))
                        Text(if (separate) "Use One Text" else "Edit Separately")
                    }
                    Spacer(Modifier.weight(1f))
                    IconButton(onClick = { options = true }) { Icon(Icons.Outlined.MoreVert, "Options") }
                    DropdownMenu(expanded = options, onDismissRequest = { options = false }) {
                        if (support?.linkPlaceholder != null) DropdownMenuItem(
                            text = { Text("End with a Link to the Post") },
                            leadingIcon = { Icon(if (copy.linkBack) Icons.Outlined.Link else Icons.Outlined.LinkOff, null) },
                            trailingIcon = { Switch(copy.linkBack, onCheckedChange = null) },
                            onClick = { copy = copy.copy(linkBack = !copy.linkBack) },
                        )
                        DropdownMenuItem(
                            text = { Text("Use Your Post’s Text", color = MaterialTheme.colorScheme.error) },
                            leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Undo, null, tint = MaterialTheme.colorScheme.error) },
                            enabled = !copy.isEmpty,
                            onClick = { options = false; copy = SocialCopy() },
                        )
                    }
                }
            },
        ) { padding ->
            Column(
                Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 16.dp).widthIn(max = 700.dp),
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                Text(
                    "Leave this empty and your site writes the text: your post, shortened to fit, with a link back. Write here to say something else, or split it into a thread." +
                        if (support?.linkPlaceholder != null) " Your site adds the link back when it posts." else "",
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                for ((uid, list) in groups) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (uid != null || destinations.size > 1) Text(list.joinToString(" & ") { it.target.name }, style = MaterialTheme.typography.titleSmall)
                        ThreadEditor(posts(uid), list, counter, linking, maxPosts, source, follows) { copy = copy.setting(it, uid) }
                    }
                }
            }
        }
    }
    if (confirmingCancel) AlertDialog(
        onDismissRequest = { confirmingCancel = false },
        title = { Text("Discard Social Text?") },
        text = { Text("What you wrote here won’t be kept.") },
        confirmButton = { TextButton(onClick = { confirmingCancel = false; onDismiss() }) { Text("Discard", color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = { confirmingCancel = false }) { Text("Keep Editing") } },
    )
}

/** The posts of one thread, each with its count against the tightest network it goes to. */
@Composable
private fun ThreadEditor(
    posts: List<String>, destinations: List<SocialDestination>, counter: SocialCounter, linking: Boolean, maxPosts: Int, source: String, follows: List<FollowedAccount>,
    onChange: (List<String>) -> Unit,
) {
    val empty = SocialCopy.written(posts) == null
    fun fits(i: Int) = counter.fits(posts[i], linking && i == posts.size - 1, destinations)
    val over = posts.indices.any { !fits(it) }
    // The whole post doesn't fit in one, so it can start as a thread.
    val threadable = posts.size == 1 && source.isNotEmpty() && !counter.fits(source, linking, destinations)
    fun split(text: String) = counter.split(text, linking, destinations)
    Column(Modifier.animateContentSize(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        posts.forEachIndexed { index, text ->
            val last = index == posts.size - 1
            val (count, limit) = counter.tightest(text, linking && last, destinations)
            var menu by remember { mutableStateOf(false) }
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val label = MaterialTheme.typography.labelMedium
                    if (posts.size > 1) Text("${index + 1} of ${posts.size}", style = label, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.weight(1f))
                    // Nothing written: the counts in the composer are the ones that apply.
                    if (empty) Text("Your site’s text", style = label, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    else Text("$count/$limit", style = label, color = if (count > limit) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
                    if (posts.size > 1) {
                        IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, "Post ${index + 1} Actions") }
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            if (index > 0) DropdownMenuItem(text = { Text("Join with Previous") }, leadingIcon = { Icon(Icons.Outlined.VerticalAlignTop, null) }, onClick = {
                                menu = false
                                val joined = listOf(posts[index - 1], posts[index]).map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n\n")
                                onChange(posts.toMutableList().also { it[index - 1] = joined; it.removeAt(index) })
                            })
                            DropdownMenuItem(text = { Text("Insert Post After") }, leadingIcon = { Icon(Icons.Outlined.Add, null) }, enabled = posts.size < maxPosts,
                                onClick = { menu = false; onChange(posts.toMutableList().also { it.add(index + 1, "") }) })
                            DropdownMenuItem(text = { Text("Delete", color = MaterialTheme.colorScheme.error) },
                                leadingIcon = { Icon(Icons.Outlined.Delete, null, tint = MaterialTheme.colorScheme.error) },
                                onClick = { menu = false; onChange(posts.toMutableList().also { it.removeAt(index) }) })
                        }
                    }
                }
                var value by remember { mutableStateOf(TextFieldValue(text)) }
                if (value.text != text) value = TextFieldValue(text, TextRange(TextDiff.moveCaret(value.text, text, value.selection.start)))
                val offers = remember { Offers() }
                var focused by remember { mutableStateOf(false) }
                val services = destinations.map { it.service }
                val help = remember(follows, services) { WritingHelp(PostLinks(emptyList()), follows, markdown = false, services) }
                fun write(next: TextFieldValue) { value = next; if (next.text != text) onChange(posts.toMutableList().also { it[index] = next.text }) }
                OffersFor(value, focused, help, offers) { write(TextFieldValue(it.apply(value.text), TextRange(it.caret))) }
                OutlinedTextField(
                    value = value, onValueChange = ::write,
                    modifier = Modifier.fillMaxWidth().heightIn(min = if (posts.size > 1) 96.dp else 140.dp).onFocusChanged { focused = it.isFocused },
                    placeholder = { Text(if (index == 0) (if (posts.size > 1) "First post" else "Your post’s text, shortened to fit") else "Another post") },
                    isError = !empty && count > limit,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                )
                OffersList(offers)
                if (last && linking) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Icon(Icons.Outlined.Link, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text("Then a link to the post", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { onChange(posts + "") }, enabled = posts.size < maxPosts && posts.last().isNotBlank()) {
                Icon(Icons.Outlined.Add, null, Modifier.size(18.dp).padding(end = 4.dp)); Text("Add Post")
            }
            Spacer(Modifier.weight(1f))
            if (empty && source.isNotEmpty()) TextButton(onClick = { onChange(if (threadable) split(source) else listOf(source)) }) {
                Icon(Icons.Outlined.FormatQuote, null, Modifier.size(18.dp).padding(end = 4.dp)); Text(if (threadable) "Thread Your Post" else "Start from Your Post")
            } else if (over || threadable) TextButton(onClick = { onChange(split(posts.map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n\n"))) }) {
                Icon(Icons.AutoMirrored.Outlined.CallSplit, null, Modifier.size(18.dp).padding(end = 4.dp)); Text("Split into Posts")
            }
        }
        if (posts.size > maxPosts) Text("A thread can have $maxPosts posts.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
    }
}
