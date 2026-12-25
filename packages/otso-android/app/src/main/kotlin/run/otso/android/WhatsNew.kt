package run.otso.android

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import run.otso.core.ReleaseNotes
import java.time.Instant

private const val SEEN = "releaseNotesSeen"

@Composable
private fun rememberNotes(): List<ReleaseNotes> {
    val assets = LocalContext.current.assets
    return remember { runCatching { ReleaseNotes.parse(assets.open("release-notes.md").bufferedReader().use { it.readText() }) }.getOrDefault(emptyList()) }
}

/** The release notes, once, the first time a new version is opened. */
@Composable
fun WhatsNewOnce(store: AppStore) {
    val notes = rememberNotes()
    val prefs = store.storage.prefs
    var unseen by remember { mutableStateOf(ReleaseNotes.unseen(notes, BuildConfig.OTSO_RELEASE, prefs.getString(SEEN, null))) }
    if (unseen.isNotEmpty()) WhatsNewDialog(unseen) {
        prefs.edit().putString(SEEN, BuildConfig.OTSO_RELEASE).apply()
        unseen = emptyList()
    }
}

@Composable
private fun WhatsNewDialog(notes: List<ReleaseNotes>, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (notes.size == 1) "What’s New in ${notes[0].version}" else "What’s New") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()).testTag("whatsnew"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                for (version in notes) {
                    if (notes.size > 1) Text(version.version, style = MaterialTheme.typography.titleSmall)
                    for (item in version.items) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Text("•"); Text(item) }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("OK") } },
    )
}

/** The end of Settings: the release notes again, this build's version and when it was built. */
@Composable
fun AboutThisBuild() {
    val notes = rememberNotes().filter { it.version == BuildConfig.OTSO_RELEASE }
    var showing by remember { mutableStateOf(false) }
    if (notes.isNotEmpty()) Group { ActionRow("What’s New", color = MaterialTheme.colorScheme.primary) { showing = true } }
    Text(
        "Version ${BuildConfig.VERSION_NAME}\nBuilt ${mediumDateTime(Instant.ofEpochMilli(BuildConfig.BUILD_TIME))}",
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(16.dp).testTag("settings.version"),
    )
    if (showing) WhatsNewDialog(notes) { showing = false }
}
