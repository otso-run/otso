package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SocialTest {
    @Test fun postLinks() {
        assertEquals(SocialNetwork.BLUESKY, SocialNetwork.ofPost("https://bsky.app/profile/someone.example.com/post/3abc"))
        assertEquals(SocialNetwork.MASTODON, SocialNetwork.ofPost("https://social.example.org/@someone/1099"))
        assertEquals(SocialNetwork.MASTODON, SocialNetwork.ofPost("https://social.example.org/@someone@other.example/1099"))
        assertEquals(SocialNetwork.MASTODON, SocialNetwork.ofPost("https://pleroma.example/notice/AbC123"))
        assertNull(SocialNetwork.ofPost("https://bsky.app/profile/someone.example.com"))
        assertNull(SocialNetwork.ofPost("https://social.example.org/@someone"))
        assertNull(SocialNetwork.ofPost("https://example.com/2026/12/post"))
        assertNull(SocialNetwork.ofPost("http://social.example.org/@someone/1099"))
    }

    @Test fun activityKeepsOnlyTheMatchingNetwork() {
        val targets = listOf(SyndicationTarget("bluesky", "Bluesky"), SyndicationTarget("https://social.example.org/@me", "@me"), SyndicationTarget("mastodon", "Mastodon"))
        var d = Draft(kind = PostKind.BOOKMARK, target = "https://bsky.app/profile/someone.example.com/post/3abc", title = "Someone on Bluesky", content = "Shared text", syndication = listOf("mastodon"))
        d = d.asActivity(PostKind.LIKE, targets)
        assertEquals(PostKind.LIKE, d.kind)
        assertEquals(listOf("bluesky"), d.syndication)
        assertEquals("", d.title)
        assertEquals("", d.content)
        d = d.copy(target = "https://other.example/@friend/42").asActivity(PostKind.REPOST, targets)
        assertEquals(listOf("https://social.example.org/@me", "mastodon"), d.syndication)
        d = d.copy(visibility = "private", syndication = emptyList()).asActivity(PostKind.LIKE, targets)
        assertEquals(emptyList<String>(), d.syndication)
        val p = Payload.create(d.copy(visibility = ""), Preferences())["properties"].obj!!
        assertNull(p["name"])
    }
}
