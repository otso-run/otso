package run.otso.lightphone

import androidx.compose.foundation.background
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.thelightphone.sdk.SealedLightActivity
import com.thelightphone.sdk.SimpleLightScreen
import com.thelightphone.sdk.ui.LightBarButton
import com.thelightphone.sdk.ui.LightBottomBar
import com.thelightphone.sdk.ui.LightIcons
import com.thelightphone.sdk.ui.LightScrollView
import com.thelightphone.sdk.ui.LightText
import com.thelightphone.sdk.ui.LightTextVariant
import com.thelightphone.sdk.ui.LightThemeTokens
import com.thelightphone.sdk.ui.LightTopBar
import com.thelightphone.sdk.ui.LightTopBarCenter
import com.thelightphone.sdk.ui.gridUnitsAsDp
import com.thelightphone.sdk.ui.lightClickable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import run.otso.core.Draft
import run.otso.core.PostKind
import run.otso.core.SocialCopy
import run.otso.core.SocialCounter
import run.otso.core.SocialDefault
import run.otso.core.SocialDestination
import run.otso.core.SocialText
import run.otso.core.ThreadSupport
import run.otso.core.socialSource

/**
 * The last look before posting: where the post goes, and each network's copy as that network will show it, worked out the
 * way the site does (see [SocialDefault]). Tap a network to share there or not, and its text to change it. The result is
 * true once it's posted.
 */
class ReviewScreen(sealedActivity: SealedLightActivity, private val id: String) : SimpleLightScreen<Boolean>(sealedActivity) {
    // Asked again each time: the site's own rules may have changed since the tool opened.
    override fun willShow() { Otso.loadConfig(fresh = true) }

    private fun write(title: String, text: String, then: (String) -> Unit) {
        val field = TextFieldState(text)
        navigateTo({ KeptTextScreen(it, title, field, singleLine = false) { if (field.text.toString() != text) then(field.text.toString()) } })
    }

    @Composable
    override fun Content() {
        val changed by Otso.changed.collectAsState()
        val drafts by Otso.drafts.collectAsState()
        val config by Otso.config.collectAsState()
        val signIn by Otso.signIn.collectAsState()
        val draft = remember(changed, drafts) { Otso.draft(id) }
        var posting by remember { mutableStateOf(false) }
        var failed by remember { mutableStateOf<String?>(null) }
        val scope = rememberCoroutineScope()
        val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.4f.gridUnitsAsDp())

        val support = config?.thread
        val link = remember(draft, support, signIn) { draft?.let { SocialDefault.link(it, support, it.accountURL ?: signIn?.siteURL()) }.orEmpty() }
        val counter = SocialCounter(support, link)
        val public = draft != null && (draft.visibility.isEmpty() || draft.visibility == "public")
        val destinations = if (draft == null || !public) emptyList() else SocialDestination.chosen(draft.syndication, config?.targets.orEmpty())
        val pictures = draft?.takeIf { it.kind != PostKind.ARTICLE }?.attachments?.count { !it.isAudio } ?: 0
        val problem = when {
            draft == null || draft.remoteDraft || destinations.isEmpty() -> null
            pictures > (support ?: ThreadSupport()).maxPhotosPerPost -> "One social post holds ${(support ?: ThreadSupport()).maxPhotosPerPost} pictures, and this has $pictures."
            else -> counter.problem(draft, destinations)
        }

        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { if (!posting) goBack(false) }),
                    center = LightTopBarCenter.Text("Review"),
                )
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    if (draft == null) {
                        LightText("Write something first.", LightTextVariant.Copy, lighten = true, modifier = pad)
                        return@LightScrollView
                    }
                    failed?.let { LightText(it, LightTextVariant.Copy, modifier = pad) }
                    val shown = listOf(kindLabel(draft.kind.raw), kindLabel(draft.visibility.ifEmpty { "public" })).joinToString(" · ")
                    LightText(draft.displayTitle, LightTextVariant.Copy, maxLines = 2, modifier = pad)
                    LightText(if (draft.remoteDraft) "$shown · kept as a draft on your site" else shown, LightTextVariant.Detail, lighten = true, modifier = pad)
                    when {
                        !public -> LightText("Only public posts are shared to other networks.", LightTextVariant.Detail, lighten = true, modifier = pad)
                        signIn == null -> LightText("Connect your drafts hub first, in Settings.", LightTextVariant.Detail, lighten = true, modifier = pad)
                        config == null -> LightText("Asking your site where posts can be shared…", LightTextVariant.Detail, lighten = true, modifier = pad)
                        config?.targets.isNullOrEmpty() -> LightText("Your site doesn’t share posts to other networks.", LightTextVariant.Detail, lighten = true, modifier = pad)
                    }
                    if (public) for (target in config?.targets.orEmpty()) {
                        val on = target.uid in draft.syndication
                        CheckRow(target.name, on) {
                            if (!posting) Otso.setMeta(id, "syndicate-to", if (on) draft.syndication - target.uid else draft.syndication + target.uid)
                        }
                        destinations.firstOrNull { it.uid == target.uid }?.let { NetworkCopy(draft, it, destinations, counter, pictures) }
                    }
                    if (draft.remoteDraft && destinations.isNotEmpty()) {
                        LightText("Nothing is shared until you publish it on your site.", LightTextVariant.Detail, lighten = true, modifier = pad)
                    }
                    OptionRow("Post settings") { navigateTo({ DetailsScreen(it, id) }) }
                }
                if (draft != null) {
                    if (problem != null) LightText(problem, LightTextVariant.Detail, modifier = pad)
                    else LightBottomBar(listOf(LightBarButton.Text(if (posting) "POSTING…" else if (draft.remoteDraft) "SAVE ON SITE" else "POST NOW", onClick = {
                        if (!posting) {
                            posting = true
                            failed = null
                            scope.launch {
                                try {
                                    Otso.publish(id)
                                    goBack(true)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    failed = e.message ?: "Couldn’t post."
                                    posting = false
                                }
                            }
                        }
                    })))
                }
            }
        }
    }

    /** One network's copy: the site's text as it will be cut, or your own posts, with the ways to change it under it. */
    @Composable
    private fun NetworkCopy(draft: Draft, destination: SocialDestination, all: List<SocialDestination>, counter: SocialCounter, pictures: Int) {
        val support = counter.support
        val service = destination.service
        val copy = draft.socialCopy ?: SocialCopy()
        // Each network has its own text where the site takes it; otherwise one text goes to all of them.
        val own = support?.separates(all.map { it.uid }) == true
        val whose = if (own || all.size == 1) service.title else all.joinToString(" and ") { it.service.title }
        val posts = SocialCopy.written(copy.posts(destination.uid)).orEmpty()
        val limit = counter.limit(service)
        val fits: (String) -> Boolean = { text -> counter.fits(text, list = if (own) listOf(destination) else all) }
        fun save(next: List<String>) {
            val base = if (!own || copy.separate) copy
            // The other networks keep the text they had.
            else copy.copy(separate = true, targets = all.associate { it.uid to copy.shared })
            val saved = if (own) base.setting(next, destination.uid) else base.copy(separate = false, shared = next)
            Otso.setSocialCopy(id, saved.takeIf { !it.isEmpty })
        }
        val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.25f.gridUnitsAsDp())
        val withPictures = when (pictures) { 0 -> ""; 1 -> " · with the picture"; else -> " · with $pictures pictures" }

        if (posts.isEmpty()) {
            val default = remember(draft, support, counter.link) { counter.default(draft, service) }
            LightText("${default.count}/$limit · " + (if (!default.shortened) "all of it" else "cut to fit") + (if (default.linked) ", with the link" else ", no link") + withPictures,
                LightTextVariant.Detail, lighten = true, modifier = pad)
            Preview(default.body, if (default.linked) SocialPreview.tag(default.link) else null) {
                if (support != null) write("$whose text", default.body) { if (it.isNotBlank() && it.trim() != default.body) save(listOf(it)) }
            }
            if (draft.kind !in PLAIN) {
                LightText("Your site adds details of this kind of post to its text, so it can read differently.", LightTextVariant.Detail, lighten = true, modifier = pad)
            }
            if (default.shortened && support != null) OptionRow("Post all of it as a thread") {
                val source = draft.socialSource.toList().map { it.trim() }.filter { it.isNotEmpty() }.joinToString("\n\n")
                save(counter.split(source, counter.linking(copy), if (own) listOf(destination) else all))
            }
            return
        }

        val linking = counter.linking(copy)
        posts.forEachIndexed { i, text ->
            val linked = linking && i == posts.lastIndex
            val count = SocialText.count(text, service, if (linked) counter.link else null)
            LightText((if (posts.size > 1) "${i + 1} of ${posts.size} · " else "Your text · ") + "$count/$limit" + (if (count > limit && !linked) ", too long" else "") +
                (if (i == 0) withPictures else ""), LightTextVariant.Detail, lighten = count <= limit, modifier = pad)
            Preview(text, if (linked) SocialPreview.tag(counter.link) else null) {
                write(if (posts.size > 1) "Post ${i + 1}" else "$whose text", text) { edited ->
                    val list = posts.toMutableList()
                    if (edited.isBlank()) list.removeAt(i) else list[i] = edited.trim()
                    save(list)
                }
            }
        }
        if (support?.linkPlaceholder == null) {
            LightText("Your site adds no link to text you write.", LightTextVariant.Detail, lighten = true, modifier = pad)
        } else {
            CheckRow("Link to the post", copy.linkBack) { Otso.setSocialCopy(id, copy.copy(linkBack = !copy.linkBack)) }
        }
        if (posts.any { !fits(it) }) OptionRow("Split to fit") { save(counter.split(posts.joinToString("\n\n"), linking, if (own) listOf(destination) else all)) }
        OptionRow("Add a post under it") { write("Post ${posts.size + 1}", "") { if (it.isNotBlank()) save(posts + it.trim()) } }
        OptionRow("Go back to your site’s text") { save(emptyList()) }
    }

    private companion object {
        /** The kinds a site shares as their title and text alone. */
        val PLAIN = setOf(PostKind.NOTE, PostKind.ARTICLE, PostKind.PHOTO)
    }
}

/** A post as it will read, in a box, with the link back as a dark tag at its end. Tap to write it. */
@Composable
private fun Preview(text: String, link: String?, onClick: () -> Unit) {
    val colors = LightThemeTokens.colors
    val shown = buildAnnotatedString {
        append(text)
        if (link != null) {
            if (text.isNotEmpty()) append("\n\n")
            withStyle(SpanStyle(background = colors.content, color = colors.background)) { append(" ↗ $link ") }
        }
    }
    Box(
        Modifier.fillMaxWidth().padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.25f.gridUnitsAsDp())
            .border(1.dp, colors.contentSecondary)
            .lightClickable(onClick = onClick)
            .padding(horizontal = 0.75f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp()),
    ) {
        BasicText(shown, style = writingStyle())
    }
}
