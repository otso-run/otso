package run.otso.voice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.os.PowerManager

/**
 * Keeps the microphone and the tool running with the phone locked. Android silences the microphone of an app that isn't
 * on screen unless it has a foreground service of the microphone type, started while the app was on screen. The
 * recording itself stays in the tool; this only runs beside it. LightOS doesn't show the notification Android requires.
 */
internal class MicrophoneService : Service() {
    private var awake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            startForeground(NOTIFICATION, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } catch (e: RuntimeException) {
            // Not allowed now. Voice typing still works while the tool is on screen.
            LockScreen.microphoneRefused("$e")
            stopSelf()
            return START_NOT_STICKY
        }
        // Recognizing speech needs the processor awake, not only the microphone.
        if (awake == null) {
            awake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "otso:voice")
                .apply { setReferenceCounted(false); acquire() }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        awake?.release()
        awake = null
        super.onDestroy()
    }

    private fun notification(): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Voice typing", NotificationManager.IMPORTANCE_LOW),
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Voice typing")
            .setContentIntent(LockScreen.openTool(this))
            .setOngoing(true)
            .build()
    }

    private companion object {
        const val NOTIFICATION = 7101
        const val CHANNEL = "voice"
    }
}
