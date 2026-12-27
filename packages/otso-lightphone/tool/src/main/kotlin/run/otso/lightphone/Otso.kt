package run.otso.lightphone

import com.thelightphone.sdk.LightFileShare
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import run.otso.core.DraftDocs
import run.otso.core.DraftOrder
import run.otso.core.SiteTags
import run.otso.core.Tags
import run.otso.core.DraftHubSignIn
import run.otso.core.Discovery
import run.otso.core.FollowStore
import run.otso.core.FollowedAccount
import run.otso.core.HttpRequest
import run.otso.core.HttpResponse
import run.otso.core.MicropubClient
import run.otso.core.Network
import run.otso.core.OtsoException
import run.otso.core.Payload
import run.otso.core.Post
import run.otso.core.Draft
import run.otso.core.ServerConfig
import run.otso.core.SocialCopy
import run.otso.core.WebUrl
import run.otso.core.Preferences
import run.otso.core.ContentFormat
import run.otso.core.PostKind
import run.otso.core.ReleaseNotes
import java.io.File

/**
 * The tool's one copy of its drafts and sign-in, shared by every screen. [start] runs once, with the tool's private
 * files folder and its Tool Manager share.
 */
object Otso {
    private lateinit var signIns: SignInStore
    private lateinit var share: LightFileShare
    lateinit var store: DraftStore
        private set

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    private val _signIn = MutableStateFlow<HubSignIn?>(null)
    val signIn: StateFlow<HubSignIn?> = _signIn
    private val _drafts = MutableStateFlow<List<DraftSummary>>(emptyList())
    /** The drafts in the list's order ([sort]). */
    val drafts: StateFlow<List<DraftSummary>> = _drafts
    private var all: List<DraftSummary> = emptyList()

    /**
     * How this phone orders the list. Custom is the person's own order, set by dragging drafts by their handles. The
     * order is part of the drafts, so it is the same on every device ([DraftOrder]).
     */
    enum class Sort(val label: String) { Updated("Newest changes first"), Alphabetical("By title, A to Z"), Custom("Your own order") }
    private val _sort = MutableStateFlow(Sort.Updated)
    val sort: StateFlow<Sort> = _sort
    private lateinit var sortFile: File
    private lateinit var orderFile: File
    /** A line about syncing for the list, or null when all is well. */
    private val _problem = MutableStateFlow<String?>(null)
    val problem: StateFlow<String?> = _problem
    private val _syncing = MutableStateFlow(false)
    val syncing: StateFlow<Boolean> = _syncing

    private var started = false
    private var pending: Job? = null
    private var again = false
    private var events: WebSocket? = null
    private var listening = false

    fun start(filesDir: File, fileShare: LightFileShare) {
        if (started) return
        started = true
        CrashLog.install(filesDir)
        signIns = SignInStore(File(filesDir, "hub.json"))
        share = fileShare
        store = DraftStore(File(filesDir, "drafts"))
        sortFile = File(filesDir, "sort.txt")
        orderFile = File(filesDir, "order.txt")
        settingsFile = File(filesDir, "settings.txt")
        loadSettings()
        _sort.value = runCatching { Sort.valueOf(sortFile.readText().trim()) }.getOrDefault(Sort.Updated)
        _signIn.value = signIns.load()
        siteTagsFile = SiteTags(File(filesDir, "site-tags.json"))
        _siteTags.value = _signIn.value?.let { siteTagsFile.load(it.siteURL()) }.orEmpty()
        followsFile = FollowStore(File(filesDir, "follows.json"))
        _follows.value = _signIn.value?.let { followsFile.load(it.siteURL()) }.orEmpty()
        sitePosts = SitePosts(File(filesDir, "posts")) { _posts.value = it }
        baselines = Baselines(File(filesDir, "originals"))
        importSignIn()
        refresh()
        openPosts()
        _signIn.value?.let { signIn -> scope.launch(Dispatchers.IO) { CrashLog.send(signIn) } }
    }

    /**
     * Takes a sign-in sent from the Tool Manager's form on a computer, then removes the form's file, so the token only
     * stays in the tool's private files.
     */
    fun importSignIn(): Boolean {
        if (!started) return false
        val files = share.list(HubSignIn.FORM_PATH).filter { it.isFile }.sortedBy { it.lastModified }
        var found: HubSignIn? = null
        for (file in files) {
            val path = "${HubSignIn.FORM_PATH}/${file.name}"
            share.read(path) { it.readText() }?.let(HubSignIn::fromForm)?.let { found = it }
            share.delete(path)
        }
        val signIn = found ?: return false
        setSignIn(signIn)
        return true
    }

    fun setSignIn(signIn: HubSignIn?) {
        // A new token for the same site keeps its posts.
        val moved = _signIn.value?.siteURL() != signIn?.siteURL()
        _postsProblem.value = null
        if (signIn == null) signIns.clear() else signIns.save(signIn)
        _signIn.value = signIn
        if (moved) openPosts()
        _config.value = null
        _problem.value = null
        tagsJob?.cancel()
        tagsJob = null
        if (signIn == null) siteTagsFile.clear()
        _siteTags.value = signIn?.let { siteTagsFile.load(it.siteURL()) }.orEmpty()
        followsJob?.cancel()
        followsJob = null
        if (signIn == null) followsFile.clear()
        _follows.value = signIn?.let { followsFile.load(it.siteURL()) }.orEmpty()
        stopListening()
        if (signIn != null) { schedule(0); listen() }
    }

    /** Reads the list again, off the main thread: the first time, every draft's document is loaded from storage. */
    fun refresh() {
        scope.launch {
            all = withContext(Dispatchers.IO) { store.drafts() }
            // Without a hub there is nothing to wait for; with one, the order moves over after a sync ([sync]).
            if (_signIn.value == null) adoptOrder()
            // A tag no draft has any more stops hiding the others.
            _filter.value = Tags.active(_filter.value, tags())
            arrange()
        }
    }

    private fun arrange() {
        _drafts.value = when (_sort.value) {
            Sort.Updated -> all
            Sort.Alphabetical -> all.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.heading })
            Sort.Custom -> {
                val byId = all.associateBy { it.id }
                DraftOrder.sorted(places()).mapNotNull { byId[it.id] }
            }
        }
    }

    /** Newest first, then A to Z, then the custom order. */
    fun nextSort() = setSort(Sort.entries[(_sort.value.ordinal + 1) % Sort.entries.size])

    private fun setSort(sort: Sort) {
        _sort.value = sort
        runCatching { sortFile.writeText(sort.name) }
        arrange()
    }

    private fun places() = all.map { DraftOrder.Place(it.id, it.position) }

    /** Moves a draft in the person's own order: right below [above], or right above [below] when nothing is above it. */
    fun move(id: String, above: String?, below: String?) = place { DraftOrder.moving(id, above, below, places()) }

    /** Moves a draft to the top of the person's own order. */
    fun moveToTop(id: String) = place { DraftOrder.movingToTop(id, places()) }

    /** Writes new positions into the drafts, shows the list in that order, and sends them to the other devices. */
    private fun place(positions: () -> Map<String, Double>) {
        adoptOrder()
        keep(positions())
        setSort(Sort.Custom)
        schedule(0)
    }

    private fun keep(positions: Map<String, Double>) {
        for ((id, position) in positions) store.change(id) { DraftDocs.place(it, position) }
        // The list shows the new places at once, before storage is read again.
        all = all.map { draft -> positions[draft.id]?.let { draft.copy(position = it) } ?: draft }
    }

    /**
     * Until 0.9.0 the order was this phone's alone, in order.txt. It moves into the drafts once, unless they were put in
     * an order on another device already.
     */
    private fun adoptOrder() {
        if (!orderFile.exists() || all.isEmpty()) return
        val placed = all.any { draft -> val doc = store.document(draft.id); synchronized(doc) { DraftDocs.isPlaced(doc) } }
        if (!placed) keep(DraftOrder.adopting(runCatching { orderFile.readLines() }.getOrDefault(emptyList()), places()))
        orderFile.delete()
    }

    // The posts on the site, to read, edit and link to.

    private lateinit var sitePosts: SitePosts
    private lateinit var baselines: Baselines
    private var postsJob: Job? = null
    private val _posts = MutableStateFlow<List<Post>>(emptyList())
    /** Every post the site lists, likes and reposts included, newest first. Kept on the phone, so they're here offline. */
    val posts: StateFlow<List<Post>> = _posts
    private val _postsLoading = MutableStateFlow(false)
    val postsLoading: StateFlow<Boolean> = _postsLoading
    /** Why the posts couldn't be fetched, or null when they were. */
    private val _postsProblem = MutableStateFlow<String?>(null)
    val postsProblem: StateFlow<String?> = _postsProblem

    private var opening: Job? = null
    private fun openPosts() {
        postsJob?.cancel()
        postsJob = null
        opening = scope.launch { sitePosts.open(_signIn.value?.siteURL()) }
    }

    /** Fetches the posts that are new on the site; the first time, all of them. */
    fun refreshPosts() {
        val signIn = _signIn.value ?: return
        if (postsJob?.isActive == true) return
        postsJob = scope.launch {
            _postsLoading.value = true
            try {
                opening?.join()
                val client = withContext(Dispatchers.IO) { micropub(signIn.siteURL(), signIn.token) }
                sitePosts.refresh(client, signIn.siteURL())
                _postsProblem.value = null
                CrashLog.step("fetched the site's posts")
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                _postsProblem.value = postProblem(e)
                CrashLog.step("couldn't fetch the site's posts")
            } finally { _postsLoading.value = false }
        }
    }

    /** What went wrong reaching the site, in words for the phone's screen. */
    private fun postProblem(e: Exception): String = when {
        e is OtsoException && (e.status == 401 || e.status == 403) ->
            "Your site didn’t let the token read posts. Make a new token with the create and update scopes, then sign in again."
        e is OtsoException -> e.message ?: "Your site couldn’t send its posts."
        else -> "Can’t reach your site."
    }

    /** The post as it reads on the site now, ready to edit. A post the site no longer has leaves the list. */
    suspend fun fetchPost(post: Post): Draft {
        val signIn = _signIn.value ?: throw OtsoException("Connect your drafts hub first.")
        val site = signIn.siteURL()
        val draft = try {
            withContext(Dispatchers.IO) {
                val page = home(site)
                // The site it's on goes with the draft, so another device signed in elsewhere won't send it there.
                micropub(page, site, signIn.token).source(post.url).copy(accountURL = WebUrl.site(page.url.ifEmpty { site }))
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (e is OtsoException && e.status == 404) {
                if (sitePosts.justSent(post.url)) throw OtsoException("Your site is still publishing this post. Try again in a moment.")
                if (_signIn.value?.siteURL() == site) sitePosts.remove(post.url)
                throw OtsoException("This post isn’t on your site any more.")
            }
            throw OtsoException(postProblem(e))
        }
        if (_signIn.value?.siteURL() == site) sitePosts.put(Post.fromDraft(draft, post.url))
        return draft
    }

    /** The draft already editing this post, begun on any device. */
    fun draftEditing(url: String): String? = all.firstOrNull { it.edits == url }?.id

    /**
     * Makes a draft of a post fetched with [fetchPost], which syncs like any other, and returns its id. A post being
     * edited already keeps its one draft.
     */
    fun edit(post: Draft): String {
        val url = post.editURL ?: throw OtsoException("This post has no address.")
        draftEditing(url)?.let { return it }
        val draft = post.copy(id = store.newId())
        baselines.save(draft.id, draft.editableValues)
        store.add(draft)
        summary(draft.id)?.let { all = listOf(it) + all }
        arrange()
        refresh()
        schedule(0)
        CrashLog.step("began editing a post")
        return draft.id
    }

    /** Drops a draft that still says what its post says, so opening a post to edit it leaves nothing behind. */
    fun dropIfUnchanged(id: String) {
        val original = baselines.load(id) ?: return
        val doc = store.document(id)
        val same = synchronized(doc) { !DraftDocs.isDeleted(doc) && DraftDocs.read(doc, id)?.editableValues == original }
        if (same) delete(id)
    }

    // Tags: a draft's own, and the ones picked to filter the list by.

    /** Every tag the drafts have, most used first. */
    fun tags(): List<String> = Tags.ranked(all.flatMap { it.tags })

    // The tags the site's posts use, kept on the phone so they can be picked offline too.

    private lateinit var siteTagsFile: SiteTags
    private var tagsJob: Job? = null
    private val _siteTags = MutableStateFlow<List<String>>(emptyList())
    /** The tags on the site's posts, most used first, as last fetched. */
    val siteTags: StateFlow<List<String>> = _siteTags

    /** Fetches the site's tags, at most once a day. Until that works, the ones kept from last time stay. */
    fun refreshSiteTags() {
        val signIn = _signIn.value ?: return
        val site = signIn.siteURL()
        if (tagsJob?.isActive == true || !siteTagsFile.due(site)) return
        tagsJob = scope.launch {
            val had = _siteTags.value
            try {
                _siteTags.value = withContext(Dispatchers.IO) {
                    // The first time, they show as they come in.
                    siteTagsFile.refresh(site, micropub(site, signIn.token)) { if (had.isEmpty()) withContext(Dispatchers.Main) { _siteTags.value = it } }
                }
                CrashLog.step("fetched the site's tags")
            } catch (e: CancellationException) { throw e } catch (e: Exception) { CrashLog.step("couldn't fetch the site's tags") }
        }
    }

    // Who the person follows on Bluesky and Mastodon, to mention, kept on the phone too.

    private lateinit var followsFile: FollowStore
    private var followsJob: Job? = null
    private val _follows = MutableStateFlow<List<FollowedAccount>>(emptyList())
    val follows: StateFlow<List<FollowedAccount>> = _follows

    /** Reads who the person follows from the networks' public APIs, at most once a day. */
    fun refreshFollows() {
        val signIn = _signIn.value ?: return
        val site = signIn.siteURL()
        if (followsJob?.isActive == true || !followsFile.due(site)) return
        followsJob = scope.launch {
            try {
                _follows.value = withContext(Dispatchers.IO) {
                    val client = micropub(site, signIn.token)
                    val targets = _config.value?.targets ?: client.configuration().targets
                    followsFile.refresh(site, client, targets, _posts.value)
                }
                CrashLog.step("fetched who to mention")
            } catch (e: CancellationException) { throw e } catch (e: Exception) { CrashLog.step("couldn't fetch who to mention") }
        }
    }

    private val _filter = MutableStateFlow<Set<String>>(emptySet())
    /** The list shows only drafts with all of these tags. */
    val filter: StateFlow<Set<String>> = _filter

    /** Adds [tag] to the filter, or takes it out. */
    fun toggleFilter(tag: String) {
        val on = _filter.value.filter { it.equals(tag, ignoreCase = true) }.toSet()
        _filter.value = if (on.isEmpty()) _filter.value + tag else _filter.value - on
    }

    fun clearFilter() { _filter.value = emptySet() }

    fun setTags(id: String, tags: List<String>) { setMeta(id, "tags", tags); refresh() }

    /** Takes one tag off the draft as it is now, so tags added meanwhile, here or on another device, stay. */
    fun removeTag(id: String, tag: String) = setTags(id, summary(id)?.tags.orEmpty().filterNot { it.equals(tag, ignoreCase = true) })

    /** Adds what was typed or picked, one tag or several with commas between. */
    fun addTags(id: String, text: String) {
        val tags = summary(id)?.tags.orEmpty().joinToString(", ")
        // A tag typed here takes the spelling it already has on the site or in another draft.
        val known = (tags() + _siteTags.value).associateBy { it.lowercase() }
        val typed = text.split(',').joinToString(",") { part -> part.trim().replace("#", "").let { known[it.lowercase()] ?: it } }
        setTags(id, Tags.add(tags, typed).split(','))
    }

    /**
     * Deletes the draft everywhere: it is marked deleted, and the next sync tells the hub and the other devices. A posted
     * draft is marked posted too, so a device that opens it before it hears can't make it a draft again.
     */
    fun delete(id: String, posted: Boolean = false) {
        store.change(id) { if (posted) DraftDocs.post(it) else DraftDocs.delete(it) }
        baselines.delete(id)
        all = all.filter { it.id != id }
        refresh()
        schedule(0)
    }

    /**
     * Posts the draft to the site with Micropub, as the other apps do, then deletes the draft everywhere. A draft that
     * was fetched from a post (it has an edit address) updates that post. Returns the post's address.
     */
    suspend fun publish(id: String): String {
        val signIn = _signIn.value ?: throw OtsoException("Connect your drafts hub first.")
        val doc = store.document(id)
        val draft = synchronized(doc) { DraftDocs.read(doc, id) }?.copy(original = baselines.load(id)) ?: throw OtsoException("This draft is empty.")
        val updating = draft.editURL != null
        if (draft.attachments.any { it.remoteURL == null }) {
            throw OtsoException("This draft has a picture another device hasn’t uploaded yet. Post it from that device.")
        }
        Payload.validate(draft)
        val url = withContext(Dispatchers.IO) {
            val client = micropub(draft.accountURL ?: signIn.siteURL(), signIn.token)
            if (draft.editURL != null) client.update(draft)
            else {
                // The site's thread support carries the post's own Bluesky and Mastodon text.
                val thread = runCatching { client.configuration().thread }.getOrNull() ?: _config.value?.thread
                client.create(draft, Preferences(), thread)
            }
        }
        CrashLog.step("posted a draft")
        delete(id, posted = true)
        // An update keeps the post's address, even if the site answers with another.
        val post = Post.fromDraft(draft, draft.editURL ?: url)
        sitePosts.putSent(post)
        val shared = if (updating) emptyList() else draft.syndication.map { uid -> _config.value?.targets?.firstOrNull { it.uid == uid }?.name ?: uid }
        _posted.value = Posted(post.url, (draft.accountURL ?: signIn.siteURL()).removePrefix("https://").trimEnd('/'), shared, updating, draft.kind.isEditable)
        return url
    }

    /** The site's Micropub endpoint, found from its home page's links. */
    private suspend fun micropub(site: String, token: String) = micropub(home(site), site, token)

    /** The site's home page, whose address is where any redirects led. */
    private suspend fun home(site: String): HttpResponse = Network.transport.send(HttpRequest(site)).also { Network.check(it) }

    private fun micropub(page: HttpResponse, site: String, token: String): MicropubClient {
        val links = Discovery.parse(page.text, page.header("Link"), page.url.ifEmpty { site })
        val endpoint = links["micropub"]?.takeIf { it.startsWith("https://") } ?: throw OtsoException("No Micropub endpoint found on $site.")
        return MicropubClient(endpoint, token)
    }

    /** What the site offers posts: where they can be shared, channels, visibility. Asked once, then kept. */
    private val _config = MutableStateFlow<ServerConfig?>(null)
    val config: StateFlow<ServerConfig?> = _config

    /** [fresh] asks again even when it's known, so what is about to be posted isn't shown by old rules. */
    fun loadConfig(fresh: Boolean = false) {
        val signIn = _signIn.value ?: return
        if (_config.value != null && !fresh) return
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { micropub(signIn.siteURL(), signIn.token).configuration() } }
                .onSuccess { _config.value = it }
        }
    }

    /** The draft as the list shows it, or null while nothing has been typed into it. */
    fun summary(id: String): DraftSummary? { val doc = store.document(id); return synchronized(doc) { DraftText.summary(doc, id) } }

    /** The whole draft, with its post settings, as the other apps read it. */
    fun draft(id: String): Draft? { val doc = store.document(id); return synchronized(doc) { DraftDocs.read(doc, id) } }

    /** Sets one post setting (see [DraftText.setMeta]) and sends it to the other devices. */
    fun setMeta(id: String, key: String, value: Any?) {
        store.change(id) { DraftText.setMeta(it, key, value) }
        _changed.value++
        schedule(0)
    }
    /** Keeps the post's own Bluesky and Mastodon text and sends it to the other devices. */
    fun setSocialCopy(id: String, copy: SocialCopy?) {
        store.change(id) { DraftText.setSocialCopy(it, copy) }
        _changed.value++
        schedule(0)
    }

    /** Counts settings changes, so open screens read the draft again. */
    private val _changed = MutableStateFlow(0)
    val changed: StateFlow<Int> = _changed

    fun setType(id: String, type: String) {
        store.change(id) { doc ->
            DraftText.setType(doc, type)
            // A type that can't be written in the draft's format (an article in plain text) takes the nearest one.
            val kind = PostKind.fromRaw(type) ?: return@change
            val draft = DraftDocs.read(doc, id) ?: return@change
            draft.format.fitted(kind)?.takeIf { it != draft.format }?.let { DraftText.setFormat(doc, it) }
        }
        _changed.value++
        refresh()
        schedule(0)
    }

    /** Sets the format the draft is written in and sends it to the other devices. */
    fun setFormat(id: String, format: ContentFormat) {
        store.change(id) { DraftText.setFormat(it, format) }
        _changed.value++
        schedule(0)
    }

    // This phone's own settings, kept in the tool's files.

    private lateinit var settingsFile: File
    private val _newFormat = MutableStateFlow(ContentFormat.MARKDOWN)
    /** The format new drafts are written in: Markdown unless changed in the settings. */
    val newFormat: StateFlow<ContentFormat> = _newFormat
    private val _smartQuotes = MutableStateFlow(false)
    /** Whether quotes and apostrophes typed curl (“ ” ‘ ’) as they are typed, instead of staying straight. */
    val smartQuotes: StateFlow<Boolean> = _smartQuotes

    /** The size of a draft's text and the height of its lines, in sp. Medium is a little larger than LightOS's Notes. */
    enum class TextSize(val sp: Float, val line: Float) { Small(15f, 19f), Medium(18f, 23f), Large(21f, 27f) }

    private val _textSize = MutableStateFlow(TextSize.Medium)
    val textSize: StateFlow<TextSize> = _textSize

    private fun loadSettings() {
        val lines = runCatching { settingsFile.readLines() }.getOrDefault(emptyList())
            .mapNotNull { line -> line.split('=', limit = 2).takeIf { it.size == 2 }?.let { it[0].trim() to it[1].trim() } }.toMap()
        _newFormat.value = ContentFormat.entries.firstOrNull { it.name == lines["format"] } ?: ContentFormat.MARKDOWN
        _smartQuotes.value = lines["smart-quotes"] == "on"
        _textSize.value = TextSize.entries.firstOrNull { it.name == lines["text-size"] } ?: TextSize.Medium
        notesSeen = lines["notes-seen"]
        _news.value = ReleaseNotes.unseen(releaseNotes, BuildInfo.VERSION, notesSeen)
    }

    private fun saveSettings() {
        runCatching { settingsFile.writeText("format=${_newFormat.value.name}\nsmart-quotes=${if (_smartQuotes.value) "on" else "off"}\ntext-size=${_textSize.value.name}\n" + notesSeen?.let { "notes-seen=$it\n" }.orEmpty()) }
    }

    fun setNewFormat(format: ContentFormat) { _newFormat.value = format; saveSettings() }
    fun setSmartQuotes(on: Boolean) { _smartQuotes.value = on; saveSettings() }
    fun setTextSize(size: TextSize) { _textSize.value = size; saveSettings() }

    /** What changed in each version, newest first, from release-notes.md. */
    val releaseNotes: List<ReleaseNotes> by lazy {
        // The tool's own class loader, on the main thread.
        val file = Thread.currentThread().contextClassLoader?.getResourceAsStream("release-notes.md")
        ReleaseNotes.parse(file?.bufferedReader()?.use { it.readText() }.orEmpty())
    }
    private var notesSeen: String? = null
    private val _news = MutableStateFlow<List<ReleaseNotes>>(emptyList())
    /** The release notes to show over the list, the first time a new version is opened. */
    val news: StateFlow<List<ReleaseNotes>> = _news
    fun newsRead() { notesSeen = BuildInfo.VERSION; _news.value = emptyList(); saveSettings() }

    /** What was just posted, for the list to say so; null once the confirmation has been read. */
    data class Posted(val url: String, val site: String, val shared: List<String>, val updated: Boolean = false, val editable: Boolean = false)
    private val _posted = MutableStateFlow<Posted?>(null)
    val posted: StateFlow<Posted?> = _posted
    fun donePosting() { _posted.value = null }

    /** Set to leave the tool from a screen above the list: each screen goes back in turn, and the list closes the tool. */
    private val _leaving = MutableStateFlow(false)
    val leaving: StateFlow<Boolean> = _leaving
    fun leave(on: Boolean) { _leaving.value = on }

    /** Syncs soon; several changes in a row make one round. */
    fun schedule(after: Long = 500) {
        if (_signIn.value == null) return
        if (_syncing.value) { again = true; return }
        pending?.cancel()
        pending = scope.launch { delay(after); sync() }
    }

    private suspend fun sync() {
        val signIn = _signIn.value ?: return
        _syncing.value = true
        try {
            val changed = withContext(Dispatchers.IO) { store.sync(signIn.hub()) }
            _problem.value = null
            if (changed) refresh()
            if (orderFile.exists()) {
                all = withContext(Dispatchers.IO) { store.drafts() }
                adoptOrder()
                again = !orderFile.exists()
            }
        } catch (e: CancellationException) { throw e } catch (e: DraftHubSignIn) {
            _problem.value = "The hub didn’t accept the token. Sign in again."
        } catch (e: Exception) {
            _problem.value = "Offline. Drafts sync when the hub can be reached."
        } finally {
            _syncing.value = false
        }
        refresh()
        if (again) { again = false; schedule() }
    }

    // While the list is open, the hub says when any draft changes anywhere.

    fun listen() {
        listening = true
        val signIn = _signIn.value ?: return
        if (events != null) return
        val request = runCatching {
            Request.Builder().url(signIn.hub().eventsURL().replaceFirst("ws", "http")).header("Authorization", "Bearer ${signIn.token}").build()
        }.getOrElse { _problem.value = "The hub address isn’t valid."; return }
        events = LiveEditor.http.newWebSocket(request, object : WebSocketListener() {
            // Connecting again after an outage: what changed meanwhile, here or elsewhere, is synced now.
            override fun onOpen(webSocket: WebSocket, response: Response) { scope.launch { schedule(0) } }
            override fun onMessage(webSocket: WebSocket, text: String) { scope.launch { schedule(300) } }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { scope.launch { retry(webSocket) } }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { scope.launch { retry(webSocket) } }
        })
    }

    private suspend fun retry(socket: WebSocket) {
        if (events !== socket) return
        events = null
        delay(15_000)
        if (listening) listen()
    }

    fun stopListening() {
        listening = false
        events?.close(1000, null)
        events = null
    }
}
