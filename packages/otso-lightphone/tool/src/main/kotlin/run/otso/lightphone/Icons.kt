package run.otso.lightphone

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp
import com.thelightphone.sdk.ui.LightThemeTokens

/**
 * Line icons LightOS doesn't have, drawn in the same thin style on a 24 unit grid: one per list order, the handle a
 * draft is dragged by, and tags.
 */
object Icons {
    /** A clock: newest changes first. */
    val updated: PathBuilder.() -> Unit = {
        moveTo(12f, 3f); arcTo(9f, 9f, 0f, true, true, 12f, 21f); arcTo(9f, 9f, 0f, true, true, 12f, 3f)
        moveTo(12f, 7f); lineTo(12f, 12f); lineTo(15.5f, 14f)
    }

    /** A over Z beside an arrow pointing down: by title. */
    val alphabetical: PathBuilder.() -> Unit = {
        moveTo(3f, 11f); lineTo(6f, 3f); lineTo(9f, 11f)
        moveTo(4.1f, 8f); lineTo(7.9f, 8f)
        moveTo(3f, 13f); lineTo(9f, 13f); lineTo(3f, 21f); lineTo(9f, 21f)
        moveTo(17f, 3f); lineTo(17f, 21f)
        moveTo(13.5f, 17.5f); lineTo(17f, 21f); lineTo(20.5f, 17.5f)
    }

    /** Three lines, the usual drag handle: the order set by hand. */
    val handle: PathBuilder.() -> Unit = {
        moveTo(4f, 7f); lineTo(20f, 7f)
        moveTo(4f, 12f); lineTo(20f, 12f)
        moveTo(4f, 17f); lineTo(20f, 17f)
    }

    /** A luggage tag: pick the tags to list. */
    val tag: PathBuilder.() -> Unit = {
        moveTo(3.5f, 3.5f); lineTo(11.5f, 3.5f); lineTo(20.5f, 12.5f); lineTo(12.5f, 20.5f); lineTo(3.5f, 11.5f); close()
        moveTo(8f, 6.75f); arcTo(1.25f, 1.25f, 0f, true, true, 8f, 9.25f); arcTo(1.25f, 1.25f, 0f, true, true, 8f, 6.75f)
    }

    fun vector(name: String, color: Color, lines: PathBuilder.() -> Unit): ImageVector =
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
            .path(
                stroke = SolidColor(color), strokeLineWidth = 1.75f,
                strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round, pathBuilder = lines,
            )
            .build()
}

/** The icon for [sort], in the theme's text color. */
@Composable
internal fun sortIcon(sort: Otso.Sort): ImageVector {
    val color = LightThemeTokens.colors.content
    return remember(sort, color) {
        Icons.vector(sort.name, color, when (sort) {
            Otso.Sort.Updated -> Icons.updated
            Otso.Sort.Alphabetical -> Icons.alphabetical
            Otso.Sort.Custom -> Icons.handle
        })
    }
}

@Composable
internal fun tagIcon(): ImageVector {
    val color = LightThemeTokens.colors.content
    return remember(color) { Icons.vector("tag", color, Icons.tag) }
}

@Composable
internal fun handleIcon(): ImageVector {
    val color = LightThemeTokens.colors.contentSecondary
    return remember(color) { Icons.vector("handle", color, Icons.handle) }
}
