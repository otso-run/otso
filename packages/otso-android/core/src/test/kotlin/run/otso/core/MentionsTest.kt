package run.otso.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MentionsTest {
    @get:Rule val folder = TemporaryFolder()
    private val follows = listOf(
        FollowedAccount("bluesky", "zed.example", "Alice Zed"), FollowedAccount("bluesky", "alice.example", "Alice"),
        FollowedAccount("mastodon", "alice@social.example", "Alice"),
    )

    @Test fun findsTheMentionBeingTyped() {
        assertEquals("ali", Mentions.query("Thanks @ali", 11)?.text)
        assertEquals("alice@exa", Mentions.query("cc (@alice@exa", 14)?.text)
        assertEquals("", Mentions.query("@", 1)?.text)
        assertNull(Mentions.query("mail me@example.com", 19))
        assertNull(Mentions.query("@alice hi", 9))
    }

    @Test fun suggestsHandlesThenNames() {
        assertEquals(listOf("alice.example", "zed.example"), Mentions.matching("ali", follows, listOf(SocialService.BLUESKY)).map { it.handle })
        assertEquals(3, Mentions.matching("ali", follows).size)
        assertTrue(Mentions.suggestions("@alice.example", 14, follows).isEmpty())
    }

    @Test fun insertsAHandleWithASpace() {
        val text = "Thanks @ali for this"
        val edit = Mentions.suggestions(text, 11, follows).first().edit
        assertEquals("Thanks @alice.example for this", edit.apply(text))
        assertEquals("Thanks @alice.example ".length, edit.caret)
        assertEquals("Hi @alice.example ", Mentions.suggestions("Hi @al", 6, follows).first().edit.apply("Hi @al"))
    }

    @Test fun recognisesAccounts() {
        assertEquals(SocialAccount(SocialService.BLUESKY, "me.example"), SocialAccount.of("https://bsky.app/profile/me.example/post/3k"))
        assertEquals(SocialAccount(SocialService.MASTODON, "me", "https://mastodon.example"), SocialAccount.of("https://mastodon.example/@me/1131"))
        assertNull(SocialAccount.of("https://example.com/2026/post"))
        val post = Post(url = "https://example.com/1", kind = PostKind.NOTE, syndication = listOf("https://mastodon.example/@me/1"))
        assertEquals("me", SocialAccount.find(SocialService.MASTODON, emptyList(), listOf(post))?.handle)
    }

    private val networks = Transport { request ->
        val q = query(request.url)
        when {
            "getFollows" in request.url && q["cursor"] == null -> ok(request, """{"follows":[{"handle":"b.example","displayName":"Bee"},{"handle":"handle.invalid"}],"cursor":"c1"}""")
            "getFollows" in request.url -> ok(request, """{"follows":[{"handle":"a.example","displayName":""}]}""")
            "lookup" in request.url -> ok(request, """{"id":"42"}""")
            q["max_id"] != null -> ok(request, """[{"acct":"far@other.example","display_name":"Far"}]""")
            else -> HttpResponse(200, request.url, mapOf("Link" to listOf("""<https://social.example/api/v1/accounts/42/following?max_id=7>; rel="next", <https://social.example/x>; rel="prev"""")), """[{"acct":"near","display_name":"Near"}]""".toByteArray())
        }
    }

    @Test fun readsFollowsFromBothNetworks() = blocking {
        val bluesky = SocialFollows.fetch(SocialAccount(SocialService.BLUESKY, "me.example"), transport = networks)
        assertEquals(listOf("b.example" to "Bee", "a.example" to "a.example"), bluesky.map { it.handle to it.name })
        val mastodon = SocialFollows.fetch(SocialAccount(SocialService.MASTODON, "me", "https://social.example"), transport = networks)
        assertEquals(listOf("near@social.example", "far@other.example"), mastodon.map { it.handle })
    }

    @Test fun keepsFollowsForADay() = blocking {
        val store = FollowStore(folder.root.resolve("follows.json"))
        val me = "https://example.com/"
        var asked = 0
        val client = MicropubClient("https://example.com/micropub", "t", Transport { asked++; ok(it, """{"items":[]}""") })
        val posts = listOf(Post(url = "https://example.com/1", kind = PostKind.NOTE, syndication = listOf("https://bsky.app/profile/me.example/post/1", "https://social.example/@me/1")))
        assertTrue(store.due(me))
        assertEquals(4, store.refresh(me, client, emptyList(), posts, now = 1_000_000_000_000, transport = networks).size)
        assertEquals(0, asked)
        assertFalse(store.due(me, 1_000_000_000_000 + 3_600_000))
        assertTrue(store.due(me, 1_000_000_000_000 + 90_000_000))
        assertTrue(store.load("https://other.example/").isEmpty())
        // A network that can't be reached keeps who is here.
        val down = Transport { ok(it, "no", 500) }
        assertEquals(4, store.refresh(me, client, emptyList(), posts, now = 1_000_000_000_000 + 90_000_000, transport = down).size)
    }
}
