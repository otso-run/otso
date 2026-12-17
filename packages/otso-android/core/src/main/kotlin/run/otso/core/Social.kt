package run.otso.core

import java.net.URI

/** A network where a post can be liked or reposted natively, when the site makes the like or repost there. */
enum class SocialNetwork(val title: String) {
    BLUESKY("Bluesky"), MASTODON("Mastodon");

    /** The server's syndication targets on this network, judged by name and uid. */
    fun targets(targets: List<SyndicationTarget>): List<SyndicationTarget> {
        val words = if (this == BLUESKY) listOf("bluesky", "bsky") else listOf("mastodon", "fediverse", "fedi", "activitypub")
        return targets.filter { target ->
            val text = "${target.name} ${target.uid}".lowercase()
            words.any { it in text } || (this == MASTODON && runCatching { URI(target.uid) }.getOrNull()?.let { it.host != null && postPath(it.rawPath.orEmpty(), profile = true) } == true)
        }
    }

    companion object {
        private val blueskyPost = Regex("^/profile/[^/]+/post/[A-Za-z0-9._:~-]+/?$")
        private val fediversePosts = listOf(
            Regex("^/@[^/]+/(statuses/)?[A-Za-z0-9]+/?$"),
            Regex("^/users/[^/]+/statuses/[A-Za-z0-9]+/?$"),
            Regex("^/(notice|objects|notes)/[A-Za-z0-9-]+/?$"),
        )
        private val fediverseProfile = Regex("^/@[^/]+/?$")

        private fun postPath(path: String, profile: Boolean = false) = fediversePosts.any { it.matches(path) } || (profile && fediverseProfile.matches(path))

        /**
         * The network a link to one post belongs to: a Bluesky post on bsky.app, or a fediverse post
         * (Mastodon and GoToSocial, Pleroma and Akkoma, Misskey). Any other link, and a profile, is null.
         */
        fun ofPost(value: String): SocialNetwork? {
            val uri = runCatching { URI(value.trim()) }.getOrNull() ?: return null
            if (uri.scheme != "https") return null
            val host = uri.host?.lowercase() ?: return null
            val path = uri.rawPath.orEmpty()
            if (host == "bsky.app" || host == "www.bsky.app") return if (blueskyPost.matches(path)) BLUESKY else null
            return if (postPath(path)) MASTODON else null
        }
    }
}

/** The network the draft's link is a post on. */
val Draft.socialNetwork: SocialNetwork? get() = SocialNetwork.ofPost(target)

/**
 * Turns the draft into a like or repost of its link, copied only to the network the link's post is on,
 * so the site likes or reposts it there. Words, a title and photos don't belong on a like, so they go.
 */
fun Draft.asActivity(kind: PostKind, targets: List<SyndicationTarget>, preferences: Preferences = Preferences()): Draft {
    val network = socialNetwork
    var d = prepared(kind, preferences).copy(title = "", content = "", attachments = emptyList(), fields = fields - "summary" - "photo-url", socialCopy = null)
    if (network != null && (d.visibility.isEmpty() || d.visibility == "public")) d = d.copy(syndication = network.targets(targets).map { it.uid })
    return d
}
