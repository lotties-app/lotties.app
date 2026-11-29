package app.lotties.app.wake

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.text.format.DateFormat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.util.Date

/**
 * The permanent notification of a listening session (docs/design/51-wake-word.md section 3.1): what the service is
 * doing, with Pause 30 min (or Resume) and Stop. Generic text only, the same on the lock screen (public): never an
 * entry, an amount or a name. Tapping it opens the app.
 */
class WakeNotifier(private val service: Service, private val strings: Context, private val pauseMinutes: Int) {
    enum class Kind { STARTING, LISTENING, PAUSED_USER, PAUSED_CALL, PAUSED_MICROPHONE }

    private val manager = NotificationManagerCompat.from(service)
    private var shown: Pair<Kind, Long?>? = null

    /**
     * Whether the person can see the notification: notifications on for the app (POST_NOTIFICATIONS on Android 13+)
     * and our channel not blocked. Listening never goes on unseen: the service stops when this turns false.
     */
    fun visible(): Boolean = visible(service)

    fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel =
            NotificationChannel(CHANNEL_ID, strings.getString(R.string.wake_channel_name), NotificationManager.IMPORTANCE_LOW)
        channel.description = strings.getString(R.string.wake_channel_description)
        channel.setShowBadge(false)
        channel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        service.getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }

    fun build(kind: Kind, pausedUntilWall: Long?): Notification {
        val text =
            when (kind) {
                Kind.STARTING -> strings.getString(R.string.wake_state_starting)
                Kind.LISTENING -> strings.getString(R.string.wake_state_listening)
                Kind.PAUSED_USER ->
                    strings.getString(
                        R.string.wake_state_paused_until,
                        DateFormat.getTimeFormat(strings).format(Date(pausedUntilWall ?: System.currentTimeMillis())),
                    )
                Kind.PAUSED_CALL -> strings.getString(R.string.wake_state_paused_call)
                Kind.PAUSED_MICROPHONE -> strings.getString(R.string.wake_state_paused_microphone)
            }
        val builder =
            NotificationCompat.Builder(service, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_wake_notification)
                .setContentTitle(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                // Android 14+ lets the person swipe a foreground service notification away: the service posts it again.
                .setDeleteIntent(action(LottiesWakeService.ACTION_DISMISSED, 4))
        openApp()?.let(builder::setContentIntent)
        if (kind == Kind.PAUSED_USER) {
            // Resuming opens the microphone again: only on an unlocked phone (Android 12+; ignored before).
            builder.addAction(
                NotificationCompat.Action.Builder(0, strings.getString(R.string.wake_action_resume), action(LottiesWakeService.ACTION_RESUME, 2))
                    .setAuthenticationRequired(true)
                    .build(),
            )
        } else if (kind != Kind.STARTING) {
            builder.addAction(0, strings.getString(R.string.wake_action_pause, pauseMinutes), action(LottiesWakeService.ACTION_PAUSE, 1))
        }
        builder.addAction(0, strings.getString(R.string.wake_action_stop), action(LottiesWakeService.ACTION_STOP, 3))
        return builder.build()
    }

    /** Refreshes the notification when what it says changed; `force` posts it again (after a swipe-away). */
    @android.annotation.SuppressLint("MissingPermission")
    fun update(kind: Kind, pausedUntilWall: Long?, force: Boolean = false): Boolean {
        val key = kind to pausedUntilWall
        if (key == shown && !force) return true
        shown = key
        if (!visible()) return false
        return runCatching { manager.notify(NOTIFICATION_ID, build(kind, pausedUntilWall)) }.isSuccess
    }

    private fun action(action: String, requestCode: Int): PendingIntent =
        PendingIntent.getService(
            service,
            requestCode,
            Intent(service, LottiesWakeService::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    private fun openApp(): PendingIntent? {
        val launch = service.packageManager.getLaunchIntentForPackage(service.packageName) ?: return null
        launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED
        return PendingIntent.getActivity(service, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    companion object {
        const val CHANNEL_ID = "lotties_wake_word"
        const val NOTIFICATION_ID = 5101

        /** Also used by the plugin before a start: notifications on and the channel (once made) not blocked. */
        fun visible(context: Context): Boolean {
            val manager = NotificationManagerCompat.from(context)
            if (!manager.areNotificationsEnabled()) return false
            val channel = manager.getNotificationChannelCompat(CHANNEL_ID) ?: return true
            return channel.importance != NotificationManagerCompat.IMPORTANCE_NONE
        }
    }
}
