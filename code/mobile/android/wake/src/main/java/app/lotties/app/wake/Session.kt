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
