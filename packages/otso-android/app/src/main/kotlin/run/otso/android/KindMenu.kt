package run.otso.android

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import run.otso.core.PostKind
import run.otso.core.Preferences

/**
 * The post types of a dropdown menu: the main ones, and a More item that swaps the menu to the rest. [current] is
 * ticked. [below] follows the main ones. A menu opens on the main ones again each time.
 */
@Composable
fun KindMenuItems(preferences: Preferences, current: PostKind? = null, onPick: (PostKind) -> Unit, below: @Composable () -> Unit = {}) {
    var more by remember { mutableStateOf(false) }
    val (first, rest) = preferences.menuKinds(current)
    if (more) DropdownMenuItem(text = { Text("Back") }, leadingIcon = { Icon(Icons.AutoMirrored.Outlined.ArrowBack, null) }, onClick = { more = false })
    for (kind in if (more) rest else first) DropdownMenuItem(
        text = { Text(kind.title) }, leadingIcon = { Icon(kind.icon, null) },
        trailingIcon = if (kind == current) ({ Icon(Icons.Outlined.Check, "Selected") }) else null,
        onClick = { onPick(kind) },
    )
    if (more) return
    if (rest.isNotEmpty()) DropdownMenuItem(
        text = { Text("More") }, leadingIcon = { Icon(Icons.Outlined.MoreHoriz, null) },
        trailingIcon = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null) },
        onClick = { more = true }, modifier = Modifier.testTag("more-types"),
    )
    below()
}
