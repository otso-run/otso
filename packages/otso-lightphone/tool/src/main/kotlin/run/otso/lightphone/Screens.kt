package run.otso.lightphone

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.text.BasicText
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import run.otso.core.ContentFormat
import run.otso.core.ReleaseNotes
import run.otso.core.SocialCopy
import run.otso.core.SocialCounter
import run.otso.core.SocialDestination
import run.otso.core.SocialText
import run.otso.core.PostKind
import run.otso.core.Tags
import run.otso.core.socialSource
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
import java.text.DateFormat
import java.util.Date

@Composable
internal fun Themed(content: @Composable () -> Unit) {
    val colors by LightThemeController.colors.collectAsState()
    LightTheme(colors = colors) { content() }
}

/**
 * Every draft, in the order the sort icon picks (newest changes, A to Z, or your own). Tapping one opens it, holding one
 * shows what else it can do, and in your own order each has a handle to drag it to a new place. The tag icon picks tags to
 * list. NEW starts an article, and holding it asks for the type first. POSTS lists what's on the site already.
 */
@InitialScreen
class DraftsScreen(private val sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
    init { Otso.start(lightContext.filesDir, lightContext.fileShare) }

    override fun willShow() {
        CrashLog.step("list shown")
        Otso.importSignIn()
        Otso.refresh()
        Otso.schedule(0)
        Otso.listen()
        Otso.refreshSiteTags()
    }

    override fun willHide() { Otso.stopListening() }

    private fun open(id: String) = navigateTo({ EditorScreen(it, id) })

    private fun new(kind: String) = navigateTo({ EditorScreen(it, Otso.store.newId(), kind) })

    private fun chooseNew() {
        sealedActivity.vibrator.click()
        navigateTo({ KindScreen(it, "New") }) { kind -> if (kind != null) new(kind) }
    }

    @Composable
    override fun Content() {
        val news by Otso.news.collectAsState()
        if (news.isNotEmpty()) return WhatsNew(news) { Otso.newsRead() }
        val all by Otso.drafts.collectAsState()
        val filter by Otso.filter.collectAsState()
        val drafts = remember(all, filter) { all.filter { Tags.matches(it.tags, filter) } }
        val problem by Otso.problem.collectAsState()
        val signIn by Otso.signIn.collectAsState()
        val crashed by CrashLog.shown.collectAsState()
        val sort by Otso.sort.collectAsState()
        val posted by Otso.posted.collectAsState()
        // The list is the tool's first screen, so going back from it closes the tool.
        val leaving by Otso.leaving.collectAsState()
        LaunchedEffect(leaving) { if (leaving) { Otso.leave(false); goBack() } }
        posted?.let { return PostedNotice(it, back = "Back to drafts") { goBack() } }
        // While a draft is dragged by its handle: which one, how far it is from its place now, and the order so far.
        var dragged by remember { mutableStateOf<String?>(null) }
        var shift by remember { mutableFloatStateOf(0f) }
        var moving by remember { mutableStateOf<List<String>?>(null) }
        val heights = remember { mutableMapOf<String, Int>() }
        val current by rememberUpdatedState(drafts)
        fun start(id: String) {
            dragged = id; shift = 0f; moving = current.map { it.id }
            sealedActivity.vibrator.click()
        }
        // Past half of the next row, the dragged draft takes that row's place.
        fun drag(by: Float) {
            val id = dragged ?: return
            val ids = moving?.toMutableList() ?: return
            shift += by
            val at = ids.indexOf(id)
            val next = if (shift > 0) at + 1 else at - 1
            val height = ids.getOrNull(next)?.let { heights[it] } ?: return
            if (kotlin.math.abs(shift) < height / 2f) return
            ids.removeAt(at); ids.add(next, id)
            shift -= if (next > at) height else -height
            moving = ids
            sealedActivity.vibrator.click()
        }
        fun drop() {
            val id = dragged
            val ids = moving
            if (id != null && ids != null && ids != current.map { it.id }) {
                val at = ids.indexOf(id)
                Otso.move(id, above = ids.getOrNull(at - 1), below = ids.getOrNull(at + 1))
            }
            dragged = null; moving = null; shift = 0f
        }
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.Text("POSTS", contentDescription = "Posts on your site", onClick = { navigateTo({ PostsScreen(it) }) }),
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
                if (filter.isNotEmpty()) {
                    LightText(
                        "Tagged ${filter.joinToString(" and ")}. Tap to show all.", LightTextVariant.Detail, maxLines = 2, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.fillMaxWidth().lightClickable { Otso.clearFilter() }
                            .padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp()),
                    )
                }
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    if (drafts.isEmpty()) {
                        LightText(if (filter.isEmpty()) "No drafts yet." else "No drafts have all of these tags.", LightTextVariant.Copy, lighten = true,
                            modifier = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 1f.gridUnitsAsDp()))
                    }
                    val custom = sort == Otso.Sort.Custom
                    val shown = moving?.let { ids -> val byId = drafts.associateBy { it.id }; ids.mapNotNull(byId::get) } ?: drafts
                    for (draft in shown) key(draft.id) {
                        val lifted = dragged == draft.id
                        Row(
                            Modifier.fillMaxWidth()
                                .onSizeChanged { heights[draft.id] = it.height }
                                .then(if (lifted) Modifier.zIndex(1f).graphicsLayer { translationY = shift } else Modifier)
                                .background(LightThemeTokens.colors.background),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(
                                Modifier.weight(1f)
                                    .pointerInput(draft.id) {
                                        detectTapGestures(
                                            onTap = { open(draft.id) },
                                            onLongPress = { sealedActivity.vibrator.click(); navigateTo({ DraftOptionsScreen(it, draft.id, inEditor = false) }) },
                                        )
                                    }
                                    .padding(start = 1f.gridUnitsAsDp(), end = if (custom) 0.dp else 1f.gridUnitsAsDp(), top = 0.75f.gridUnitsAsDp(), bottom = 0.75f.gridUnitsAsDp()),
                            ) {
                                LightText(draft.heading, LightTextVariant.Copy, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                val about = listOfNotNull("Edits a post".takeIf { draft.edits != null }, draft.tags.joinToString(", ").ifEmpty { null })
                                if (about.isNotEmpty()) {
                                    LightText(about.joinToString(" · "), LightTextVariant.Detail, lighten = true, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                            if (custom) {
                                Image(
                                    rememberVectorPainter(handleIcon()), contentDescription = "Drag to move",
                                    modifier = Modifier
                                        .pointerInput(draft.id) {
                                            detectDragGestures(
                                                onDragStart = { start(draft.id) },
                                                onDrag = { change, amount -> change.consume(); drag(amount.y) },
                                                onDragEnd = { drop() },
                                                onDragCancel = { drop() },
                                            )
                                        }
                                        .padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.75f.gridUnitsAsDp())
                                        .size(1.5f.gridUnitsAsDp()),
                                )
                            }
                        }
                    }
                }
                Box(contentAlignment = Alignment.Center) {
                    LightBottomBar(listOf(
                        LightBarButton.Icon(rememberVectorPainter(sortIcon(sort)), onClick = { Otso.nextSort() }, contentDescription = sort.label),
                        LightBarButton.Text("NEW", onClick = null),
                        LightBarButton.Icon(rememberVectorPainter(tagIcon()), onClick = { navigateTo({ TagFilterScreen(it) }) }, contentDescription = "Filter by tags"),
                    ))
                    // The bar's buttons only take taps, so NEW's tap and hold are caught over it.
                    Box(Modifier.size(width = 8f.gridUnitsAsDp(), height = 4f.gridUnitsAsDp()).pointerInput(Unit) {
                        detectTapGestures(onTap = { sealedActivity.vibrator.click(); new(DraftText.NEW_KIND) }, onLongPress = { chooseNew() })
                    })
                }
            }
        }
    }
}

/** Says a draft was just posted, or a post updated, and where; from here, [back] or out to the home screen. */
@Composable
internal fun PostedNotice(posted: Otso.Posted, back: String, leave: () -> Unit) {
    val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())
    Themed {
        Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
            LightTopBar(center = LightTopBarCenter.Text(if (posted.updated) "Updated" else "Posted"))
            LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                LightText(if (posted.updated) "Updated on ${posted.site}." else "Posted to ${posted.site}.", LightTextVariant.Heading, modifier = pad)
                LightText(posted.url.removePrefix("https://"), LightTextVariant.Detail, lighten = true, modifier = pad)
                if (posted.shared.isNotEmpty()) {
                    LightText("Your site shares it to ${posted.shared.joinToString(" and ")}.", LightTextVariant.Copy, modifier = pad)
                }
                LightText("The draft is gone from your drafts on every device.", LightTextVariant.Copy, lighten = true, modifier = pad)
                OptionRow(back) { Otso.donePosting() }
                OptionRow("Go to the home screen") { Otso.donePosting(); leave() }
            }
        }
    }
}

/** The release notes, full screen as the Light Phone has no floating windows: over the list once after an update, or from Settings. */
@Composable
private fun WhatsNew(notes: List<ReleaseNotes>, close: () -> Unit) {
    val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())
    Themed {
        Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
            LightTopBar(center = LightTopBarCenter.Text("What’s new"))
            LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                for (version in notes) {
                    LightText("Version ${version.version}", LightTextVariant.Detail, lighten = true, modifier = pad)
                    for (item in version.items) LightText(item, LightTextVariant.Copy, modifier = pad)
                }
            }
            LightBottomBar(listOf(LightBarButton.Text("OK", onClick = close)))
        }
    }
}

/** The notes for this version, from Settings. */
class WhatsNewScreen(sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
    @Composable
    override fun Content() = WhatsNew(Otso.releaseNotes.filter { it.version == BuildInfo.VERSION }) { goBack() }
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
        val newFormat by Otso.newFormat.collectAsState()
        val smartQuotes by Otso.smartQuotes.collectAsState()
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
                    center = LightTopBarCenter.Text("Settings"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    LightText(
                        if (signIn == null) "Easiest from a computer: open the Tool Manager, choose Otso Drafts, then Sign in, and paste your hub’s address and a token from your site’s account page with the create and update scopes."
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
                    LightText("Writing", LightTextVariant.Detail, lighten = true, modifier = pad)
                    OptionRow("New drafts are ${if (newFormat == ContentFormat.MARKDOWN) "Markdown" else "plain text"}") {
                        Otso.setNewFormat(if (newFormat == ContentFormat.MARKDOWN) ContentFormat.PLAIN else ContentFormat.MARKDOWN)
                    }
                    OptionRow("Smart quotes: ${if (smartQuotes) "On, “like this”" else "Off, \"like this\""}") { Otso.setSmartQuotes(!smartQuotes) }
                    OptionRow("What’s new") { navigateTo({ WhatsNewScreen(it) }) }
                    val built = remember { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(BuildInfo.BUILT_AT * 1000)) }
                    LightText("Version ${BuildInfo.VERSION}\nBuilt $built", LightTextVariant.Detail, lighten = true, modifier = pad)
                }
                if (signIn != null) {
                    LightBottomBar(listOf(LightBarButton.Text("DISCONNECT", onClick = { url = ""; token = ""; Otso.setSignIn(null) })))
                }
            }
        }
    }
}

/**
 * What can be done to one draft besides editing it: its kind of post, its tags, its place in the custom order (from the list),
 * and deleting it. The result is true when the draft was deleted.
 */
class DraftOptionsScreen(sealedActivity: SealedLightActivity, private val id: String, private val inEditor: Boolean) :
    SimpleLightScreen<Boolean>(sealedActivity) {
    @Composable
    override fun Content() {
        val drafts by Otso.drafts.collectAsState()
        // Read from the document itself: a draft just typed in the editor may not be in the list yet.
        val changed by Otso.changed.collectAsState()
        val draft = remember(drafts, changed) { Otso.summary(id) }
        var confirming by remember { mutableStateOf(false) }
        var copied by remember { mutableStateOf(false) }
        val copyLink = rememberCopyLink()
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
                    // A draft with nothing typed isn't made yet, so there is nothing to set: the type chosen now would be
                    // lost when typing creates it.
                    if (draft == null) {
                        LightText("Type something first, then its type and post settings can be set here.", LightTextVariant.Copy, lighten = true,
                            modifier = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 1f.gridUnitsAsDp()))
                        return@LightScrollView
                    }
                    val site = signIn?.siteURL()?.removePrefix("https://")
                    val edits = draft.edits
                    OptionRow(when (posting) {
                        Posting.Idle -> if (edits != null) "Update the post on ${site ?: "your site"}" else "Post to ${site ?: "your site"}"
                        Posting.Confirming -> if (edits != null) "Tap again to update it now" else "Tap again to post now"
                        Posting.Sending -> if (edits != null) "Updating…" else "Posting…"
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
                    // An update changes a post's title, text and tags. The rest stays as it was posted.
                    if (edits == null) OptionRow("Type: ${kindLabel(draft.kind)}") {
                        navigateTo({ KindScreen(it, "Type", draft.kind) }) { kind -> if (kind != null) Otso.setType(id, kind) }
                    }
                    OptionRow("Tags: ${draft.tags.joinToString(", ").ifEmpty { "None" }}") { navigateTo({ TagsScreen(it, id) }) }
                    if (edits == null) OptionRow("Post settings") { navigateTo({ DetailsScreen(it, id) }) }
                    if (edits != null) {
                        OptionRow(if (copied) "Link copied" else "Copy the post’s link") { copyLink(edits); copied = true }
                    }
                    if (!inEditor) {
                        OptionRow("Move to top") { Otso.moveToTop(id); goBack(false) }
                    }
                    OptionRow(when {
                        edits != null -> if (confirming) "Tap again to discard them. The post stays." else "Discard these changes"
                        else -> if (confirming) "Tap again to delete everywhere" else "Delete draft"
                    }) {
                        if (!confirming) confirming = true
                        else { Otso.delete(id); goBack(true) }
                    }
                }
            }
        }
    }
}

/** Picks a kind of post, as the other apps name them: the main ones, with the rest under More. The result is the one tapped. */
class KindScreen(sealedActivity: SealedLightActivity, private val title: String, private val current: String? = null) :
    SimpleLightScreen<String>(sealedActivity) {
    @Composable
    override fun Content() {
        var more by remember { mutableStateOf(false) }
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack(null) }),
                    center = LightTopBarCenter.Text(title),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    for (kind in KINDS) {
                        if (!more && kind !in MAIN_KINDS && kind != current) continue
                        OptionRow((if (kind == current) "• " else "") + kindLabel(kind)) { goBack(kind) }
                    }
                    if (!more) OptionRow("More…") { more = true }
                }
            }
        }
    }
}

/** A draft's tags: tap one to add it or take it off, or make a new one. The draft's own come first, then the other
 * drafts', then the ones on the site's posts. */
class TagsScreen(sealedActivity: SealedLightActivity, private val id: String) : SimpleLightScreen<Unit>(sealedActivity) {
    override fun willShow() { Otso.refreshSiteTags() }

    @Composable
    override fun Content() {
        val changed by Otso.changed.collectAsState()
        val drafts by Otso.drafts.collectAsState()
        val tags = remember(changed, drafts) { Otso.summary(id)?.tags.orEmpty() }
        // The rows keep their places while tags are ticked, so a second tap lands on the same one.
        val first = remember { tags }
        val site by Otso.siteTags.collectAsState()
        // The list isn't lazy, so only the site's most used tags get a row. New tag… takes the spelling of any of them.
        val known = remember(drafts, site) { Otso.tags() + site.take(200) }
        // Tags that come in while the screen is open go below the ones already there.
        val shown = remember { linkedMapOf<String, String>() }
        val rows = remember(tags, known) { (first + known + tags).forEach { shown.putIfAbsent(it.lowercase(), it) }; shown.values.toList() }
        fun has(tag: String) = tags.any { it.equals(tag, ignoreCase = true) }
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Tags"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    OptionRow("New tag…") {
                        editText(title = "New tag", text = "", singleLine = true, autoCapitalize = false, submitLabel = "ADD") { result ->
                            if (result is LightTextEditResult.Submitted) Otso.addTags(id, result.text)
                        }
                    }
                    for (tag in rows) key(tag.lowercase()) {
                        CheckRow(tag, has(tag)) {
                            if (has(tag)) Otso.setTags(id, tags.filterNot { it.equals(tag, ignoreCase = true) }) else Otso.addTags(id, tag)
                        }
                    }
                }
            }
        }
    }
}

/** Picks the tags to list drafts by. The list shows the drafts that have all of them. */
class TagFilterScreen(sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
    @Composable
    override fun Content() {
        val drafts by Otso.drafts.collectAsState()
        val filter by Otso.filter.collectAsState()
        val tags = remember(drafts) { Otso.tags() }
        val count = remember(drafts, filter) { drafts.count { Tags.matches(it.tags, filter) } }
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Filter by tags"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    if (tags.isEmpty()) {
                        LightText("No draft has a tag yet. Hold a draft in the list, then choose Tags.", LightTextVariant.Copy, lighten = true,
                            modifier = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 1f.gridUnitsAsDp()))
                    }
                    for (tag in tags) key(tag.lowercase()) {
                        CheckRow(tag, filter.any { it.equals(tag, ignoreCase = true) }) { Otso.toggleFilter(tag) }
                    }
                }
                if (filter.isNotEmpty()) {
                    LightBottomBar(listOf(
                        LightBarButton.Text("CLEAR", onClick = { Otso.clearFilter(); goBack() }),
                        LightBarButton.Text("SHOW $count", onClick = { goBack() }),
                    ))
                }
            }
        }
    }
}

/**
 * A post's settings, as the other apps' Details: tags, slug, who sees it and where it's shared, whether the site keeps it
 * as a draft, channel, location and date. Each change is written on its own, so it merges with the other devices'.
 */
class DetailsScreen(sealedActivity: SealedLightActivity, private val id: String) : SimpleLightScreen<Unit>(sealedActivity) {
    override fun willShow() { Otso.loadConfig() }

    private fun edit(title: String, text: String, then: (String) -> Unit) {
        editText(title = title, text = text, singleLine = true, autoCapitalize = false, submitLabel = "DONE") { result ->
            if (result is LightTextEditResult.Submitted) then(result.text)
        }
    }

    @Composable
    override fun Content() {
        val changed by Otso.changed.collectAsState()
        val drafts by Otso.drafts.collectAsState()
        val config by Otso.config.collectAsState()
        val signIn by Otso.signIn.collectAsState()
        val draft = remember(changed, drafts) { Otso.draft(id) }
        val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Post settings"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    if (draft == null) {
                        LightText("Write something first.", LightTextVariant.Copy, lighten = true, modifier = pad)
                        return@LightScrollView
                    }
                    val formats = ContentFormat.supported(draft.kind)
                    if (formats.isNotEmpty()) {
                        OptionRow("Format: ${draft.format.title}") {
                            Otso.setFormat(id, formats[(formats.indexOf(draft.format) + 1) % formats.size])
                        }
                    }
                    LightTextField("Tags", draft.tags, "None", onClick = { navigateTo({ TagsScreen(it, id) }) }, modifier = pad)
                    LightTextField("Slug", draft.slug, "From the title", onClick = {
                        edit("Slug", draft.slug) { Otso.setMeta(id, "slug", it) }
                    }, modifier = pad)
                    val visibilities = listOf("public") + (config?.visibility.orEmpty().ifEmpty { listOf("unlisted", "private") } - "public")
                    val visibility = draft.visibility.ifEmpty { "public" }
                    OptionRow("Visible: ${kindLabel(visibility)}") {
                        val next = visibilities[(visibilities.indexOf(visibility) + 1) % visibilities.size]
                        Otso.setMeta(id, "visibility", next.takeIf { it != "public" })
                        // Only public posts are shared to other networks, as on the other apps.
                        if (next != "public") Otso.setMeta(id, "syndicate-to", null)
                    }
                    if (visibility == "public") {
                        val targets = config?.targets.orEmpty()
                        when {
                            signIn == null -> Unit
                            config == null -> LightText("Asking your site where posts can be shared…", LightTextVariant.Detail, lighten = true, modifier = pad)
                            targets.isEmpty() -> LightText("Your site doesn’t share posts to other networks.", LightTextVariant.Detail, lighten = true, modifier = pad)
                        }
                        for (target in targets) {
                            val on = target.uid in draft.syndication
                            OptionRow((if (on) "✓ " else "    ") + "Share to ${target.name}") {
                                Otso.setMeta(id, "syndicate-to", if (on) draft.syndication - target.uid else draft.syndication + target.uid)
                            }
                        }
                        val destinations = SocialDestination.chosen(draft.syndication, targets)
                        if (destinations.isNotEmpty()) {
                            val counter = SocialCounter(config?.thread, SocialText.likelyLink(signIn?.siteURL()))
                            val copy = draft.socialCopy
                            val whose = when {
                                copy == null || copy.isEmpty -> "Your site writes it from the post."
                                copy.separate -> "Written for each network."
                                else -> "Your own text."
                            }
                            val counts = destinations.joinToString(" · ") { d ->
                                val (count, limit) = counter.summary(draft, d)
                                "${d.service.title} $count/$limit" + if (count > limit) " (too long)" else ""
                            }
                            if (config?.thread != null) OptionRow("Bluesky and Mastodon text") { navigateTo({ SocialScreen(it, id) }) }
                            LightText("$whose $counts", LightTextVariant.Detail, lighten = true, modifier = pad)
                        }
                    }
                    OptionRow("Keep as a draft on the site: ${if (draft.remoteDraft) "On" else "Off"}") {
                        Otso.setMeta(id, "post-status", if (draft.remoteDraft) null else "draft")
                    }
                    val channels = config?.channels.orEmpty()
                    if (channels.isNotEmpty() || draft.channel.isNotEmpty()) {
                        val options = listOf("") + channels
                        OptionRow("Channel: ${draft.channel.ifEmpty { "Default" }}") {
                            Otso.setMeta(id, "channel", options[(options.indexOf(draft.channel) + 1) % options.size])
                        }
                    }
                    LightTextField("Location", draft.location, "None", onClick = {
                        edit("Location", draft.location) { Otso.setMeta(id, "location", it) }
                    }, modifier = pad)
                    LightTextField("Date", draft.published, "When it’s posted", onClick = {
                        edit("Date, like 2026-12-16T09:00:00-05:00", draft.published) { Otso.setMeta(id, "published", it) }
                    }, modifier = pad)
                }
            }
        }
    }
}

/**
 * The post's own text for Bluesky and Mastodon, as on the other apps, shown as it will be posted: the site's text cut
 * to fit with the link back at the end, or your own posts, with each one's count. Tap a post to write it.
 */
class SocialScreen(sealedActivity: SealedLightActivity, private val id: String) : SimpleLightScreen<Unit>(sealedActivity) {
    override fun willShow() { Otso.loadConfig() }

    private fun write(title: String, text: String, then: (String) -> Unit) {
        editText(title = title, text = text, submitLabel = "DONE") { result ->
            if (result is LightTextEditResult.Submitted) then(result.text)
        }
    }

    @Composable
    override fun Content() {
        val config by Otso.config.collectAsState()
        val signIn by Otso.signIn.collectAsState()
        val draft = remember { Otso.draft(id) }
        var copy by remember { mutableStateOf(draft?.socialCopy ?: SocialCopy()) }
        val destinations = SocialDestination.chosen(draft?.syndication.orEmpty(), config?.targets.orEmpty())
        fun save(next: SocialCopy) { copy = next; Otso.setSocialCopy(id, next) }
        val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Social text"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    val support = config?.thread
                    if (draft == null || support == null || destinations.isEmpty()) {
                        LightText("Share the post to Bluesky or Mastodon first, in Post settings.", LightTextVariant.Copy, lighten = true, modifier = pad)
                        return@LightScrollView
                    }
                    val link = SocialText.likelyLink(signIn?.siteURL())
                    val counter = SocialCounter(support, link)
                    val linking = counter.linking(copy)
                    // One group for every network, or one per network when each has its own text.
                    val groups = if (copy.separate) destinations.map { listOf(it) } else listOf(destinations)
                    for (group in groups) {
                        val uid = if (copy.separate) group.first().uid else null
                        val name = group.joinToString(" and ") { it.service.title }
                        val posts = copy.posts(uid.orEmpty()).filter { it.isNotBlank() }
                        if (posts.isEmpty()) {
                            // The site writes it: shown as it will be cut, for the tightest network.
                            val tightest = group.minBy { counter.limit(it.service) }
                            val (title, body) = draft.socialSource
                            val source = listOf(title, body).map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n\n")
                            val shown = SocialPreview.shortened(source, link, counter.limit(tightest.service), tightest.service)
                            val cut = shown.endsWith("…") && shown != source
                            LightText("$name · your site’s text" + if (cut) ", shortened to fit" else "", LightTextVariant.Detail, lighten = true, modifier = pad)
                            Preview(shown, SocialPreview.tag(link)) {
                                write("$name text", source) { if (it.isNotBlank()) save(copy.setting(listOf(it), uid)) }
                            }
                        } else {
                            posts.forEachIndexed { i, text ->
                                val last = i == posts.lastIndex
                                val (count, limit) = counter.tightest(text, linking && last, group)
                                val label = (if (posts.size > 1) "$name · ${i + 1} of ${posts.size}" else name) +
                                    " · $count/$limit" + if (count > limit) ", too long" else ""
                                LightText(label, LightTextVariant.Detail, lighten = count <= limit, modifier = pad)
                                Preview(text.trim(), if (linking && last) SocialPreview.tag(link) else null) {
                                    write(if (posts.size > 1) "Post ${i + 1}" else "$name text", text) { edited ->
                                        val list = posts.toMutableList()
                                        if (edited.isBlank() && list.size > 1) list.removeAt(i) else list[i] = edited
                                        save(copy.setting(list, uid))
                                    }
                                }
                            }
                            OptionRow("Add a post") { write("Post ${posts.size + 1}", "") { if (it.isNotBlank()) save(copy.setting(posts + it, uid)) } }
                            if (posts.any { !counter.fits(it, linking, group) }) {
                                OptionRow("Split into posts that fit") { save(copy.setting(counter.split(posts.joinToString("\n\n"), linking, group), uid)) }
                            }
                            OptionRow("Use your site’s text instead") { save(copy.setting(emptyList(), uid)) }
                        }
                    }
                    if (support.separates(destinations.map { it.uid }) && destinations.size > 1) {
                        OptionRow(if (copy.separate) "Write one text for every network" else "Write each network’s own") { save(copy.copy(separate = !copy.separate)) }
                    }
                    if (support.linkPlaceholder != null && !copy.isEmpty) {
                        OptionRow("Link to the post at the end: ${if (copy.linkBack) "On" else "Off"}") { save(copy.copy(linkBack = !copy.linkBack)) }
                    }
                    copy.problem(destinations.map { it.uid }, support)?.let {
                        LightText(it, LightTextVariant.Detail, modifier = pad)
                    }
                }
            }
        }
    }
}

/** A post as it will read, in a box, with the link back as a dark tag at its end. Tap to write it. */
@Composable
private fun Preview(text: String, link: String?, onClick: () -> Unit) {
    val colors = LightThemeTokens.colors
    val shown = buildAnnotatedString {
        append(text)
        if (link != null) {
            if (text.isNotEmpty()) append("\n")
            withStyle(SpanStyle(background = colors.content, color = colors.background)) { append(" ↗ $link ") }
        }
    }
    Box(
        Modifier.fillMaxWidth().padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.25f.gridUnitsAsDp())
            .border(1.dp, colors.contentSecondary)
            .lightClickable(onClick = onClick)
            .padding(horizontal = 0.75f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp()),
    ) {
        BasicText(shown, style = LightThemeTokens.typography.paragraph.copy(color = colors.content, fontSize = 15.sp, lineHeight = 19.sp))
    }
}

private enum class Posting { Idle, Confirming, Sending }

private val MAIN_KINDS = PostKind.main.map { it.raw }
private val KINDS = MAIN_KINDS + listOf("reply", "bookmark", "like", "repost", "event", "review", "code")

private fun kindLabel(kind: String) = kind.replaceFirstChar { it.uppercase() }

@Composable
private fun CheckRow(text: String, on: Boolean, onClick: () -> Unit) = OptionRow((if (on) "✓ " else "    ") + text, onClick)

@Composable
private fun OptionRow(text: String, onClick: () -> Unit) {
    LightText(
        text, LightTextVariant.Copy, maxLines = 2, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.fillMaxWidth().lightClickable(onClick = onClick)
            .padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.75f.gridUnitsAsDp()),
    )
}
