package run.otso.android

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.MenuAnchorType
import androidx.compose.material3.OutlinedButton
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Sync
import run.otso.core.Attachment
import run.otso.core.OtsoSchedule
import run.otso.core.OtsoSyncRun
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import run.otso.core.OtsoDocument
import run.otso.core.OtsoEntry
import run.otso.core.OtsoException
import run.otso.core.OtsoOnThisDay
import run.otso.core.OtsoSearchPage
import run.otso.core.OtsoSnippet
import run.otso.core.OtsoSource
import run.otso.core.WebUrl
import java.util.UUID
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.coroutines.cancellation.CancellationException

/** Everything on the paired Otso server: search, the same day in earlier years, and sources. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ArchiveScreen(store: AppStore, push: (Screen) -> Unit, pop: (() -> Unit)?) {
    val otso = store.otso
    var query by rememberSaveable { mutableStateOf("") }
    var page by remember { mutableStateOf<OtsoSearchPage?>(null) }
    val results = remember { mutableStateListOf<OtsoEntry>() }
    var searching by remember { mutableStateOf(false) }
    var day by remember { mutableStateOf<OtsoOnThisDay?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    var capturing by remember { mutableStateOf(false) }
    // When the Mac can't be reached: when what's shown was saved.
    var offlineSince by remember { mutableStateOf<java.time.Instant?>(null) }
    // The last request failed, whether or not anything saved could stand in.
    var unreachable by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val trimmed = query.trim()
    val context = LocalContext.current

    suspend fun loadDay() {
        val client = otso.client ?: return
        if (!otso.offers("on-this-day")) return
        // Today's saved answer shows at once; the fresh one replaces it.
        if (day == null) day = otso.archive.onThisDay()?.value
        try {
            day = client.onThisDay(); problem = null; offlineSince = null; unreachable = false
            OnThisDayWidget.refresh(context)
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            unreachable = true
            val saved = otso.archive.onThisDay()
            if (saved != null) { day = saved.value; offlineSince = saved.savedAt } else if (day == null) problem = e.message ?: "Can’t reach Otso."
        }
    }
    LaunchedEffect(Unit) { otso.refresh(); loadDay() }
    LaunchedEffect(trimmed) {
        val client = otso.client
        if (trimmed.isEmpty() || client == null) { page = null; results.clear(); return@LaunchedEffect }
        delay(300) // Wait for typing to pause; a new keystroke cancels this.
        searching = true
        try {
            val next = client.search(trimmed)
            page = next; results.clear(); results.addAll(next.results); problem = null; offlineSince = null; unreachable = false
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            unreachable = true
            val saved = otso.archive.search(trimmed)
            results.clear()
            if (saved != null) { page = saved.value; results.addAll(saved.value.results); offlineSince = saved.savedAt; problem = null }
            else problem = e.message ?: "Can’t reach Otso."
        }
        finally { searching = false }
    }

    if (capturing) CaptureDialog(store, onDismiss = { capturing = false })
    Scaffold(topBar = {
        TopAppBar(
            title = { Text("Archive") },
            navigationIcon = { pop?.let { IconButton(onClick = it) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") } } },
            actions = {
                if (otso.canCapture) IconButton(onClick = { capturing = true }, modifier = Modifier.testTag("archive.capture")) { Icon(Icons.Outlined.EditNote, "Capture") }
                if (pop == null) IconButton(onClick = { push(Screen.OTSO_SERVER) }) { Icon(Icons.Outlined.Settings, "Otso Server") }
            },
        )
    }) { padding ->
        PullToRefreshBox(refreshing, onRefresh = { scope.launch { refreshing = true; otso.refresh(); loadDay(); refreshing = false } }, modifier = Modifier.padding(padding).fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize()) {
                item {
                    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("archive.search"),
                        placeholder = { Text("Search everything") }, singleLine = true)
                }
                offlineSince?.let { since ->
                    item { Text("Offline. Showing what was saved ${relative(since.toEpochMilli())}.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("archive.offline")) }
                }
                if (trimmed.isEmpty()) {
                    if (unreachable || offlineSince != null) {
                        val saved = otso.archive.savedSearches().take(8)
                        if (saved.isNotEmpty()) {
                            item { Header("Saved searches") }
                            items(saved, key = { "s-$it" }) { q -> ListItem(headlineContent = { Text(q) }, modifier = Modifier.clickable { query = q }) }
                        }
                    }
                    if (otso.offers("sources")) item {
                        ListItem(headlineContent = { Text("Sources") }, leadingContent = { Icon(Icons.Outlined.Inventory2, null) },
                            modifier = Modifier.clickable { push(Screen.SOURCES) }.testTag("archive.sources"))
                    }
                    day?.let { d ->
                        if (d.years.isEmpty()) item { Empty("Nothing from earlier years on this day yet. Search above to find anything.") }
                        d.years.reversed().forEach { year ->
                            item(key = "year-${year.year}") { Header(yearTitle(year.year)) }
                            items(year.entries, key = { "d-${it.id}" }) { EntryRow(it) { otso.opened = it; push(Screen.DOCUMENT) } }
                            if (year.count > year.entries.size) item { Text("${year.count - year.entries.size} more that day", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) }
                        }
                    }
                } else {
                    page?.let { p -> if (p.facets.isNotEmpty()) item { Text("${p.total} results · " + p.facets.take(3).joinToString(", ") { "${it.source} ${it.count}" }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) } }
                    items(results, key = { "r-${it.id}" }) { entry ->
                        EntryRow(entry) { otso.opened = entry; push(Screen.DOCUMENT) }
                        if (entry.id == results.lastOrNull()?.id) LaunchedEffect(entry.id) {
                            val p = page ?: return@LaunchedEffect
                            val offset = p.nextOffset ?: return@LaunchedEffect
                            val next = runCatching { otso.client?.search(p.query, offset = offset) }.getOrNull() ?: return@LaunchedEffect
                            if (next.query == trimmed) { page = next; results.addAll(next.results.filter { r -> results.none { it.id == r.id } }) }
                        }
                    }
                    if (searching && results.isEmpty()) item { Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { CircularProgressIndicator() } }
                    else if (!searching && page != null && results.isEmpty()) item { Empty("No results for “$trimmed”") }
                }
                problem?.let { item { Empty(it) } }
            }
        }
    }
}

@Composable
private fun Header(text: String) = Text(text, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 16.dp, top = 16.dp, bottom = 4.dp))

@Composable
private fun Empty(text: String) = Text(text, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.fillMaxWidth().padding(32.dp))

private fun yearTitle(year: Int): String {
    val ago = LocalDate.now().year - year
    return "$year · " + if (ago == 1) "1 year ago" else "$ago years ago"
}

private val shortDate = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withZone(ZoneId.systemDefault())

fun highlighted(snippet: String): AnnotatedString = buildAnnotatedString {
    for (part in OtsoSnippet.parts(snippet)) {
        if (part.highlighted) withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(part.text) } else append(part.text)
    }
}

@Composable
private fun EntryRow(entry: OtsoEntry, onClick: () -> Unit) {
    ListItem(
        headlineContent = { Text(entry.title.ifEmpty { OtsoSnippet.plain(entry.snippet) }, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        supportingContent = {
            Column {
                if (entry.snippet.isNotEmpty() && entry.title.isNotEmpty()) Text(highlighted(entry.snippet), maxLines = 3, overflow = TextOverflow.Ellipsis)
                Text(listOfNotNull(entry.source, entry.date?.let(shortDate::format)).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline)
            }
        },
        modifier = Modifier.clickable(onClick = onClick),
    )
}

/** One entry from the Otso server, in full. */
@Composable
fun DocumentScreen(store: AppStore, pop: () -> Unit) {
    val context = LocalContext.current
    val entry = store.otso.opened
    var document by remember { mutableStateOf<OtsoDocument?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var savedAt by remember { mutableStateOf<java.time.Instant?>(null) }
    LaunchedEffect(entry?.id) {
        val client = store.otso.client
        if (entry == null || client == null || !store.otso.offers("documents")) return@LaunchedEffect
        try { document = client.document(entry.id); savedAt = null } catch (e: CancellationException) { throw e } catch (e: Exception) {
            val saved = store.otso.archive.document(entry.id)
            if (saved != null) { document = saved.value; savedAt = saved.savedAt } else problem = e.message ?: "Can’t reach Otso."
        }
    }
    val url = document?.url ?: entry?.url
    SubScreen(entry?.source ?: "Entry", pop, actions = {
        if (url != null) IconButton(onClick = { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }) { Icon(Icons.Outlined.OpenInBrowser, "Open Original") }
    }) { modifier ->
        SelectionContainer(modifier) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(document?.title ?: entry?.title.orEmpty(), style = MaterialTheme.typography.titleLarge)
                (document?.date ?: entry?.date)?.let { Text(mediumDateTime(it), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                savedAt?.let { Text("Offline. Saved ${relative(it.toEpochMilli())}.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                val doc = document
                when {
                    doc != null -> {
                        if (doc.content.isNotEmpty()) Text(doc.content)
                        doc.details.toSortedMap().forEach { (k, v) ->
                            Row { Text(k, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f)); Text(v, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                    }
                    problem != null -> Text(problem!!, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    else -> CircularProgressIndicator()
                }
            }
        }
    }
}

/** Every source with its size, newest entry and last sync. Archiving needs the archive scope. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SourcesScreen(store: AppStore, pop: () -> Unit) {
    val scope = rememberCoroutineScope()
    var sources by remember { mutableStateOf<List<OtsoSource>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    val canArchive = store.otso.info?.canArchive == true
    suspend fun load() {
        val client = store.otso.client ?: return
        try { sources = client.sources(); problem = null } catch (e: OtsoException) { problem = e.message }
    }
    LaunchedEffect(Unit) { store.otso.refresh(); load() }
    SubScreen("Sources", pop) { modifier ->
        PullToRefreshBox(refreshing, onRefresh = { scope.launch { refreshing = true; load(); refreshing = false } }, modifier = modifier) {
            val list = sources
            LazyColumn(Modifier.fillMaxSize()) {
                if (list == null) item { problem?.let { Empty(it) } ?: Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { CircularProgressIndicator() } }
                else {
                    item { SyncPanel(store) { load() } }
                    item { Text("${list.sumOf { it.total }} entries in ${list.size} sources." + if (canArchive) " Archive a source you no longer use: it stays searchable, and syncs skip it." else "", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
                    val (archived, active) = list.partition { it.archived }
                    items(active, key = { it.name }) { SourceRow(it, canArchive) { value -> scope.launch { setArchived(store, it, value) { sources = sources?.map { s -> if (s.name == it.name) s.copy(archived = value) else s } } } } }
                    if (archived.isNotEmpty()) {
                        item { Header("Archived") }
                        items(archived, key = { it.name }) { SourceRow(it, canArchive) { value -> scope.launch { setArchived(store, it, value) { sources = sources?.map { s -> if (s.name == it.name) s.copy(archived = value) else s } } } } }
                    }
                }
            }
        }
    }
}

/** Starts a sync on the Mac and changes how often it syncs on its own. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SyncPanel(store: AppStore, finished: suspend () -> Unit) {
    val info = store.otso.info ?: return
    if (!info.has("sync") && !info.hasSchedule) return
    val scope = rememberCoroutineScope()
    var run by remember { mutableStateOf<OtsoSyncRun?>(null) }
    var schedule by remember { mutableStateOf<OtsoSchedule?>(null) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var menu by remember { mutableStateOf(false) }
    val running = run?.running == true
    LaunchedEffect(Unit) {
        val client = store.otso.client ?: return@LaunchedEffect
        if (info.has("sync")) run = runCatching { client.syncStatus() }.getOrNull()
        if (info.hasSchedule) try { schedule = client.schedule() } catch (e: OtsoException) { problem = e.message }
    }
    // Checks every two seconds while a sync runs, then reloads the sources.
    LaunchedEffect(running) {
        val client = store.otso.client ?: return@LaunchedEffect
        while (running) {
            delay(2_000)
            val latest = runCatching { client.syncStatus() }.getOrNull() ?: continue
            // Reload first: changing `running` cancels this effect, and the reload with it.
            if (!latest.running) { finished(); run = latest; break }
            run = latest
        }
    }
    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Sync", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        if (info.canSync) {
            Button(enabled = !running && !busy, modifier = Modifier.testTag("sync.now"), onClick = {
                val client = store.otso.client ?: return@Button
                busy = true
                scope.launch {
                    try { run = client.startSync(); problem = null }
                    catch (e: OtsoException) { if (e.status == 409) run = runCatching { client.syncStatus() }.getOrNull() else problem = e.message }
                    finally { busy = false }
                }
            }) {
                if (running || busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Icon(Icons.Outlined.Sync, null, Modifier.size(18.dp))
                Text(if (running) "  Syncing…" else "  Sync Now")
            }
        }
        run?.let { r ->
            val last = r.output.lastOrNull { it.isNotBlank() }
            val status = when {
                r.running -> "Started " + (r.startedAt?.let { relative(it.toEpochMilli()) } ?: "just now")
                r.ok == true -> "Finished " + (r.finishedAt?.let { relative(it.toEpochMilli()) } ?: "")
                else -> "Failed " + (r.finishedAt?.let { relative(it.toEpochMilli()) } ?: "")
            }
            Column(Modifier.testTag("sync.status")) {
                Text(status, style = MaterialTheme.typography.bodyMedium, color = if (!r.running && r.ok != true) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
                if (last != null) Text(last, style = MaterialTheme.typography.bodySmall.copy(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace), color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3)
            }
        }
        schedule?.takeIf { it.supported }?.let { s ->
            val current = if (s.installed) s.everyMinutes else null
            val choices = (OtsoSchedule.choices + listOfNotNull(current)).distinct().sorted()
            ExposedDropdownMenuBox(expanded = menu, onExpandedChange = { if (info.canChangeSchedule && !busy) menu = it }) {
                OutlinedTextField(
                    value = current?.let(::scheduleLabel) ?: "Off", onValueChange = {}, readOnly = true, enabled = info.canChangeSchedule,
                    label = { Text("Sync automatically") },
                    trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(menu) },
                    modifier = Modifier.fillMaxWidth().menuAnchor(MenuAnchorType.PrimaryNotEditable).testTag("sync.schedule"),
                )
                ExposedDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    (listOf<Int?>(null) + choices).forEach { minutes ->
                        DropdownMenuItem(text = { Text(minutes?.let(::scheduleLabel) ?: "Off") }, onClick = {
                            menu = false
                            val client = store.otso.client ?: return@DropdownMenuItem
                            busy = true
                            scope.launch {
                                try { schedule = client.setSchedule(minutes); problem = null } catch (e: OtsoException) { problem = e.message } finally { busy = false }
                            }
                        })
                    }
                }
            }
        }
        val hint = problem ?: if (!info.canSync) "Run otso pair on your Mac and scan the new code to sync from this phone." else "Runs otso sync on your Mac for the sources chosen there."
        Text(hint, style = MaterialTheme.typography.bodySmall, color = if (problem != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
}

private fun scheduleLabel(minutes: Int): String = when {
    minutes == 1440 -> "Every day"
    minutes == 60 -> "Every hour"
    minutes % 60 == 0 -> "Every ${minutes / 60} hours"
    else -> "Every $minutes minutes"
}

private suspend fun setArchived(store: AppStore, source: OtsoSource, value: Boolean, done: () -> Unit) {
    val client = store.otso.client ?: return
    try { client.setArchived(source.name, value); done() } catch (e: OtsoException) { store.error = e.message }
}

@Composable
private fun SourceRow(source: OtsoSource, canArchive: Boolean, setArchived: (Boolean) -> Unit) {
    val sync = source.lastSync
    val quiet = source.quietDays()
    ListItem(
        headlineContent = { Text(source.name) },
        supportingContent = {
            Column {
                if (sync != null) {
                    val at = sync.at?.let { relative(it.toEpochMilli()) }.orEmpty()
                    if (sync.ok) Text("Synced $at" + (sync.device?.let { " on $it" } ?: ""), style = MaterialTheme.typography.bodySmall)
                    else Text("Last sync failed $at: ${sync.error ?: "unknown error"}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                if (quiet != null && quiet >= 30 && !source.archived) Text("Nothing new for $quiet days", style = MaterialTheme.typography.bodySmall, color = Warning)
                else if (source.firstDate != null && source.lastDate != null) Text("${source.firstDate} to ${source.lastDate}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline)
            }
        },
        trailingContent = {
            Column(horizontalAlignment = Alignment.End) {
                Text("%,d".format(source.total), color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (canArchive) TextButton(onClick = { setArchived(!source.archived) }) { Text(if (source.archived) "Unarchive" else "Archive") }
            }
        },
    )
    HorizontalDivider(Modifier.padding(start = 16.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
}

/** Settings → Otso Server: connect with a pairing link, see what the server offers, or disconnect. */
@Composable
fun OtsoServerScreen(store: AppStore, pop: () -> Unit) {
    val otso = store.otso
    var pasted by remember { mutableStateOf("") }
    var confirmingDisconnect by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    LaunchedEffect(Unit) { otso.refresh() }
    SubScreen("Otso Server", pop) { modifier ->
        Column(modifier.verticalScroll(rememberScrollState())) {
            val host = otso.host
            if (host != null) {
                Group(footer = if (otso.server?.startsWith("http://") == true) "This connection isn't encrypted. Use the server's https address, such as its Tailscale name, if it has one." else null) {
                    InfoRow("Server", host)
                    otso.info?.let { RowDivider(); InfoRow("Paired As", it.tokenName); RowDivider(); InfoRow("Allowed", it.scopes.joinToString(", ")) }
                }
                Group { ActionRow("Disconnect", color = MaterialTheme.colorScheme.error) { confirmingDisconnect = true } }
            } else {
                Group(title = "Pairing Link", footer = "Run otso pair on the Mac that runs Otso Search, then scan its code with the camera, or paste the link it prints here.") {
                    OutlinedTextField(pasted, { pasted = it }, Modifier.fillMaxWidth().padding(12.dp).testTag("otso.pairLink"), placeholder = { Text("otso://pair?…") })
                    ActionRow("Connect", color = MaterialTheme.colorScheme.primary, enabled = pasted.isNotBlank()) { otso.receive(pasted.trim()); pasted = "" }
                }
            }
            // Without a website, this is all there is of Settings.
            if (store.account == null) AboutThisBuild()
        }
    }
    if (confirmingDisconnect) AlertDialog(
        onDismissRequest = { confirmingDisconnect = false },
        title = { Text("Disconnect from Otso?") },
        text = { Text("To remove this phone on the Mac too, run otso tokens revoke.") },
        confirmButton = { TextButton(onClick = { otso.disconnect(); confirmingDisconnect = false; scope.launch { OnThisDayWidget.refresh(context) } }) { Text("Disconnect", color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = { confirmingDisconnect = false }) { Text("Cancel") } },
    )
}

/** Asks before connecting to a server from a pairing link, and shows pairing problems. */
@Composable
fun PairingDialogs(store: AppStore) {
    val otso = store.otso
    val scope = rememberCoroutineScope()
    otso.pending?.let { pairing ->
        AlertDialog(
            onDismissRequest = { if (!otso.connecting) otso.pending = null },
            title = { Text("Connect to Otso?") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("This phone will be able to search your archive on ${runCatching { java.net.URI(pairing.server).host }.getOrNull() ?: pairing.server}.")
                    if (pairing.isInsecure) Text("This address isn't encrypted, so anyone on the same network could read what the app loads.", color = Warning)
                }
            },
            confirmButton = {
                TextButton(onClick = { scope.launch { otso.confirm() } }, enabled = !otso.connecting, modifier = Modifier.testTag("otso.connect")) {
                    if (otso.connecting) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text("Connect")
                }
            },
            dismissButton = { TextButton(onClick = { otso.pending = null }, enabled = !otso.connecting) { Text("Cancel") } },
        )
    }
    otso.problem?.let { message ->
        AlertDialog(
            onDismissRequest = { otso.problem = null },
            confirmButton = { TextButton(onClick = { otso.problem = null }) { Text("OK") } },
            text = { Text(message) },
        )
    }
}

/** Keeps a note or a link in the archive without publishing it. */
@Composable
fun CaptureDialog(store: AppStore, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var text by rememberSaveable { mutableStateOf("") }
    var link by rememberSaveable { mutableStateOf("") }
    var title by rememberSaveable { mutableStateOf("") }
    // One id per capture, so tapping Save again after a dropped connection never saves twice.
    // Edited after a failed try, it gets a new id: the server keeps the first version of an id, and the edits would be lost.
    var id by rememberSaveable { mutableStateOf(UUID.randomUUID().toString()) }
    var sent by remember { mutableStateOf<List<String>?>(null) }
    var saving by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    // One photo or one recording, when the server takes them.
    var media by remember { mutableStateOf<Attachment?>(null) }
    var recording by remember { mutableStateOf(false) }
    // A picked photo is still loading, so Save waits for it.
    var importing by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val canAttach = store.otso.info?.canCaptureMedia == true
    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch {
            importing = true
            try { media = Media.photo(context, uri) ?: run { problem = "That photo couldn’t be read."; null } } finally { importing = false }
        }
    }
    val url = WebUrl.parseOrNull(link.trim())
    val linkIsBad = link.isNotBlank() && url == null
    val canSave = !saving && !importing && !linkIsBad && (url != null || media != null || text.isNotBlank())
    if (recording) VoiceNoteSheet(attachRecording = true, onDismiss = { recording = false }, keepsRecording = true) { words, audio ->
        recording = false
        text = if (text.isBlank()) words else if (words.isBlank()) text else text + "\n\n" + words
        if (audio != null) media = audio
    }

    AlertDialog(
        onDismissRequest = { if (!saving) onDismiss() },
        title = { Text("Capture") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                problem?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                OutlinedTextField(text, { text = it }, label = { Text("A thought, a quote, anything") }, minLines = 3, modifier = Modifier.fillMaxWidth().testTag("capture.text"))
                OutlinedTextField(link, { link = it }, label = { Text("Link") }, singleLine = true, isError = linkIsBad,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth().testTag("capture.link"))
                if (url != null) OutlinedTextField(title, { title = it }, label = { Text("Title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                if (canAttach) {
                    val m = media
                    if (m != null) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.testTag("capture.media")) {
                            Icon(if (m.isAudio) Icons.Outlined.Mic else Icons.Outlined.Image, null, tint = MaterialTheme.colorScheme.primary)
                            Text(if (m.isAudio) "  Voice note" else "  Photo", modifier = Modifier.weight(1f))
                            Text("${(m.data.size + 1023) / 1024} KB  ", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            TextButton(onClick = { media = null }) { Text("Remove") }
                        }
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(onClick = { pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }, modifier = Modifier.testTag("capture.photo")) {
                                Icon(Icons.Outlined.Image, null, Modifier.size(18.dp)); Text(" Photo")
                            }
                            OutlinedButton(onClick = { recording = true }, modifier = Modifier.testTag("capture.voice")) {
                                Icon(Icons.Outlined.Mic, null, Modifier.size(18.dp)); Text(" Voice note")
                            }
                        }
                    }
                }
                Text("Saved to the Capture source on your Mac. It isn’t posted anywhere.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
        confirmButton = {
            TextButton(enabled = canSave, modifier = Modifier.testTag("capture.save"), onClick = {
                val client = store.otso.client ?: run { problem = "Pair with your Mac in Settings → Otso Server first."; return@TextButton }
                val payload = listOf(text, url ?: "", if (url == null) "" else title, media?.id ?: "")
                if (sent != null && sent != payload) id = UUID.randomUUID().toString()
                sent = payload
                saving = true
                scope.launch {
                    try {
                        client.capture(id, text, url, if (url == null) null else title, media = media)
                        onDismiss()
                    } catch (e: CancellationException) { throw e } catch (e: Exception) {
                        problem = e.message ?: "Couldn’t save this."
                    } finally { saving = false }
                }
            }) { if (saving) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !saving) { Text("Cancel") } },
    )
}
