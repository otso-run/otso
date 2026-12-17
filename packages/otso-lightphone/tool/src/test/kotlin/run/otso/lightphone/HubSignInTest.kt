package run.otso.lightphone

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class HubSignInTest {
    private fun form(hub: String, token: String) = """
        {"responses":[
          {"item":{"id":"hub","label":"Hub address"},"response":"$hub"},
          {"item":{"id":"token","label":"Token","hidden":true},"response":"$token"}
        ]}
    """.trimIndent()

    @Test
    fun readsTheToolManagerForm() {
        assertEquals(HubSignIn("https://drafts.example.com", "abc123"), HubSignIn.fromForm(form("drafts.example.com/v1/drafts", " abc123 ")))
        assertEquals("abc123", HubSignIn.fromForm(form("https://drafts.example.com", "Bearer abc123"))!!.token)
    }

    @Test
    fun refusesAnIncompleteForm() {
        assertNull(HubSignIn.fromForm(form("", "abc")))
        assertNull(HubSignIn.fromForm(form("drafts.example.com", "")))
        assertNull(HubSignIn.fromForm("not json"))
    }

    @Test
    fun postsToTheSiteBehindTheHub() {
        assertEquals("https://example.com", HubSignIn("https://drafts.example.com", "t").siteURL())
        assertEquals("https://example.com", HubSignIn("https://example.com", "t").siteURL())
        assertEquals("https://blog.example.org", HubSignIn("https://drafts.example.com", "t", "blog.example.org").siteURL())
    }
}
