package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Starting and stopping (design 51 section 3.6 "Starting and stopping"): a stop that arrives before the service has its
 * session always wins, two quick starts never both pass, and a late result of the start (model loading, the
 * recogniser probe) cannot bring a stopped session back. Also the wake lock rule of a pause (section 3.7).
 */
class StartGateTest {
    private fun options(account: String = "acct-key-0001", language: String = "pt-BR") =
        StartOptions(language, if (language == "en") "en-US" else "pt-BR", account, 12, false, false, "auto", null)

    @Test
    fun aStopBeforeTheServiceTookItsOptionsCancelsTheStart() {
        val gate = StartGate()
        val start = options()
        assertTrue(gate.reserve(start, now = 0))
        // Sign-out right after the tap: the plugin cancels before Android delivers the service's start command.
        assertEquals(start, gate.cancel())
        gate.serviceCreated()
        // The service's start command finds nothing: it opens no microphone and stops.
        assertNull(gate.take())
        // Nothing was left behind for a later start command either.
        assertNull(gate.take())
        gate.serviceDestroyed()
        assertFalse(gate.busy(now = 1))
    }

    @Test
    fun aStopBetweenTheServiceCreationAndItsStartCommandAlsoWins() {
        val gate = StartGate()
        assertTrue(gate.reserve(options(), now = 0))
        gate.serviceCreated()
        // The service exists (onCreate ran) but has not begun: a stop cancels the reservation.
        assertEquals("acct-key-0001", gate.cancel()?.accountKey)
        assertNull(gate.take())
        assertTrue("the dying instance still blocks a start", gate.busy(now = 10))
        gate.serviceDestroyed()
        assertTrue(gate.reserve(options(), now = 20))
    }

    @Test
    fun twoQuickStartsDoNotBothPassAndTheFirstKeepsItsOptions() {
        val gate = StartGate()
        val first = options(account = "acct-key-0001")
        val second = options(account = "acct-key-0002", language = "en")
        assertTrue(gate.reserve(first, now = 0))
        assertFalse(gate.reserve(second, now = 5))
        gate.serviceCreated()
        assertEquals(first, gate.take())
        // While the service lives (running, or tearing down) every start is busy.
        assertFalse(gate.reserve(second, now = 50))
        assertTrue(gate.busy(now = 60_000))
        gate.serviceDestroyed()
        assertTrue(gate.reserve(second, now = 70_000))
    }

    @Test
    fun aStartAfterACancelledOneRunsWithItsOwnOptions() {
        val gate = StartGate()
        assertTrue(gate.reserve(options(account = "acct-key-0001"), now = 0))
        assertEquals("acct-key-0001", gate.cancel()?.accountKey)
        // Account switch: the new account starts before the first start command arrived.
        val next = options(account = "acct-key-0002")
        assertTrue(gate.reserve(next, now = 10))
        gate.serviceCreated()
        assertEquals(next, gate.take())
        assertNull("the second start command finds nothing", gate.take())
    }

    @Test
    fun aLanguageCancelOnlyCancelsThatLanguage() {
        val gate = StartGate()
        assertTrue(gate.reserve(options(language = "en"), now = 0))
        assertNull(gate.cancel("pt-BR"))
        assertEquals("en", gate.cancel("en")?.language)
        assertNull(gate.cancel())
    }

    @Test
    fun aFailedOrNeverDeliveredStartDoesNotBlockForever() {
        val gate = StartGate()
        assertTrue(gate.reserve(options(), now = 0))
        gate.startFailed()
        assertFalse(gate.busy(now = 1))
        assertTrue(gate.reserve(options(), now = 2))
        assertTrue(gate.busy(now = StartGate.STALE_MS + 1))
        assertFalse(gate.busy(now = StartGate.STALE_MS + 2))
        assertTrue(gate.reserve(options(account = "acct-key-0003"), now = StartGate.STALE_MS + 2))
        assertEquals("acct-key-0003", gate.take()?.accountKey)
    }

    @Test
    fun aLateStartResultCannotReviveAStoppedSession() {
        // The service's model loading and recogniser probe answer later; it then asks the machine, which stays stopped.
        val m = WakeMachine(Fixtures.settings, Fixtures.sentences, false, false) { "u1" }
        m.start(0, 12 * SessionRules.HOUR_MS)
        assertTrue(m.isRunning)
        assertEquals(Effect.Stop(StopReason.SIGNED_OUT), m.stop(10, StopReason.SIGNED_OUT).filterIsInstance<Effect.Stop>().single())
        assertFalse(m.isRunning)
        assertTrue(m.ready(20).isEmpty())
        assertEquals(Phase.STOPPED, m.phase)
        assertTrue(m.wake(30, WakeHit("lotes", 0.9, 1.0), true, false).isEmpty())
        assertTrue(m.resume(40).isEmpty())
        assertTrue(m.stop(50, StopReason.COMMAND_ENGINE_UNAVAILABLE).isEmpty())
        assertEquals(StopReason.SIGNED_OUT, m.stopReason)
    }

    @Test
    fun theCpuIsHeldOnlyDuringAPauseByThePerson() {
        val until = 1_000L + 30 * SessionRules.MINUTE_MS
        assertEquals(30 * SessionRules.MINUTE_MS + CpuHold.MARGIN_MS, CpuHold.timeoutMs(Phase.PAUSED, PauseReason.USER, until, 1_000))
        assertEquals(CpuHold.MARGIN_MS, CpuHold.timeoutMs(Phase.PAUSED, PauseReason.USER, until, until + 5))
        // The capture keeps the phone awake in every other phase (a call or another app keeps our recording open).
        assertNull(CpuHold.timeoutMs(Phase.PAUSED, PauseReason.CALL, null, 1_000))
        assertNull(CpuHold.timeoutMs(Phase.PAUSED, PauseReason.MIC_TAKEN, null, 1_000))
        listOf(Phase.LISTENING, Phase.ANSWERING, Phase.CONFIRMING, Phase.STOPPED, Phase.OFF, Phase.STARTING).forEach {
            assertNull(it.name, CpuHold.timeoutMs(it, null, null, 1_000))
        }
        // The machine's own pause gives the deadline the lock covers.
        val m = WakeMachine(Fixtures.settings, Fixtures.sentences, false, false) { "u1" }
        m.start(0, 12 * SessionRules.HOUR_MS)
        m.ready(100)
        m.pause(1_000)
        assertEquals(
            Fixtures.settings.pauseMinutes * SessionRules.MINUTE_MS + CpuHold.MARGIN_MS,
            CpuHold.timeoutMs(m.phase, m.pauseReason, m.pausedUntil, 1_000),
        )
        m.resume(2_000)
        assertNull(CpuHold.timeoutMs(m.phase, m.pauseReason, m.pausedUntil, 2_000))
    }
}
