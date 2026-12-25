package run.otso.android

import android.content.ClipData
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.DragHandle
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Sell
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.SortByAlpha
import androidx.compose.material.icons.outlined.VerticalAlignTop
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.InputChip
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import coil.compose.AsyncImage
import run.otso.core.Draft
import run.otso.core.DraftOrder
import run.otso.core.DraftSort
import run.otso.core.Post
import run.otso.core.Tags
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(store: AppStore, openSettings: () -> Unit, openArchive: (() -> Unit)? = null) {
    var search by rememberSaveable { mutableStateOf("") }
    var searching by rememberSaveable { mutableStateOf(false) }
    var askingForUrl by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf<Post?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scroll = TopAppBarDefaults.enterAlwaysScrollBehavior()

    val list = rememberLazyListState()
    // While a draft is dragged by its handle: which one, how far it is from its place now, and the order so far.
    var dragged by remember { mutableStateOf<String?>(null) }
    var shift by remember { mutableFloatStateOf(0f) }
    var moving by remember { mutableStateOf<List<String>?>(null) }
    // The tags picked to filter by; one that no draft has any more is let go.
    var pickedTags by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val draftTags = remember(store.drafts) { Tags.used(emptyList(), store.drafts) }
    val filter = remember(store.drafts, pickedTags) { Tags.active(pickedTags.toSet(), draftTags) }
    var tagging by remember { mutableStateOf<Draft?>(null) }
    val arranged = remember(store.drafts, store.draftSort) { DraftOrder.arrange(store.drafts, store.draftSort) }
    val matching = arranged.filter { (search.isEmpty() || it.displayTitle.contains(search, ignoreCase = true)) && Tags.matches(it.tagList, filter) }
    val drafts = moving?.let { ids -> val byId = store.drafts.associateBy { it.id }; ids.mapNotNull(byId::get) } ?: matching
    // The gesture below outlives the row it began on, so it reads the list as it is now.
    val shown by rememberUpdatedState(matching)
    fun lift(id: String) {
        dragged = id; shift = 0f; moving = shown.map { it.id }
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
    }
    // Past half of the next row, the dragged draft takes that row's place.
    fun drag(by: Float) {
        val id = dragged ?: return
        val ids = moving?.toMutableList() ?: return
        shift += by
        val at = ids.indexOf(id)
        val next = if (shift > 0) at + 1 else at - 1
        val neighbor = ids.getOrNull(next) ?: return
        val height = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == "draft-$neighbor" }?.size ?: return
        if (kotlin.math.abs(shift) < height / 2f) return
        ids.removeAt(at); ids.add(next, id)
        shift -= if (next > at) height else -height
        // The list follows its first visible row by key, so it would scroll away when that row is the one moved.
        list.requestScrollToItem(list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)
        moving = ids
    }
    fun drop() {
        val id = dragged
        val ids = moving
        if (id != null && ids != null && ids != shown.map { it.id }) {
            val at = ids.indexOf(id)
            store.moveDraft(id, above = ids.getOrNull(at - 1), below = ids.getOrNull(at + 1))
        }
        dragged = null; moving = null; shift = 0f
    }

    val hidden = store.preferences.hiddenKinds.toSet()
    // Drafts saved on the site come with its posts, and stay when only drafts are listed.
    val posts = store.library.search(search).filter { it.kind !in hidden && (!store.draftsOnly || it.isDraft && Tags.matches(it.categories, filter)) }
    // How far the posts have synced has no place among drafts.
    val syncProgress = store.syncProgress.takeIf { !store.draftsOnly }

    fun openOnWeb(post: Post) = context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(post.url)))
    /** Editable posts open in the composer. Others open on the site. */
    fun open(post: Post) = if (post.kind.isEditable) store.edit(post) else openOnWeb(post)

    fun show(draftsOnly: Boolean) {
        if (draftsOnly == store.draftsOnly) return
        store.showDraftsOnly(draftsOnly)
        list.requestScrollToItem(0)
    }

    LaunchedEffect(store.sent) { if (store.sent > 0) haptics.performHapticFeedback(HapticFeedbackType.Confirm) }

    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = {
            Column {
                TopAppBar(
                    title = {
                        if (searching) {
                            TextField(
                                value = search, onValueChange = { search = it }, singleLine = true, placeholder = { Text("Search") },
                                colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent, unfocusedContainerColor = Color.Transparent,
                                    focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        } else Column {
                            ViewTitle(store.account?.host ?: "Posts", store.draftsOnly, ::show)
                            syncProgress?.let { Text(syncText(it), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                    },
                    actions = {
                        if (searching) IconButton(onClick = { searching = false; search = "" }) { Icon(Icons.Outlined.Close, "Close Search") }
                        else IconButton(onClick = { searching = true }) { Icon(Icons.Outlined.Search, "Search") }
                        openArchive?.let { IconButton(onClick = it, modifier = Modifier.testTag("archive")) { Icon(Icons.Outlined.Inventory2, "Archive") } }
                        IconButton(onClick = openSettings, modifier = Modifier.testTag("settings")) { Icon(Icons.Outlined.Settings, "Settings") }
                    },
                    scrollBehavior = scroll,
                )
                syncProgress?.let { progress ->
                    if (progress.fraction != null) LinearProgressIndicator(progress = { progress.fraction.toFloat() }, modifier = Modifier.fillMaxWidth())
                    else if (progress.count > 0) LinearProgressIndicator(Modifier.fillMaxWidth())
                }
            }
        },
        floatingActionButton = { ComposeButton(store, onEditPost = { askingForUrl = true }) },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = { scope.launch { refreshing = true; store.reloadDrafts(); store.refresh(asking = !store.draftsOnly); refreshing = false } },
            modifier = Modifier.padding(padding).fillMaxSize(),
        ) {
            LazyColumn(Modifier.fillMaxSize(), state = list) {
                if (drafts.isNotEmpty() || filter.isNotEmpty()) {
                    item(key = "drafts-header") { DraftsHeader(store) }
                    if (draftTags.isNotEmpty()) item(key = "drafts-tags") {
                        TagFilter(draftTags, filter) { tag -> pickedTags = if (tag in filter) (filter - tag).toList() else (filter + tag).toList() }
                    }
                    if (drafts.isEmpty()) item(key = "drafts-none") {
                        Text("No drafts match these tags.", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
                    }
                    items(drafts, key = { "draft-" + it.id }) { draft ->
                        val lifted = dragged == draft.id
                        DraftRow(
                            draft, onOpen = { store.open(draft) }, onDelete = { store.remove(draft) },
                            onMoveToTop = { store.moveDraftToTop(draft.id) }, onTags = { tagging = draft },
                            handle = if (store.draftSort != DraftSort.CUSTOM) null else Modifier.pointerInput(draft.id) {
                                detectDragGestures(
                                    onDragStart = { lift(draft.id) },
                                    onDrag = { change, amount -> change.consume(); drag(amount.y) },
                                    onDragEnd = { drop() },
                                    onDragCancel = { drop() },
                                )
                            },
                            // An outline rather than a shadow, so the lifted draft also stands out on e-ink.
                            modifier = if (lifted) Modifier.zIndex(1f).graphicsLayer { translationY = shift }.border(1.dp, MaterialTheme.colorScheme.outline)
                                else Modifier.animateItem(),
                        )
                    }
                }
                if (posts.isNotEmpty()) {
                    item(key = "posts-header") { SectionHeader(if (store.draftsOnly) "On Your Site" else "Posts") }
                    items(posts, key = { "post-" + it.id }) { post ->
                        LaunchedEffect(post.id) { store.describe(post) }
                        PostRow(
                            post, loading = store.opening == post.id, modifier = Modifier.animateItem(),
                            onOpen = { open(post) }, onEdit = { store.edit(post) }, onWeb = { openOnWeb(post) }, onDelete = { deleting = post },
                        )
                    }
                }
                item { Spacer(Modifier.height(96.dp)) }
            }
            EmptyState(store, drafts.isEmpty() && filter.isEmpty() && posts.isEmpty(), search)
        }
    }

    if (store.askingToSync) {
        AlertDialog(
            onDismissRequest = { store.askingToSync = false },
            title = { Text("Sync Your Posts?") },
            text = { Text("Keep a copy on this device to browse, search and edit your posts.") },
            confirmButton = { TextButton(onClick = { store.askingToSync = false; store.setSync(true) }) { Text("Sync") } },
            dismissButton = { TextButton(onClick = { store.askingToSync = false; if (store.syncEnabled == null) store.setSync(false) }) { Text("Not Now") } },
        )
    }
    deleting?.let { post ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text("Delete Post") },
            text = { Text(post.displayTitle, maxLines = 4, overflow = TextOverflow.Ellipsis) },
            confirmButton = { TextButton(onClick = { deleting = null; store.delete(post) }) { Text("Delete", color = MaterialTheme.colorScheme.error) } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Cancel") } },
        )
    }
    tagging?.let { draft ->
        LaunchedEffect(Unit) { store.refreshTags() }
        TagsDialog(draft, known = remember(store.drafts, store.library, store.siteTags) { store.knownTags() }, onDismiss = { tagging = null }) { tags ->
            tagging = null
            store.setTags(draft.id, tags)
        }
    }
    if (askingForUrl) UrlDialog("Edit Post", "Edit", onDismiss = { askingForUrl = false }) { askingForUrl = false; store.edit(it) }
}

private fun syncText(progress: AppStore.SyncProgress): String = when {
    progress.fraction != null -> "Syncing ${(progress.fraction * 100).toInt()}%"
    progress.count == 0 -> "Syncing"
    else -> "Syncing ${progress.count} Posts"
}

@Composable
private fun EmptyState(store: AppStore, empty: Boolean, search: String) {
    if (!empty) return
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        when {
            store.draftsOnly && store.drafts.isEmpty() && store.library.posts.none { it.isDraft } -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.EditNote, null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                Text("No Drafts", style = MaterialTheme.typography.titleLarge)
            }
            store.drafts.isEmpty() && store.library.posts.isEmpty() && store.syncing -> CircularProgressIndicator()
            store.drafts.isEmpty() && store.library.posts.isEmpty() -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.EditNote, null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                Text("No Posts", style = MaterialTheme.typography.titleLarge)
                if (store.syncEnabled != true) {
                    Text("Sync to browse, search and edit your posts here.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(onClick = { store.setSync(true) }) { Text("Sync Posts") }
                }
            }
            else -> Text("No results for “$search”", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
fun SectionHeader(title: String) {
    Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 16.dp, top = 20.dp, bottom = 4.dp))
}

private val DraftSort.icon get() = when (this) {
    DraftSort.UPDATED -> Icons.Outlined.Schedule
    DraftSort.ALPHABETICAL -> Icons.Outlined.SortByAlpha
    DraftSort.CUSTOM -> Icons.Outlined.DragHandle
}

/** The home screen's title, which opens a menu to list drafts and posts or only drafts. */
@Composable
private fun ViewTitle(site: String, draftsOnly: Boolean, onPick: (Boolean) -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = "Choose What to List") { menu = true }.testTag("home-view"),
            verticalAlignment = Alignment.CenterVertically) {
            Text(if (draftsOnly) "Drafts" else site, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            Icon(Icons.Outlined.ArrowDropDown, null)
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            for ((only, title) in listOf(false to "Drafts and Posts", true to "Drafts Only")) {
                DropdownMenuItem(
                    text = { Text(title) },
                    trailingIcon = if (only == draftsOnly) ({ Icon(Icons.Outlined.Check, "Selected") }) else null,
                    onClick = { menu = false; onPick(only) },
                )
            }
        }
    }
}

/** The Drafts heading, with the order the drafts are in and a menu to change it. When only drafts are listed, the title says so already. */
@Composable
private fun DraftsHeader(store: AppStore) {
    var menu by remember { mutableStateOf(false) }
    val current = store.draftSort
    Row(Modifier.fillMaxWidth().padding(end = 8.dp), horizontalArrangement = if (store.draftsOnly) Arrangement.End else Arrangement.SpaceBetween) {
        if (!store.draftsOnly) Box(Modifier.alignByBaseline()) { SectionHeader("Drafts") }
        Box(Modifier.alignByBaseline()) {
            TextButton(onClick = { menu = true }, modifier = Modifier.testTag("sort-drafts")) {
                Icon(current.icon, "Sort Drafts", Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(current.title)
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                for (sort in DraftSort.entries) {
                    DropdownMenuItem(
                        text = { Text(sort.title) }, leadingIcon = { Icon(sort.icon, null) },
                        trailingIcon = if (sort == current) ({ Icon(Icons.Outlined.Check, "Selected") }) else null,
                        onClick = { menu = false; store.sortDrafts(sort) },
                    )
                }
            }
        }
    }
}

/** The tags drafts have, most used first. Tap some to list only the drafts with all of them. */
@Composable
private fun TagFilter(tags: List<String>, picked: Set<String>, onTap: (String) -> Unit) {
    LazyRow(Modifier.fillMaxWidth().testTag("filter-drafts"), contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items(tags, key = { it.lowercase() }) { tag ->
            val on = picked.any { it.equals(tag, ignoreCase = true) }
            FilterChip(selected = on, onClick = { onTap(picked.firstOrNull { it.equals(tag, ignoreCase = true) } ?: tag) }, label = { Text(tag) },
                leadingIcon = if (on) ({ Icon(Icons.Outlined.Check, null, Modifier.size(18.dp)) }) else null)
        }
    }
}

/** A draft's tags: tap one to take it off, tap a suggestion or type to add one. [known] are the tags used elsewhere. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TagsDialog(draft: Draft, known: List<String>, onDismiss: () -> Unit, onDone: (String) -> Unit) {
    var tags by remember { mutableStateOf(draft.tags) }
    var input by remember { mutableStateOf("") }
    val list = remember(tags) { draft.copy(tags = tags).tagList }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Tags") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(draft.displayTitle, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (list.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (tag in list) InputChip(selected = true, onClick = { tags = Tags.remove(tags, tag) }, label = { Text(tag) },
                        trailingIcon = { Icon(Icons.Outlined.Close, "Remove $tag", Modifier.size(16.dp)) })
                }
                OutlinedTextField(
                    input, { value -> if (value.endsWith(",")) { tags = Tags.add(tags, value); input = "" } else input = value },
                    singleLine = true, label = { Text("Add Tag") }, modifier = Modifier.fillMaxWidth().testTag("draft-tags"),
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { tags = Tags.add(tags, input); input = "" }),
                )
                val suggestions = Tags.suggestions(input, tags, emptyList(), known)
                if (suggestions.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (tag in suggestions) SuggestionChip(onClick = { tags = Tags.add(tags, tag); input = "" }, label = { Text(tag) })
                }
            }
        },
        // A tag still in the field counts too.
        confirmButton = { TextButton(onClick = { onDone(Tags.add(tags, input)) }) { Text("Done") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/** Tap for the first post type. Touch and hold for every other kind of post. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ComposeButton(store: AppStore, onEditPost: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val haptics = LocalHapticFeedback.current
    Box {
        FloatingActionButton(onClick = {}, modifier = Modifier.testTag("compose")) {
            Box(
                Modifier.size(56.dp).combinedClickable(
                    onClick = { store.compose(store.preferences.visibleKinds.firstOrNull() ?: run.otso.core.PostKind.NOTE) },
                    onLongClick = { haptics.performHapticFeedback(HapticFeedbackType.LongPress); menu = true },
                    onClickLabel = "New Post", onLongClickLabel = "Choose Post Type",
                ),
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Outlined.Edit, "New Post") }
        }
        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            for (kind in store.preferences.visibleKinds) {
                DropdownMenuItem(text = { Text(kind.title) }, leadingIcon = { Icon(kind.icon, null) }, onClick = { menu = false; store.compose(kind) })
            }
            HorizontalDivider()
            DropdownMenuItem(text = { Text("Voice Note") }, leadingIcon = { Icon(Icons.Outlined.Mic, null) }, onClick = { menu = false; store.composeVoiceNote() })
            DropdownMenuItem(text = { Text("Edit Post…") }, leadingIcon = { Icon(Icons.Outlined.Edit, null) }, onClick = { menu = false; onEditPost() })
        }
    }
}

/** [handle] takes the drags that move the draft, or is null when drafts aren't in the person's own order. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DraftRow(draft: Draft, onOpen: () -> Unit, onDelete: () -> Unit, onMoveToTop: () -> Unit, onTags: () -> Unit, handle: Modifier?, modifier: Modifier = Modifier) {
    val dismiss = rememberSwipeToDismissBoxState(confirmValueChange = { if (it == SwipeToDismissBoxValue.EndToStart) { onDelete(); true } else false })
    var menu by remember { mutableStateOf(false) }
    SwipeToDismissBox(dismiss, enableDismissFromStartToEnd = false, backgroundContent = { DeleteBackground() }, modifier = modifier) {
        Box {
            Row(Modifier.background(MaterialTheme.colorScheme.surface), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    Row(draft.kind.icon, draft.displayTitle, (listOf(relative(draft.modified)) + draft.tagList.map { "#$it" }).joinToString(" "), null,
                        photo = draft.attachments.firstOrNull { !it.isAudio }?.let { Thumbnail.of(it) }, loading = false,
                        onClick = onOpen, onLongClick = { menu = true })
                }
                // Beside the row, not in it, so holding the handle doesn't open the row's menu.
                handle?.let {
                    Box(it.size(56.dp), contentAlignment = Alignment.Center) {
                        Icon(Icons.Outlined.DragHandle, "Drag to Move", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("Move to Top") }, leadingIcon = { Icon(Icons.Outlined.VerticalAlignTop, null) }, onClick = { menu = false; onMoveToTop() })
                DropdownMenuItem(text = { Text("Tags…") }, leadingIcon = { Icon(Icons.Outlined.Sell, null) }, onClick = { menu = false; onTags() })
                DropdownMenuItem(text = { Text("Delete") }, leadingIcon = { Icon(Icons.Outlined.Delete, null) }, onClick = { menu = false; onDelete() })
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PostRow(post: Post, loading: Boolean, onOpen: () -> Unit, onEdit: () -> Unit, onWeb: () -> Unit, onDelete: () -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    val dismiss = rememberSwipeToDismissBoxState(confirmValueChange = { value ->
        when (value) {
            SwipeToDismissBoxValue.EndToStart -> onDelete()
            SwipeToDismissBoxValue.StartToEnd -> if (post.kind.isEditable) onEdit() else onWeb()
            else -> {}
        }
        false
    })
    val status = if (post.isDraft) "Draft" else post.citeName?.takeIf { it != post.displayTitle && !post.displayTitle.startsWith(it) }
    SwipeToDismissBox(dismiss, backgroundContent = {
        if (dismiss.dismissDirection == SwipeToDismissBoxValue.StartToEnd) EditBackground(post.kind.isEditable) else DeleteBackground()
    }, modifier = modifier) {
        Box {
            Row(post.kind.icon, post.displayTitle, post.published?.let(::relative), status,
                photo = post.photo?.let { Thumbnail.Remote(it) }, loading = loading, onClick = onOpen, onLongClick = { menu = true })
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                if (post.kind.isEditable) DropdownMenuItem(text = { Text("Edit") }, leadingIcon = { Icon(Icons.Outlined.Edit, null) }, onClick = { menu = false; onEdit() })
                DropdownMenuItem(text = { Text("See on Web") }, leadingIcon = { Icon(Icons.Outlined.Public, null) }, onClick = { menu = false; onWeb() })
                DropdownMenuItem(text = { Text("Share") }, leadingIcon = { Icon(Icons.Outlined.Share, null) }, onClick = {
                    menu = false
                    context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, post.url), null))
                })
                DropdownMenuItem(text = { Text("Copy Link") }, leadingIcon = { Icon(Icons.Outlined.ContentCopy, null) }, onClick = {
                    menu = false
                    scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Link", post.url))) }
                })
                HorizontalDivider()
                DropdownMenuItem(text = { Text("Delete", color = MaterialTheme.colorScheme.error) }, leadingIcon = { Icon(Icons.Outlined.Delete, null, tint = MaterialTheme.colorScheme.error) },
                    onClick = { menu = false; onDelete() })
            }
        }
    }
}

@Composable
private fun DeleteBackground() {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.errorContainer).padding(horizontal = 24.dp), contentAlignment = Alignment.CenterEnd) {
        Icon(Icons.Outlined.Delete, null, tint = MaterialTheme.colorScheme.onErrorContainer)
    }
}

@Composable
private fun EditBackground(editable: Boolean) {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.primaryContainer).padding(horizontal = 24.dp), contentAlignment = Alignment.CenterStart) {
        Icon(if (editable) Icons.Outlined.Edit else Icons.Outlined.Public, if (editable) "Edit" else "See on Web", tint = MaterialTheme.colorScheme.onPrimaryContainer)
    }
}

sealed interface Thumbnail {
    companion object {
        /** The attachment's own bytes, or its uploaded address when it came from another device without them. */
        fun of(attachment: run.otso.core.Attachment): Thumbnail =
            attachment.remoteURL?.takeIf { attachment.data.isEmpty() }?.let { Remote(it) } ?: Local(attachment.data)
    }

    class Local(val data: ByteArray) : Thumbnail
    class Remote(val url: String) : Thumbnail
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Row(
    icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, date: String?, status: String?,
    photo: Thumbnail?, loading: Boolean, onClick: () -> Unit, onLongClick: () -> Unit,
) {
    ListItem(
        modifier = Modifier.combinedClickable(onClick = onClick, onLongClick = onLongClick),
        leadingContent = { Icon(icon, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.width(28.dp)) },
        headlineContent = { Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        supportingContent = listOfNotNull(status, date).takeIf { it.isNotEmpty() }?.let { parts -> { Text(parts.joinToString(" · "), maxLines = 1) } },
        trailingContent = when {
            loading -> { { CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp) } }
            photo != null -> { { PhotoView(photo, Modifier.size(48.dp)) } }
            else -> null
        },
    )
}

@Composable
fun PhotoView(photo: Thumbnail, modifier: Modifier = Modifier, corner: Int = 8) {
    val shape = RoundedCornerShape(corner.dp)
    Box(modifier.clip(shape).background(MaterialTheme.colorScheme.surfaceContainerHighest)) {
        when (photo) {
            is Thumbnail.Remote -> AsyncImage(model = photo.url, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            is Thumbnail.Local -> {
                val bitmap by produceState<android.graphics.Bitmap?>(null, photo) { value = withContext(Dispatchers.Default) { decodeThumbnail(photo.data, 288) } }
                bitmap?.let { Image(it.asImageBitmap(), null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize()) }
            }
        }
    }
}

/** A bitmap no larger than about `size` pixels on its short edge, for thumbnails. */
fun decodeThumbnail(data: ByteArray, size: Int): android.graphics.Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
    var sample = 1
    while (minOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= size) sample *= 2
    return BitmapFactory.decodeByteArray(data, 0, data.size, BitmapFactory.Options().apply { inSampleSize = sample })
}

@Composable
fun UrlDialog(title: String, action: String, initial: String = "", onDismiss: () -> Unit, onDone: (String) -> Unit) {
    var value by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            OutlinedTextField(value, { value = it }, singleLine = true, label = { Text("URL") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
        },
        confirmButton = { TextButton(onClick = { onDone(value) }, enabled = value.isNotBlank()) { Text(action) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

