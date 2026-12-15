package run.otso.lightphone

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import run.otso.core.DraftHub
import java.io.File

/** Where the drafts hub is, and the token it accepts: one the site makes with the `create` scope. */
@Serializable
data class HubSignIn(val url: String, val token: String) {
    fun hub(): DraftHub = DraftHub(url, { token })

    companion object {
        /** The Tool Manager form's folder and field ids. */
        const val FORM_PATH = "sign-in"
        const val FIELD_URL = "hub"
        const val FIELD_TOKEN = "token"

        /**
         * A sign-in from the Tool Manager's form, which uploads its answers as JSON:
         * `{"responses":[{"item":{"id":"hub",...},"response":"..."},...]}`. Null when it lacks either answer.
         */
        fun fromForm(json: String): HubSignIn? {
            val answers = runCatching {
                Json.parseToJsonElement(json).jsonObject["responses"]!!.jsonArray.associate { entry ->
                    val o = entry.jsonObject
                    (o["item"] as JsonObject)["id"]!!.jsonPrimitive.content to o["response"]!!.jsonPrimitive.content.trim()
                }
            }.getOrNull() ?: return null
            val url = answers[FIELD_URL]?.takeIf { it.isNotEmpty() }?.let(DraftHub::normalize) ?: return null
            val token = answers[FIELD_TOKEN]?.removePrefix("Bearer ")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            return HubSignIn(url, token)
        }
    }
}

/** Keeps the sign-in in the tool's private files, never in the folder the Tool Manager can read. */
class SignInStore(private val file: File) {
    fun load(): HubSignIn? = runCatching { Json.decodeFromString<HubSignIn>(file.readText()) }.getOrNull()

    fun save(signIn: HubSignIn) {
        val temp = File(file.parentFile, file.name + ".tmp")
        temp.writeText(Json.encodeToString(HubSignIn.serializer(), signIn))
        if (!temp.renameTo(file)) { file.delete(); temp.renameTo(file) }
    }

    fun clear() { file.delete() }
}
