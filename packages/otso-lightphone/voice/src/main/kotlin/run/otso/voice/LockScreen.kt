package run.otso.voice

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock

/**
 * The open draft on LightOS's lock screen, and the microphone while the phone is locked.
 *
 * The lock screen shows one thing a tool can offer: a media session, with its controls and two lines that open the
 * tool when tapped. So the draft is shown as one. LightOS picks the buttons: Pause while the session plays, and Stop,
 * with Play if the session takes it, while it's paused. Call everything here on the main thread.
 */
@SuppressLint("StaticFieldLeak") // The application's context, which lives as long as the process.
object LockScreen {
    enum class Mode {
        /** A draft is open and nothing is recording: Stop takes it off the lock screen. */
        Open,
        /** The microphone is on: Pause. */
        Listening,
        /** The microphone is off and can come back from the lock screen: Stop and Play. */
        Paused,
    }

    interface Controls {
        fun pause()
        fun resume()
        fun stop()
    }

    /** Told when Android won't keep the microphone on with the phone locked. */
    var onProblem: ((String) -> Unit)? = null

    private var context: Context? = null
    private var session: MediaSession? = null
    private var microphone = false

    internal fun attach(application: Context) { context = application }

    /** Puts the draft on the lock screen, or updates it. LightOS shows [heading] over [title]. */
    fun show(mode: Mode, heading: String, title: String, controls: Controls) {
        val context = context ?: return
        val session = session ?: MediaSession(context, "otso-draft").also {
            it.setSessionActivity(openTool(context))
            // How LightOS tells speech from music, which decides the buttons beside Pause.
            it.setExtras(Bundle().apply { putString("com.thelightphone.audio.USAGE", "speech") })
            session = it
        }
        session.setCallback(object : MediaSession.Callback() {
            override fun onPause() = controls.pause()
            override fun onPlay() = controls.resume()
            override fun onStop() = controls.stop()
        }, Handler(Looper.getMainLooper()))
        session.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_ARTIST, heading)
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .build(),
        )
        val state = if (mode == Mode.Listening) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        val actions = PlaybackState.ACTION_STOP or when (mode) {
            Mode.Open -> 0L
            Mode.Listening -> PlaybackState.ACTION_PAUSE
            Mode.Paused -> PlaybackState.ACTION_PLAY
        }
        session.setPlaybackState(
            PlaybackState.Builder()
                .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, if (mode == Mode.Listening) 1f else 0f, SystemClock.elapsedRealtime())
                .setActions(actions)
                .build(),
        )
        session.isActive = true
    }

    /** Takes the draft off the lock screen. */
    fun hide() {
        session?.release()
        session = null
    }

    /** Lets the microphone go on when the phone locks. Only works while the tool is on screen. */
    fun keepMicrophone() {
        val context = context ?: return
        if (microphone) return
        microphone = true
        runCatching { context.startService(Intent(context, MicrophoneService::class.java)) }
            .onFailure { microphoneRefused("$it") }
    }

    /** The service couldn't take the microphone; the next [keepMicrophone] tries again. */
    internal fun microphoneRefused(why: String) {
        microphone = false
        onProblem?.invoke(why)
    }

    fun releaseMicrophone() {
        if (!microphone) return
        microphone = false
        context?.let { it.stopService(Intent(it, MicrophoneService::class.java)) }
    }

    /** Brings the tool back as it was, with the draft still open. */
    internal fun openTool(context: Context): PendingIntent? =
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
            PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
}
