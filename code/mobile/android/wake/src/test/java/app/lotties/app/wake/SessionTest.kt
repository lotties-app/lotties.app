package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Session limits, the battery rule, the last-state file and the tones (design 51 sections 3.1, 4.1, 4.2). */
class SessionTest {
    private val settings = Fixtures.settings

    @Test
    fun onlyOfferedLimitsAreAccepted() {
        assertEquals(12 * SessionRules.HOUR_MS, SessionRules.limitMs(12, settings))
        assertEquals(2 * SessionRules.HOUR_MS, SessionRules.limitMs(2, settings))
        assertNull(SessionRules.limitMs(3, settings))
        assertNull(SessionRules.limitMs(0, settings))
        assertEquals(Long.MAX_VALUE, SessionRules.limitMs(null, settings))
        assertNull(SessionRules.limitMs(null, settings.copy(allowUntilStopped = false)))
    }

    @Test
    fun aLowBatteryStopsOnlyWhenNotCharging() {
        assertTrue(SessionRules.batteryStops(14, charging = false, settings = settings))
        assertFalse(SessionRules.batteryStops(14, charging = true, settings = settings))
        assertFalse(SessionRules.batteryStops(15, charging = false, settings = settings))
        assertFalse(SessionRules.batteryStops(null, charging = false, settings = settings))
    }

    @Test
    fun theLastStateHoldsTimesAndAReasonOnly() {
        val state = LastState(startedAt = 1_000, aliveAt = 5_000, stoppedAt = 6_000, reason = "limit")
        val text = state.encode()
        assertEquals(state, LastState.decode(text))
        assertEquals(setOf("version", "startedAt", "aliveAt", "stoppedAt", "reason"), org.json.JSONObject(text).keyNames())
        assertNull(LastState.decode(null))
        assertNull(LastState.decode("garbage"))
        assertNull(LastState.decode("""{"version":2,"startedAt":1,"aliveAt":2}"""))
        assertNull(LastState.decode("""{"version":1,"startedAt":5,"aliveAt":2}"""))
        assertNull(LastState.decode("""{"version":1,"startedAt":1,"aliveAt":2,"stoppedAt":3,"reason":"Not A Code!"}""")?.reason)
    }

    @Test
    fun withoutItsOwnStopTheLastSessionEndedByRebootOrKill() {
        assertEquals(6_000L to "limit", LastState(1_000, 5_000, 6_000, "limit").lastStop(bootAt = 9_000))
        assertEquals(5_000L to "reboot", LastState(1_000, 5_000).lastStop(bootAt = 9_000))
        assertEquals(5_000L to "killed", LastState(1_000, 5_000).lastStop(bootAt = 2_000))
    }

    @Test
    fun theTonesAreShortDistinctAndNeverClip() {
        Tone.entries.forEach { tone ->
            val pcm = Tones.pcm(tone)
            assertTrue(Tones.durationMs(tone) in 50..400)
            assertTrue(pcm.all { kotlin.math.abs(it.toInt()) < Short.MAX_VALUE * 0.5 })
            assertEquals(0, pcm.first().toInt())
        }
        assertNotEquals(Tones.pcm(Tone.SUCCESS).toList(), Tones.pcm(Tone.REFUSAL).toList())
    }
}
