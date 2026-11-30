package app.lotties.app.wake

import kotlin.math.log10
import kotlin.math.sqrt

/**
 * The energy gate in front of the spotter (docs/design/51-wake-word.md section 2.5): frames louder than the noise floor
 * plus `openAboveDb` for `openForMs` open it; `closeAfterMs` of quiet close it. The spotter is fed only while it is open
 * (from `preRollMs` before the first loud frame), so a quiet night costs little. It also reports how much of the last
 * `windowMs` it was open, which raises the wake threshold in a noisy room (TV, crying: section 4.1). Pure, no Android API.
 */
class EnergyGate(
    private val frameMs: Int,
    private val openAboveDb: Double,
    private val openForMs: Long,
    windowMs: Long,
    private val closeAfterMs: Long = DEFAULT_CLOSE_AFTER_MS,
) {
    enum class Change { NONE, OPENED, CLOSED }

    init {
        require(frameMs > 0 && windowMs >= frameMs) { "bad frame or window" }
    }

    /** The noise floor estimate (dBFS). Falls quickly to quiet frames, rises slowly (faster when not loud). */
    var noiseFloorDb: Double = INITIAL_FLOOR_DB
        private set

    var isOpen: Boolean = false
        private set

    /** Absolute sample index of the first loud frame of the current (or last) opening. */
    var openedAt: Long = 0
        private set

    private var loudRunFrames = 0
    private var loudRunStart = 0L
    private var quietRunFrames = 0

    private val windowFrames = (windowMs / frameMs).toInt()
    private val openHistory = BooleanArray(windowFrames)
    private var historyCount = 0L
    private var openInWindow = 0

    /** Whether a frame of `db` counts as loud against the current floor. */
    fun isLoud(db: Double): Boolean = db > noiseFloorDb + openAboveDb

    /** Feeds one frame of level `db` that starts at absolute sample `start`. */
    fun process(db: Double, start: Long): Change {
        val loud = isLoud(db)
        trackFloor(db, loud)
        var change = Change.NONE
        if (loud) {
            if (loudRunFrames == 0) loudRunStart = start
            loudRunFrames++
            quietRunFrames = 0
            if (!isOpen && loudRunFrames.toLong() * frameMs >= openForMs) {
                isOpen = true
                openedAt = loudRunStart
                change = Change.OPENED
            }
        } else {
            loudRunFrames = 0
            quietRunFrames++
            if (isOpen && quietRunFrames.toLong() * frameMs >= closeAfterMs) {
                isOpen = false
                change = Change.CLOSED
            }
        }
        remember(isOpen)
        return change
    }

    /** Share (0-1) of the last window the gate was open; frames not seen yet count as closed. */
    fun openShare(): Double = openInWindow.toDouble() / windowFrames

    /** Silenced input (a call): forget the run in progress without moving the floor. */
    fun reset() {
        isOpen = false
        loudRunFrames = 0
        quietRunFrames = 0
    }

    private fun trackFloor(db: Double, loud: Boolean) {
        noiseFloorDb =
            when {
                db < noiseFloorDb -> noiseFloorDb + (db - noiseFloorDb) * FALL
                loud -> noiseFloorDb + RISE_WHILE_LOUD_DB
                else -> minOf(db, noiseFloorDb + RISE_WHILE_QUIET_DB)
            }.coerceIn(MIN_FLOOR_DB, MAX_FLOOR_DB)
    }

    private fun remember(open: Boolean) {
        val slot = (historyCount % windowFrames).toInt()
        if (historyCount >= windowFrames && openHistory[slot]) openInWindow--
        openHistory[slot] = open
        if (open) openInWindow++
        historyCount++
    }

    companion object {
        const val DEFAULT_CLOSE_AFTER_MS = 800L
        const val SILENCE_DB = -100.0
        private const val INITIAL_FLOOR_DB = -60.0
        private const val MIN_FLOOR_DB = -100.0
        private const val MAX_FLOOR_DB = -10.0
        private const val FALL = 0.3
        private const val RISE_WHILE_QUIET_DB = 0.1
        private const val RISE_WHILE_LOUD_DB = 0.01

        /** RMS level of `count` samples from `offset`, in dBFS; digital silence is SILENCE_DB. */
        fun levelDb(samples: ShortArray, offset: Int = 0, count: Int = samples.size): Double {
            if (count <= 0) return SILENCE_DB
            var sum = 0.0
            for (i in offset until offset + count) {
                val value = samples[i] / 32768.0
                sum += value * value
            }
            val rms = sqrt(sum / count)
            return if (rms <= 0.0) SILENCE_DB else maxOf(SILENCE_DB, 20.0 * log10(rms))
        }
    }
}
