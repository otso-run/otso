package run.otso.voice

import android.content.ContentProvider
import android.content.ContentValues
import android.net.Uri

/** Android creates providers before anything else in the tool runs, which is how [LockScreen] gets its context. */
internal class StartProvider : ContentProvider() {
    override fun onCreate(): Boolean {
        context?.applicationContext?.let(LockScreen::attach)
        return true
    }

    override fun query(uri: Uri, projection: Array<String>?, selection: String?, args: Array<String>?, order: String?) = null
    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, args: Array<String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<String>?) = 0
}
