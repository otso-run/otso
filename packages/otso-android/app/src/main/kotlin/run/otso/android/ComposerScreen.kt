package run.otso.android

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.CameraAlt
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.FormatBold
import androidx.compose.material.icons.outlined.FormatItalic
import androidx.compose.material.icons.outlined.FormatSize
import androidx.compose.material.icons.outlined.GraphicEq
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.LocationOff
import androidx.compose.material.icons.outlined.LocationOn
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import run.otso.core.Attachment
import run.otso.core.ContentFormat
import run.otso.core.Draft
import run.otso.core.Html
import run.otso.core.Iso8601
import run.otso.core.LinkContext
import run.otso.core.Payload
import run.otso.core.PostKind
import run.otso.core.PostLinks
import run.otso.core.SocialCounter
import run.otso.core.SocialDestination
import run.otso.core.SocialDefault
import run.otso.core.SyndicationTarget
import run.otso.core.WebUrl
import run.otso.core.WritingHelp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.coroutines.cancellation.CancellationException

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ComposerScreen(store: AppStore, initial: Draft, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val focusManager = LocalFocusManager.current
    var draft by remember { mutableStateOf(initial) }
    // A post just fetched for editing is only kept as a draft once it changes.
    var saved by remember { mutableStateOf(store.drafts.firstOrNull { it.id == initial.id } ?: if (initial.editURL != null) initial else null) }
    var sending by remember { mutableStateOf(false) }
    var finished by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    var importing by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    var link by remember { mutableStateOf<LinkContext?>(null) }
    var showDetails by remember { mutableStateOf(false) }
    var writingSocial by remember { mutableStateOf(false) }
    var recordingVoice by remember { mutableStateOf(false) }
    // Existing HTML opens as source, so formatting the editor can't show is kept.
    var htmlSource by remember { mutableStateOf(initial.editURL != null && initial.isHTML && saved == initial) }
    var describing by remember { mutableStateOf<Attachment?>(null) }
    var addingLink by remember { mutableStateOf(false) }
    var locating by remember { mutableStateOf(false) }
    var kindMenu by remember { mutableStateOf(false) }
    val rich = remember { RichTextController() }
    val content = remember { FocusRequester() }
    val target = remember { FocusRequester() }
    val offers = remember { Offers() }
    LaunchedEffect(Unit) { store.refreshFollows() }
    val links by produceState(PostLinks(emptyList()), store.library.posts) {
        val posts = store.library.posts
        // Asking for one builds the index here rather than at the first bracket.
        value = withContext(Dispatchers.Default) { PostLinks(posts).also { it.matching("", 1) } }
    }
    // Links and mentions are for words: not for code, or for HTML written by hand.
    val help = if (draft.kind == PostKind.CODE || draft.isHTML) null
    else remember(links, store.follows, draft.format) { WritingHelp(links, store.follows, draft.format == ContentFormat.MARKDOWN) }

    fun fail(message: String) { failure = message; haptics.performHapticFeedback(HapticFeedbackType.Reject) }
    fun update(next: Draft) { draft = next }
    // The draft as another device's change last left it. Showing that isn't an edit made here.
    var theirs by remember { mutableStateOf<Draft?>(null) }
    var typed by remember { mutableStateOf(false) }
    var unsaved by remember { mutableStateOf(false) }
    fun persist() {
        if (finished) return
        val edited = draft != theirs
        if (edited && draft != saved) typed = true
        saved = store.keep(draft, saved, edited)
        unsaved = saved != draft
    }

    LaunchedEffect(Unit) {
        if (store.startsVoiceNote) { store.startsVoiceNote = false; recordingVoice = true }
        else runCatching { if (draft.kind.hasTarget && draft.target.isEmpty()) target.requestFocus() else if (draft.kind.hasText) content.requestFocus() }
    }
    // With a drafts hub, every device with this draft open sees each change as it's typed.
    val live = remember(initial.id) { store.hub.connect(initial, current = { draft }, arrived = { theirs = it; draft = it }) }
    LaunchedEffect(draft) { delay(700); persist(); live?.saved(draft) }
    DisposableEffect(live) { onDispose { live?.close() } }
    // At most every 150 ms, but without waiting for a pause: a fast typist's words would otherwise arrive in lumps.
    LaunchedEffect(live) { snapshotFlow { draft }.conflate().collect { live?.edit(draft); delay(150) } }
    val latest by rememberUpdatedState(::persist)
    DisposableEffect(Unit) { onDispose { latest() } }
    LaunchedEffect(draft.target, draft.kind) {
        val url = if (draft.kind.hasTarget) WebUrl.parseOrNull(draft.target) else null
        if (url == null) { link = null; return@LaunchedEffect }
        delay(500)
        val found = runCatching { LinkContext.fetch(url) }.getOrNull() ?: return@LaunchedEffect
        link = found
        if (draft.kind == PostKind.BOOKMARK && draft.title.isEmpty()) draft = draft.copy(title = found.title)
    }

    fun close() {
        persist()
        if (typed && !unsaved && !draft.isBlank) toast(context, SAVED_TO_DRAFTS)
        onClose()
    }
    BackHandler(enabled = !sending) { close() }

    /** Asks first, since the button is easy to hit by accident and a post goes out right away. */
    fun review() {
        focusManager.clearFocus()
        try { Payload.validate(draft) } catch (e: Exception) { fail(e.message ?: "This post can’t be sent yet."); return }
        failure = null
        confirming = true
    }
    fun send() {
        confirming = false
        try { Payload.validate(draft) } catch (e: Exception) { fail(e.message ?: "This post can’t be sent yet."); return }
        failure = null
        sending = true
        scope.launch {
            try {
                store.publish(draft)
                finished = true
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                onClose()
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                store.drafts.firstOrNull { it.id == draft.id }?.let { draft = it; saved = it }
                fail(e.message ?: "Couldn’t send this post.")
            } finally { sending = false }
        }
    }

    // Photos, camera and location

    fun attach(attachment: Attachment?) {
        if (attachment == null) { fail("A photo couldn’t be read."); return }
        draft = draft.copy(attachments = draft.attachments + attachment)
        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
    }
    val pickPhotos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(10)) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        scope.launch {
            importing = true
            for (uri in uris) attach(Media.photo(context, uri))
            importing = false
        }
    }
    var cameraFile by remember { mutableStateOf<java.io.File?>(null) }
    val takePhoto = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        val file = cameraFile ?: return@rememberLauncherForActivityResult
        cameraFile = null
        if (!taken) { file.delete(); return@rememberLauncherForActivityResult }
        scope.launch {
            importing = true
            attach(Media.photo(context, android.net.Uri.fromFile(file), "camera"))
            file.delete()
            importing = false
        }
    }
    fun locate() {
        scope.launch {
            locating = true
            val found = Media.currentLocation(context)
            locating = false
            if (found == null) fail("Your location couldn’t be found.")
            else draft = draft.copy(location = "geo:${found.latitude},${found.longitude}")
        }
    }
    val askForLocation = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.values.any { it }) locate() else fail("Allow location access in Settings to add where you are.")
    }
    fun toggleLocation() {
        if (draft.location.isNotEmpty()) { draft = draft.copy(location = ""); return }
        val allowed = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (allowed) locate() else askForLocation.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
    }

    /** Adds a transcript after what is already written, as a paragraph of its own. */
    fun insertVoiceNote(text: String, audio: Attachment?) {
        var next = draft
        if (text.isNotEmpty()) {
            next = if (next.isHTML) next.copy(content = next.content + "<p>${Html.escape(text)}</p>")
            else next.content.trim().let { current -> next.copy(content = if (current.isEmpty()) text else "$current\n\n$text") }
        }
        if (audio != null && next.editURL == null) next = next.copy(attachments = next.attachments + audio)
        draft = next
    }

    val formattable = draft.kind == PostKind.ARTICLE && (if (draft.isHTML) !htmlSource else draft.format == ContentFormat.MARKDOWN)
    val showsSyndication = draft.editURL == null && store.config.targets.isNotEmpty() && (draft.visibility.isEmpty() || draft.visibility == "public")
    val socialDestinations = SocialDestination.chosen(draft.syndication, store.config.targets)
    val socialCounter = SocialCounter(store.config.thread, SocialDefault.link(draft, store.config.thread, store.account?.me))
    @Composable fun socialSummary() = SocialSummary(draft, socialDestinations, socialCounter,
        onEdit = if (store.config.thread == null) null else ({ focusManager.clearFocus(); writingSocial = true }))
    val sendTitle = if (draft.editURL != null) "Update" else if (draft.remoteDraft) "Save Draft" else "Post"

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = {
                    IconButton(onClick = ::close, enabled = !sending, modifier = Modifier.testTag("close")) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") }
                },
                title = {
                    Box {
                        Column(Modifier.clip(RoundedCornerShape(12.dp)).clickable(enabled = draft.editURL == null && !sending) { kindMenu = true }.padding(horizontal = 8.dp, vertical = 4.dp)) {
                            Text(
                                if (draft.isBlank) "New ${draft.kind.title}" else draft.displayTitle.lineSequence().first(),
                                style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag("composer.heading"),
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                val quiet = MaterialTheme.colorScheme.onSurfaceVariant
                                Text(draft.kind.title, style = MaterialTheme.typography.bodySmall, color = quiet)
                                if (draft.editURL == null) Icon(Icons.Outlined.ArrowDropDown, "Post Type", Modifier.size(16.dp), tint = quiet)
                                // Steady rather than "Saving…" with every word, which would flicker on e-ink.
                                Text(
                                    " · " + if (unsaved) "Not saved" else if (draft.isBlank || draft == initial && draft.editURL != null) "Autosaves" else "Autosaved",
                                    style = MaterialTheme.typography.bodySmall, color = if (unsaved) MaterialTheme.colorScheme.error else quiet,
                                    maxLines = 1, modifier = Modifier.testTag("composer.saved"),
                                )
                            }
                        }
                        DropdownMenu(expanded = kindMenu, onDismissRequest = { kindMenu = false }) {
                            KindMenuItems(store.preferences, draft.kind, onPick = { kind ->
                                kindMenu = false
                                if (kind != draft.kind) { draft = draft.prepared(kind, store.preferences); haptics.performHapticFeedback(HapticFeedbackType.SegmentTick) }
                            })
                        }
                    }
                },
                actions = {
                    // Quieter than a filled button, and it only opens the question whether to post.
                    TextButton(
                        onClick = ::review, enabled = !draft.isBlank && !sending && !importing,
                        modifier = Modifier.padding(end = 8.dp).testTag("publish"),
                    ) {
                        if (sending) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        else Text("$sendTitle…", fontWeight = FontWeight.SemiBold)
                    }
                },
            )
        },
        bottomBar = {
            Column(Modifier.navigationBarsPadding().imePadding()) {
                OffersList(offers, Modifier.padding(horizontal = 16.dp).widthIn(max = 700.dp))
                ActionBar(
                    draft, formattable, locating, enabled = !sending,
                    onBold = rich::bold, onItalic = rich::italic, onHeading = rich::heading, onLink = { addingLink = true },
                    onVoice = { focusManager.clearFocus(); recordingVoice = true },
                    onPhotos = { pickPhotos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                    onCamera = if (context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) ({
                        val (file, uri) = Media.cameraFile(context)
                        cameraFile = file
                        takePhoto.launch(uri)
                    }) else null,
                    onLocation = ::toggleLocation,
                    onDetails = { showDetails = true },
                )
            }
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            when {
                draft.kind.isStructured -> LazyColumn(Modifier.fillMaxSize()) {
                    failure?.let { message -> item { FailureBanner(message, Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) { failure = null } } }
                    structuredFields(draft, store.preferences.weightUnit, ::update)
                    if (showsSyndication) item {
                        Group("Syndication") {
                            store.config.targets.forEachIndexed { index, item ->
                                if (index > 0) RowDivider()
                                SwitchRow(item.name, item.uid in draft.syndication) { draft = draft.syndicating(item, it) }
                            }
                            if (socialDestinations.isNotEmpty()) { RowDivider(); Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) { socialSummary() } }
                        }
                    }
                }
                draft.kind == PostKind.ARTICLE || draft.kind == PostKind.CODE -> Column(Modifier.fillMaxSize()) {
                    failure?.let { FailureBanner(it, Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) { failure = null } }
                    PlainField(draft.title, { draft = draft.copy(title = it) }, if (draft.kind == PostKind.CODE) "Filename" else "Title",
                        Modifier.fillMaxWidth().padding(horizontal = 4.dp).testTag("composer.title"), singleLine = false,
                        words = draft.kind != PostKind.CODE, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold))
                    if (draft.kind == PostKind.CODE) {
                        PlainField(draft.field("language"), { draft = draft.withField("language", it) }, "Language", Modifier.fillMaxWidth().padding(horizontal = 4.dp), words = false,
                            style = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurfaceVariant))
                    }
                    Box(Modifier.weight(1f).fillMaxWidth()) {
                        when {
                            draft.kind == PostKind.ARTICLE && draft.isHTML && !htmlSource ->
                                RichEditor(draft.content, { draft = draft.copy(content = it) }, rich)
                            draft.kind == PostKind.ARTICLE && draft.format == ContentFormat.MARKDOWN ->
                                MarkdownEditor(draft.content, { draft = draft.copy(content = it) }, rich,
                                    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).focusRequester(content),
                                    others = live?.others.orEmpty(), onCaret = { live?.moved(it) }, help = help, offers = offers)
                            // It scrolls in its box rather than inside itself, so other devices' cursors stay on their text.
                            else -> BodyField(
                                draft.content, { draft = draft.copy(content = it) }, if (draft.kind == PostKind.CODE) "Code" else "Write",
                                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 4.dp).focusRequester(content).testTag("composer.content"),
                                words = false,
                                style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                                others = live?.others.orEmpty(), onCaret = { live?.moved(it) }, help = help, offers = offers,
                            )
                        }
                    }
                    PhotoStrip(draft, importing, Modifier.padding(horizontal = 20.dp, vertical = 8.dp), onDescribe = { describing = it }) { gone ->
                        draft = draft.copy(attachments = draft.attachments.filter { it.id != gone.id })
                    }
                }
                else -> Column(
                    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 16.dp).widthIn(max = 700.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    AnimatedVisibility(failure != null) { failure?.let { FailureBanner(it) { failure = null } } }
                    if (draft.kind.hasTarget) TargetField(draft, link, target) { draft = draft.copy(target = it) }
                    if (draft.kind == PostKind.BOOKMARK) {
                        PlainField(draft.title, { draft = draft.copy(title = it) }, "Title", Modifier.fillMaxWidth(), singleLine = false,
                            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold))
                    }
                    if (draft.kind.hasText) {
                        BodyField(draft.content, { draft = draft.copy(content = it) }, draft.kind.prompt,
                            Modifier.fillMaxWidth().heightIn(min = 120.dp).focusRequester(content).testTag("composer.content"), minLines = 3,
                            others = live?.others.orEmpty(), onCaret = { live?.moved(it) }, help = help, offers = offers)
                    }
                    PhotoStrip(draft, importing, onDescribe = { describing = it }) { gone -> draft = draft.copy(attachments = draft.attachments.filter { it.id != gone.id }) }
                    Chips(summary(draft)) { showDetails = true }
                    if (showsSyndication) {
                        SyndicationChips(store.config.targets, draft) { item, on ->
                            draft = draft.syndicating(item, on)
                            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        }
                        AnimatedVisibility(socialDestinations.isNotEmpty(), enter = fadeIn(), exit = fadeOut()) { socialSummary() }
                    }
                }
            }
        }
    }

    if (confirming) PostDialog(draft, sendTitle, store.account?.host, if (showsSyndication) store.config.targets else emptyList(), onDismiss = { confirming = false }, onSend = ::send)
    if (writingSocial) SocialCopySheet(draft, socialDestinations, socialCounter, store.follows, onDismiss = { writingSocial = false }) { copy ->
        draft = draft.copy(socialCopy = copy)
        writingSocial = false
    }
    if (showDetails) DetailsSheet(store, draft, htmlSource, { htmlSource = it }, ::update) { showDetails = false }
    if (recordingVoice) VoiceNoteSheet(attachRecording = draft.editURL == null, onDismiss = { recordingVoice = false }) { text, audio ->
        recordingVoice = false
        insertVoiceNote(text, audio)
    }
    describing?.let { attachment ->
        TextDialog("Description", attachment.alt, label = "Describe this photo", onDismiss = { describing = null }) { alt ->
            draft = draft.copy(attachments = draft.attachments.map { if (it.id == attachment.id) it.copy(alt = alt) else it })
            describing = null
        }
    }
    if (addingLink) UrlDialog("Link", "Add", onDismiss = { addingLink = false }) { value ->
        addingLink = false
        runCatching { WebUrl.site(value) }.getOrNull()?.let(rich::link)
    }
}

/** The last step before a post goes out: what it is and where it goes. */
@Composable
fun PostDialog(draft: Draft, action: String, host: String?, targets: List<SyndicationTarget>, onDismiss: () -> Unit, onSend: () -> Unit) {
    val site = host ?: "your site"
    val also = targets.filter { it.uid in draft.syndication }.map { it.name }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (draft.editURL != null) "Update this post on $site?" else if (draft.remoteDraft) "Save this draft on $site?" else "Post to $site?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(draft.displayTitle, style = MaterialTheme.typography.titleMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
                val details = listOfNotNull(draft.kind.title, draft.visibility.takeIf { it.isNotEmpty() }?.capitalizedWords()) +
                    (if (also.isEmpty() || draft.remoteDraft) emptyList() else listOf("also to " + also.joinToString(", ")))
                Text(details.joinToString(" · "), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        confirmButton = { Button(onClick = onSend, modifier = Modifier.testTag("publish.confirm")) { Text(action) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Keep Editing") } },
    )
}

private fun Draft.syndicating(target: SyndicationTarget, on: Boolean): Draft =
    copy(syndication = syndication.filter { it != target.uid } + if (on) listOf(target.uid) else emptyList())

private data class Chip(val icon: ImageVector, val text: String)

/** What has been set in Details, at a glance. */
private fun summary(draft: Draft): List<Chip> = buildList {
    if (draft.location.isNotEmpty()) add(Chip(Icons.Outlined.LocationOn, if (draft.location.startsWith("geo:")) "Current Location" else draft.location))
    for (tag in draft.tagList) add(Chip(Icons.Outlined.Tag, tag))
    Iso8601.parse(draft.published)?.let { add(Chip(Icons.Outlined.CalendarMonth, mediumDateTime(it))) }
    if (draft.remoteDraft) add(Chip(Icons.Outlined.Description, "Draft"))
    draft.field("rsvp").takeIf { it.isNotEmpty() }?.let { add(Chip(Icons.Outlined.CheckCircle, "RSVP ${it.capitalizedWords()}")) }
    if (draft.visibility.isNotEmpty() && draft.visibility != "public") add(Chip(Icons.Outlined.VisibilityOff, draft.visibility.capitalizedWords()))
}

@Composable
private fun FailureBanner(message: String, modifier: Modifier = Modifier, onDismiss: () -> Unit) {
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.errorContainer).clickable(onClick = onDismiss).padding(12.dp).testTag("composer.error"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(Icons.Outlined.ErrorOutline, null, tint = MaterialTheme.colorScheme.onErrorContainer)
        Text(message, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onErrorContainer)
    }
}

@Composable
private fun TargetField(draft: Draft, link: LinkContext?, focus: FocusRequester, onChange: (String) -> Unit) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh).heightIn(min = 52.dp).padding(start = 14.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(draft.kind.icon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            PlainField(draft.target, onChange, "URL", Modifier.weight(1f).focusRequester(focus).testTag("composer.target"), keyboard = KeyboardType.Uri)
            AnimatedVisibility(draft.target.isEmpty(), enter = fadeIn() + scaleIn(), exit = fadeOut() + scaleOut()) {
                IconButton(onClick = {
                    scope.launch {
                        val text = clipboard.getClipEntry()?.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
                        if (!text.isNullOrBlank()) onChange(text.trim())
                    }
                }) { Icon(Icons.Outlined.ContentPaste, "Paste") }
            }
        }
        AnimatedVisibility(link != null, enter = fadeIn() + scaleIn(initialScale = 0.97f), exit = fadeOut()) {
            link?.let {
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceContainer).padding(12.dp)) {
                    Text(it.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (it.description.isNotEmpty()) Text(it.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable
private fun PhotoStrip(draft: Draft, importing: Boolean, modifier: Modifier = Modifier, onDescribe: (Attachment) -> Unit, onRemove: (Attachment) -> Unit) {
    if (draft.attachments.isEmpty() && !importing) return
    Row(modifier.horizontalScroll(rememberScrollState()).animateContentSize(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        for (attachment in draft.attachments) {
            if (attachment.isAudio) AudioTile { onRemove(attachment) }
            else PhotoTile(attachment, { onDescribe(attachment) }) { onRemove(attachment) }
        }
        if (importing) Box(Modifier.size(96.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
    }
}

@Composable
private fun PhotoTile(attachment: Attachment, onDescribe: () -> Unit, onRemove: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Box(Modifier.size(96.dp)) {
        PhotoView(Thumbnail.of(attachment), Modifier.fillMaxSize().clickable { menu = true }, corner = 14)
        if (attachment.alt.isNotEmpty()) {
            Text("ALT", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.inverseOnSurface,
                modifier = Modifier.align(Alignment.BottomStart).padding(6.dp).clip(RoundedCornerShape(4.dp)).background(MaterialTheme.colorScheme.inverseSurface.copy(alpha = 0.7f)).padding(horizontal = 4.dp))
        }
        Surface(onClick = onRemove, shape = CircleShape, color = MaterialTheme.colorScheme.inverseSurface.copy(alpha = 0.7f), modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(24.dp)) {
            Icon(Icons.Outlined.Close, "Remove Photo", tint = MaterialTheme.colorScheme.inverseOnSurface, modifier = Modifier.padding(4.dp))
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            DropdownMenuItem(text = { Text("Description") }, onClick = { menu = false; onDescribe() })
            DropdownMenuItem(text = { Text("Remove", color = MaterialTheme.colorScheme.error) }, onClick = { menu = false; onRemove() })
        }
    }
}

@Composable
private fun AudioTile(onRemove: () -> Unit) {
    Box(Modifier.size(96.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.secondaryContainer), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(Icons.Outlined.GraphicEq, null, tint = MaterialTheme.colorScheme.onSecondaryContainer)
            Text("Recording", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSecondaryContainer)
        }
        Surface(onClick = onRemove, shape = CircleShape, color = MaterialTheme.colorScheme.inverseSurface.copy(alpha = 0.7f), modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(24.dp)) {
            Icon(Icons.Outlined.Close, "Remove Recording", tint = MaterialTheme.colorScheme.inverseOnSurface, modifier = Modifier.padding(4.dp))
        }
    }
}

@Composable
private fun Chips(items: List<Chip>, onClick: () -> Unit) {
    if (items.isEmpty()) return
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (item in items) {
            Row(
                Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.surfaceContainerHigh).clickable(onClick = onClick).padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Icon(item.icon, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(item.text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
        }
    }
}

@Composable
private fun SyndicationChips(targets: List<SyndicationTarget>, draft: Draft, onToggle: (SyndicationTarget, Boolean) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (target in targets) {
            val on = target.uid in draft.syndication
            FilterChip(
                selected = on, onClick = { onToggle(target, !on) }, label = { Text(target.name) },
                leadingIcon = { Icon(if (on) Icons.Outlined.Check else Icons.Outlined.Add, null, Modifier.size(FilterChipDefaults.IconSize)) },
            )
        }
    }
}

@Composable
private fun ActionBar(
    draft: Draft, formattable: Boolean, locating: Boolean, enabled: Boolean,
    onBold: () -> Unit, onItalic: () -> Unit, onHeading: () -> Unit, onLink: () -> Unit, onVoice: () -> Unit,
    onPhotos: () -> Unit, onCamera: (() -> Unit)?, onLocation: () -> Unit, onDetails: () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(28.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, tonalElevation = 3.dp, shadowElevation = 2.dp,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Row(Modifier.padding(horizontal = 4.dp).animateContentSize()) {
            @Composable fun bar(label: String, icon: ImageVector, tag: String? = null, action: () -> Unit) =
                IconButton(onClick = action, enabled = enabled, modifier = if (tag != null) Modifier.testTag(tag) else Modifier) { Icon(icon, label) }
            if (formattable) {
                bar("Bold", Icons.Outlined.FormatBold, action = onBold)
                bar("Italic", Icons.Outlined.FormatItalic, action = onItalic)
                bar("Heading", Icons.Outlined.FormatSize, action = onHeading)
                bar("Link", Icons.Outlined.Link, action = onLink)
            }
            if (draft.kind.takesVoice) bar("Voice Note", Icons.Outlined.Mic, "voice", onVoice)
            if (draft.kind.takesPhotos && draft.editURL == null) {
                bar("Photo Library", Icons.Outlined.PhotoLibrary, action = onPhotos)
                onCamera?.let { bar("Take Photo", Icons.Outlined.CameraAlt, action = it) }
            }
            if (draft.kind.takesLocation && draft.editURL == null) {
                IconButton(onClick = onLocation, enabled = enabled && !locating) {
                    if (locating) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    else Icon(if (draft.location.isEmpty()) Icons.Outlined.LocationOn else Icons.Outlined.LocationOff,
                        if (draft.location.isEmpty()) "Add Location" else "Remove Location",
                        tint = if (draft.location.isEmpty()) androidx.compose.ui.graphics.Color.Unspecified else MaterialTheme.colorScheme.primary)
                }
            }
            bar("Details", Icons.Outlined.MoreHoriz, "details", onDetails)
        }
    }
}

