package run.otso.lightphone

import com.thelightphone.sdk.EntryPoint
import com.thelightphone.sdk.LightEntryPoint
import com.thelightphone.toolmanager.ClientLeafNode
import com.thelightphone.toolmanager.ClientToolManifest
import com.thelightphone.toolmanager.FormItem
import com.thelightphone.toolmanager.FormSpec
import kotlinx.coroutines.launch

@EntryPoint
object ToolEntryPoint : LightEntryPoint {
    /**
     * The Tool Manager shows a sign-in form on the computer, so the hub's address and token can be pasted there
     * instead of typed on the phone. Its answers arrive as a file that the tool reads and then deletes.
     */
    override fun getToolManagerManifest() = ClientToolManifest(
        title = "Otso Drafts",
        roots = listOf(
            ClientLeafNode(
                FormSpec(
                    label = "Sign in",
                    path = HubSignIn.FORM_PATH,
                    headerText = "Your drafts hub’s address, and a token from your site’s account page with the create and update scopes.",
                    items = listOf(
                        FormItem(id = HubSignIn.FIELD_URL, label = "Hub address", hint = "drafts.example.com", required = true),
                        FormItem(id = HubSignIn.FIELD_TOKEN, label = "Token", hidden = true, required = true),
                        FormItem(id = HubSignIn.FIELD_SITE, label = "Site to post to (if not the hub’s address without drafts.)", hint = "example.com", required = false),
                    ),
                    buttonText = "Sign in",
                )
            )
        ),
    )

    override suspend fun onToolManagerDataUpdate() {
        super.onToolManagerDataUpdate()
        // When the tool isn't open, the list picks the form up the next time it shows.
        Otso.scope.launch { Otso.importSignIn() }
    }
}
