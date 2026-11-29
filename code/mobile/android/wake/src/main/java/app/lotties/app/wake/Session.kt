package app.lotties.app.wake

import org.json.JSONObject

/*
 * Session rules and the last-state file (docs/design/51-wake-word.md sections 3.1 and 4.1). Pure, JVM unit tests.
 */

object SessionRules {
    /**
     * The session length for `limitHours` (null: "until I stop"), or null when the choice is not offered by
     * wakeConfig.json (then the start is refused). `Long.MAX_VALUE` stands for no limit.
     */
    fun limitMs(limitHours: Int?, settings: WakeSettings): Long? =
        when {
            limitHours == null -> if (settings.allowUntilStopped) Long.MAX_VALUE else null
            limitHours in settings.limitChoicesHours -> limitHours * HOUR_MS
            else -> null
        }

    /** Stop (or refuse to start) under the battery floor when not charging; an unknown level never stops. */
    fun batteryStops(percent: Int?, charging: Boolean, settings: WakeSettings): Boolean =
        percent != null && percent in 0..100 && !charging && percent < settings.stopBelowBatteryPercent

    const val HOUR_MS = 3_600_000L
    const val MINUTE_MS = 60_000L
}

/**
 * Who may start a session, and a stop that arrives before the service has its session (design 51 section 3.6,
 * "Starting and stopping"). The plugin reserves a start (refused while another start is pending or a service instance
 * is alive: two quick starts cannot both pass, nor overwrite each other's options), then starts the service; the
 * service takes the options when Android delivers its start command. A stop, opt-out, sign-out or account switch in
 * between cancels the reservation, so the service finds nothing and stops without opening the microphone. Main thread
 * only (the plugin posts every call to main; the service runs there). Pure, JVM unit tests.
 */
class StartGate(private val staleMs: Long = STALE_MS) {
    private var pending: StartOptions? = null
    private var pendingSince = 0L
    private var serviceAlive = false

    /** A start is pending or a service instance (running, starting or still tearing down) exists. */
    fun busy(now: Long): Boolean = (pending != null && now - pendingSince < staleMs) || serviceAlive

    /** The page's start: true when it may go on (nothing runs or is starting), false for `busy`. */
    fun reserve(options: StartOptions, now: Long): Boolean {
        if (busy(now)) return false
        pending = options
        pendingSince = now
        return true
    }

    /** `startService` failed: the reservation is dropped. */
    fun startFailed() {
        pending = null
    }

    /**
     * A stop before the service took the options: the options it dropped, or null when none was pending (then the
     * running service, if any, is stopped as usual). `language` non-null cancels only a start in that language.
     */
    fun cancel(language: String? = null): StartOptions? {
        val options = pending ?: return null
        if (language != null && options.language != language) return null
        pending = null
        return options
    }

    /** The service's start command: the options to run, once; null when cancelled or already taken. */
    fun take(): StartOptions? = pending.also { pending = null }

    fun serviceCreated() {
        serviceAlive = true
    }

    fun serviceDestroyed() {
        serviceAlive = false
    }

    companion object {
        /** A reservation Android never delivered (no start command) stops blocking new starts after this. */
        const val STALE_MS = 10_000L
    }
}

/**
 * Whether the service keeps the CPU awake (a partial wake lock, design 51 section 3.7 "Timers on a sleeping phone").
 * While the microphone records, the capture itself keeps the phone awake, so the 250 ms ticker (deadlines, the session
 * limit, battery and call checks) runs on time. During a pause by the person the microphone is closed and nothing
 * would: the ticker (a Handler, on the uptime clock that stops in deep sleep) could resume late, end the session late
 * or check the battery late. So the lock is held exactly while paused by the person, for at most the rest of the pause
 * plus a margin (it ends by itself if anything goes wrong), and never otherwise.
 */
object CpuHold {
    const val MARGIN_MS = 60_000L

    /** The lock's timeout from `now`, or null when the lock must not be held. */
    fun timeoutMs(phase: Phase, pauseReason: PauseReason?, pausedUntil: Long?, now: Long): Long? {
        if (phase != Phase.PAUSED || pauseReason != PauseReason.USER || pausedUntil == null) return null
        return (pausedUntil - now).coerceAtLeast(0L) + MARGIN_MS
    }
}

/**
 * What the service leaves on disk about itself: times and a reason code, nothing else (no audio, no text, no account).
 * Written when a session starts, every minute while it runs (`aliveAt`), and when it stops; read at the next start of
 * the app to show "listening stopped at 03:12".
 */
data class LastState(
    val startedAt: Long,
    val aliveAt: Long,
    val stoppedAt: Long? = null,
    val reason: String? = null,
) {
    fun encode(): String =
        JSONObject()
            .put("version", 1)
            .put("startedAt", startedAt)
            .put("aliveAt", aliveAt)
            .put("stoppedAt", stoppedAt ?: JSONObject.NULL)
            .put("reason", reason ?: JSONObject.NULL)
            .toString()

    /**
     * How the last session ended: its own stop, or, with no stop written, a reboot (last alive before this boot) or a
     * kill (the process died since). `bootAt` is the wall-clock time of this boot.
     */
    fun lastStop(bootAt: Long): Pair<Long, String> =
        when {
            stoppedAt != null -> stoppedAt to (reason ?: "error")
            aliveAt < bootAt -> aliveAt to "reboot"
            else -> aliveAt to "killed"
        }

    companion object {
        /** Null for a missing, foreign or damaged file. */
        fun decode(text: String?): LastState? {
            if (text.isNullOrBlank()) return null
            return runCatching {
                val root = JSONObject(text)
                if (root.optInt("version") != 1) return null
                val startedAt = root.getLong("startedAt")
                val aliveAt = root.getLong("aliveAt")
                if (startedAt <= 0 || aliveAt < startedAt) return null
                LastState(
                    startedAt = startedAt,
                    aliveAt = aliveAt,
                    stoppedAt = if (root.isNull("stoppedAt")) null else root.getLong("stoppedAt"),
                    reason = if (root.isNull("reason")) null else root.getString("reason").takeIf { REASON.matches(it) },
                )
            }.getOrNull()
        }

        private val REASON = Regex("^[a-z_]{1,32}$")
    }
}
