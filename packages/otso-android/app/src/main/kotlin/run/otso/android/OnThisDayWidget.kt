package run.otso.android

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.layout.Column
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import java.time.LocalDate
import kotlin.coroutines.cancellation.CancellationException
import run.otso.core.OtsoOnThisDay
import run.otso.core.OtsoSnippet
import run.otso.core.highlight

/**
 * The same day in earlier years, from the paired Otso server, on the home screen.
 * It shows the copy the app saved today when the Mac can't be reached.
 * Widget/OnThisDayWidget.swift is the iOS twin.
 */
class OnThisDayWidget : GlanceAppWidget() {
    private sealed interface State {
        data class Day(val day: OtsoOnThisDay, val offline: Boolean) : State
        data object NotPaired : State
        data object Empty : State
    }

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val state = load(context)
        provideContent { GlanceTheme { Content(context, state) } }
    }

    private suspend fun load(context: Context): State {
        val storage = Storage.get(context)
        val otso = OtsoServerState(storage)
        if (!otso.isConnected) return State.NotPaired
        val fresh = try { otso.client?.onThisDay(limit = 5) } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        if (fresh != null) return if (fresh.highlight == null) State.Empty else State.Day(fresh, offline = false)
        val saved = storage.archive.onThisDay()?.value ?: return State.Empty
        return if (saved.highlight == null) State.Empty else State.Day(saved, offline = true)
    }

    @androidx.compose.runtime.Composable
    private fun Content(context: Context, state: State) {
        val open = actionStartActivity(Intent(Intent.ACTION_VIEW, Uri.parse("otso://archive"), context, MainActivity::class.java))
        Column(
            GlanceModifier.fillMaxSize().background(GlanceTheme.colors.widgetBackground).cornerRadius(16.dp).padding(12.dp).clickable(open),
        ) {
            Text("On This Day", style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium, color = GlanceTheme.colors.primary))
            Spacer(GlanceModifier.height(4.dp))
            val secondary = TextStyle(fontSize = 12.sp, color = GlanceTheme.colors.onSurfaceVariant)
            when (state) {
                State.NotPaired -> Text("Pair Otso with your Mac to see this day in earlier years.", style = secondary)
                State.Empty -> Text("Nothing from earlier years on this day yet.", style = secondary)
                is State.Day -> {
                    val (year, entry) = state.day.highlight!!
                    val ago = LocalDate.now().year - year
                    val others = state.day.years.sumOf { it.count } - 1
                    Text(if (ago == 1) "1 year ago" else "$ago years ago", style = secondary)
                    Spacer(GlanceModifier.height(2.dp))
                    Text(
                        entry.title.ifEmpty { OtsoSnippet.plain(entry.snippet) },
                        style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Bold, color = GlanceTheme.colors.onSurface),
                        maxLines = 3,
                    )
                    Spacer(GlanceModifier.height(4.dp))
                    val footer = buildList {
                        add(entry.source)
                        if (others > 0) add("$others more")
                        if (state.offline) add("offline")
                    }.joinToString(" · ")
                    Text(footer, style = secondary, maxLines = 1)
                }
            }
        }
    }

    companion object {
        /** Redraws the widgets after the app has fetched or forgotten the day. */
        suspend fun refresh(context: Context) {
            runCatching { OnThisDayWidget().updateAll(context.applicationContext) }
        }
    }
}

class OnThisDayWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = OnThisDayWidget()
}
