package run.otso.lightphone

import android.content.ClipData
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import com.thelightphone.sdk.SealedLightActivity
import com.thelightphone.sdk.SimpleLightScreen
import com.thelightphone.sdk.textentry.LightTextEditResult
import com.thelightphone.sdk.ui.LightBarButton
import com.thelightphone.sdk.ui.LightBottomBar
import com.thelightphone.sdk.ui.LightIcons
import com.thelightphone.sdk.ui.LightLazyScrollView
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
import run.otso.core.ContentFormat
import run.otso.core.Draft
import run.otso.core.Html
import run.otso.core.Post
import run.otso.core.PostKind
import java.text.DateFormat
import java.util.Date

/** The post's kind and date, as a line under its title. */
private fun detail(post: Post): String = listOfNotNull(
    post.kind.title,
    post.published?.let { DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(it)) },
    if (post.isDraft) "Draft on your site" else null,
).joinToString(" · ")

/** Copies a post's address, to paste in a draft. */
@Composable
internal fun rememberCopyLink(): (String) -> Unit {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    return { url -> scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("Post link", url))) } }
}

/**
 * The posts on the site, newest first, to read, edit and link to. They're kept on the phone, so the list works offline.
 * Likes and reposts are left out: they have no text of their own. Hold a post to copy its link.
 */
class PostsScreen(private val sealedActivity: SealedLightActivity) : SimpleLightScreen<Unit>(sealedActivity) {
    private var query by mutableStateOf("")
    private var copied by mutableStateOf(false)

    override fun willShow() {
        CrashLog.step("posts shown")
        copied = false
        Otso.refreshPosts()
    }

    private fun search() {
        editText(title = "Search posts", text = query, singleLine = true, autoCapitalize = false, submitLabel = "SEARCH") { result ->
            if (result is LightTextEditResult.Submitted) query = result.text.trim()
        }
    }

    @Composable
    override fun Content() {
        val leaving by Otso.leaving.collectAsState()
        LaunchedEffect(leaving) { if (leaving) goBack() }
        val all by Otso.posts.collectAsState()
        val loading by Otso.postsLoading.collectAsState()
        val problem by Otso.postsProblem.collectAsState()
        val signIn by Otso.signIn.collectAsState()
        val drafts by Otso.drafts.collectAsState()
        val editing = remember(drafts, all) { all.mapNotNull { post -> post.url.takeIf { Otso.draftEditing(it) != null } }.toSet() }
        val posts = remember(all, query) { all.filter { it.kind != PostKind.LIKE && it.kind != PostKind.REPOST && it.matches(query) } }
        val copyLink = rememberCopyLink()
        val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text("Posts"),
                )
                val note = when {
                    copied -> "Link copied. Hold in a draft’s text to paste it."
                    signIn == null -> "Tap the gear on the drafts list to connect your site."
                    problem != null -> problem
                    loading && all.isEmpty() -> "Getting your posts…"
                    else -> null
                }
                note?.let { LightText(it, LightTextVariant.Detail, lighten = true, modifier = pad) }
                if (query.isNotEmpty()) {
                    LightText(
                        "${posts.size} with “$query”. Tap to show all.", LightTextVariant.Detail, maxLines = 2, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.fillMaxWidth().lightClickable { query = "" }.then(pad),
                    )
                }
                if (posts.isEmpty()) {
                    Column(Modifier.weight(1f)) {
                        if (!loading && signIn != null && (problem == null || query.isNotEmpty())) {
                            LightText(if (query.isEmpty()) "No posts yet." else "No posts match.", LightTextVariant.Copy, lighten = true, modifier = pad)
                        }
                    }
                } else {
                    val list = Modifier.weight(1f).fillMaxWidth()
                    // A new search, or none, starts at the top.
                    key(query) {
                        LightLazyScrollView(list, uniformItemHeightGridUnits = ROW) {
                            items(posts, key = { it.url }) { post ->
                                Column(
                                    Modifier.fillMaxWidth().height(ROW.gridUnitsAsDp())
                                        .pointerInput(post.url) {
                                            detectTapGestures(
                                                onTap = { navigateTo({ PostScreen(it, post.url) }) },
                                                onLongPress = { sealedActivity.vibrator.click(); copyLink(post.url); copied = true },
                                            )
                                        }
                                        .padding(horizontal = 1f.gridUnitsAsDp()),
                                    verticalArrangement = Arrangement.Center,
                                ) {
                                    LightText(post.displayTitle.lineSequence().first(), LightTextVariant.Copy, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    LightText(
                                        if (post.url in editing) "Editing · ${detail(post)}" else detail(post),
                                        LightTextVariant.Detail, lighten = true, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
                LightBottomBar(listOf(LightBarButton.LightIcon(LightIcons.SEARCH, onClick = { search() }, contentDescription = "Search posts")))
            }
        }
    }

    private companion object { const val ROW = 4f }
}

/**
 * One post, to read as it is on the site now. EDIT makes a draft of it, which syncs to the other devices and updates the
 * post when it's sent; a draft that already edits the post opens instead.
 */
class PostScreen(
    sealedActivity: SealedLightActivity, private val url: String,
    /** Goes on to the editor as soon as the post has been read from the site. */
    private var edit: Boolean = false,
) : SimpleLightScreen<Unit>(sealedActivity) {
    /** Counts the times the screen has shown, so the post is read again after it was edited. */
    private var shown by mutableIntStateOf(0)

    override fun willShow() { shown++ }

    private fun open(id: String) = navigateTo({ EditorScreen(it, id, typing = true) })

    @Composable
    override fun Content() {
        val leaving by Otso.leaving.collectAsState()
        LaunchedEffect(leaving) { if (leaving) goBack() }
        val posted by Otso.posted.collectAsState()
        posted?.let { return PostedNotice(it, back = "Back to the post", edit = null) { Otso.leave(true) } }
        val posts by Otso.posts.collectAsState()
        val drafts by Otso.drafts.collectAsState()
        var last by remember { mutableStateOf(posts.firstOrNull { it.url == url }) }
        val post = posts.firstOrNull { it.url == url }?.also { last = it } ?: last
        var source by remember { mutableStateOf<Draft?>(null) }
        var problem by remember { mutableStateOf<String?>(null) }
        var copied by remember { mutableStateOf(false) }
        val underway = remember(drafts, shown) { Otso.draftEditing(url) }
        val editable = post?.kind?.isEditable == true
        LaunchedEffect(shown) {
            val current = post ?: return@LaunchedEffect
            if (!current.kind.isEditable) return@LaunchedEffect
            source = null
            problem = null
            try {
                val fetched = Otso.fetchPost(current)
                source = fetched
                if (edit) { edit = false; open(Otso.edit(fetched)) }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { problem = e.message }
        }
        val copyLink = rememberCopyLink()
        val pad = Modifier.padding(horizontal = 1f.gridUnitsAsDp(), vertical = 0.5f.gridUnitsAsDp())
        Themed {
            Column(Modifier.fillMaxSize().background(LightThemeTokens.colors.background)) {
                LightTopBar(
                    leftButton = LightBarButton.LightIcon(LightIcons.BACK, onClick = { goBack() }),
                    center = LightTopBarCenter.Text(post?.kind?.title ?: "Post"),
                )
                val note = when {
                    copied -> "Link copied. Hold in a draft’s text to paste it."
                    underway != null -> "You’re editing this post. What’s below is on your site now."
                    problem != null -> problem
                    post != null && !editable -> "${post.kind.title} posts can’t be edited on the phone yet."
                    source == null -> "Getting the latest from your site…"
                    else -> null
                }
                note?.let { LightText(it, LightTextVariant.Detail, lighten = true, modifier = pad) }
                LightScrollView(Modifier.weight(1f).fillMaxWidth()) {
                    if (post != null) {
                        val title = source?.title ?: post.name
                        if (title.isNotBlank()) LightText(title, LightTextVariant.Heading, modifier = pad)
                        LightText(detail(post), LightTextVariant.Detail, lighten = true, modifier = pad)
                        if (post.target.isNotEmpty()) LightText(post.target.removePrefix("https://"), LightTextVariant.Detail, lighten = true, modifier = pad)
                        val text = source?.let { from ->
                            when (from.format) {
                                ContentFormat.HTML -> AnnotatedString(Html.text(from.content))
                                ContentFormat.MARKDOWN -> markdown(from.content, LightThemeTokens.colors.contentSecondary)
                                ContentFormat.PLAIN -> AnnotatedString(from.content)
                            }
                        } ?: AnnotatedString(post.text)
                        BasicText(
                            text, modifier = pad,
                            style = LightThemeTokens.typography.paragraph.copy(
                                color = LightThemeTokens.colors.content, fontSize = 15.sp, lineHeight = 19.sp, letterSpacing = 0.sp,
                            ),
                        )
                        if (post.categories.isNotEmpty()) {
                            LightText(post.categories.joinToString(", "), LightTextVariant.Detail, lighten = true, modifier = pad)
                        }
                    }
                }
                LightBottomBar(listOf(
                    LightBarButton.Text("COPY LINK", onClick = { copyLink(url); copied = true }),
                    when {
                        underway != null -> LightBarButton.Text("RESUME", onClick = { open(underway) })
                        // Offline, or the site didn't answer: the post can't be changed until its text has been read.
                        problem != null -> LightBarButton.Text("TRY AGAIN", onClick = { shown++ })
                        editable -> LightBarButton.Text("EDIT", enabled = source != null, onClick = { source?.let { open(Otso.edit(it)) } })
                        else -> null
                    },
                ))
            }
        }
    }
}
