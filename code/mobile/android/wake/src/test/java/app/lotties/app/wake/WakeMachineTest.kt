package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The session state machine against docs/design/51-wake-word.md sections 3.4 and 4 and the plugin contract: wake,
 * command, the page's claim and answer, the 3 s deadline, "sim", listen-only, night, limits, pauses and calls.
 */
class WakeMachineTest {
    private val settings = Fixtures.settings
    private val hit = WakeHit("lotes", 0.93, 1.2)
    private val heard = Heard(listOf("marque uma mamadeira de 120"), listOf(0.9), CommandEngine.SYSTEM, AudioPath.OURS)
    private val hour = SessionRules.HOUR_MS

    private fun machine(listenOnly: Boolean = false, night: Boolean = false, limitMs: Long = 12 * hour): WakeMachine {
        var next = 0
        val m = WakeMachine(settings, Fixtures.sentences, listenOnly, night) { "u${++next}" }
        m.start(0, limitMs)
        m.ready(100)
        return m
    }

    /** Listening -> a wake in one breath -> stage 2 heard -> waiting for the page. */
    private fun heardCommand(m: WakeMachine, at: Long = 1_000): Utterance {
        m.wake(at, hit, speechGoingOn = true, noisy = false)
        val effects = m.commandHeard(at + 1_500, heard)
        return effects.filterIsInstance<Effect.SendUtterance>().single().utterance
    }

    private inline fun <reified T : Effect> List<Effect>.one(): T = filterIsInstance<T>().single()

    private fun List<Effect>.says(): List<Effect.Say> = filterIsInstance<Effect.Say>()

    @Test
    fun startsListeningOnlyWhenReady() {
        val m = WakeMachine(settings, Fixtures.sentences, false, false) { "x" }
        assertEquals(Phase.OFF, m.phase)
        assertEquals(listOf(Effect.StateChanged), m.start(0, 12 * hour))
        assertEquals(Phase.STARTING, m.phase)
        assertEquals(12 * hour, m.sessionEndsAt)
        assertTrue(m.wake(10, hit, true, false).isEmpty())
        assertTrue(Effect.Spot in m.ready(50))
        assertEquals(Phase.LISTENING, m.phase)
    }

    @Test
    fun aCommandInOneBreathIsHandedOverClaimedWrittenAndAnnounced() {
        val m = machine()
        val wake = m.wake(1_000, hit, speechGoingOn = true, noisy = false)
        assertTrue(Effect.Mute in wake && Effect.BeginCommand in wake)
        assertEquals(Phase.COMMAND, m.phase)

        val sent = m.commandHeard(2_500, heard).one<Effect.SendUtterance>()
        assertEquals(settings.pageAnswerTimeoutMs, sent.answerInMs)
        assertEquals("u1", sent.utterance.id)
        assertFalse(sent.utterance.paused)
        assertEquals(hit, sent.utterance.wake)
        assertEquals(Phase.WAITING_PAGE, m.phase)

        assertFalse(m.claim(2_600, "other").accepted)
        assertTrue(m.claim(2_600, "u1").accepted)
        assertEquals(Phase.WRITING, m.phase)
        assertFalse("one claim per utterance", m.claim(2_610, "u1").accepted)

        val answered = m.answer(2_700, PageAnswer.Logged("u1", "Mamadeira de 120 mililitros anotada"))
        assertTrue(answered.accepted)
        assertEquals(Effect.Say("Mamadeira de 120 mililitros anotada", null, Tone.SUCCESS), answered.effects.one<Effect.Say>())
        assertEquals(Phase.ANSWERING, m.phase)

        assertTrue(Effect.Spot in m.speakingDone(4_000))
        assertEquals(Phase.LISTENING, m.phase)
        assertFalse(m.claim(4_100, "u1").accepted)
        assertFalse(m.answer(4_100, PageAnswer.Info("u1", "late")).accepted)
    }

    @Test
    fun aPauseAfterTheWakeWordPlaysTheToneAndOpensFiveSeconds() {
        val m = machine()
        assertFalse(Effect.BeginCommand in m.wake(1_000, hit, speechGoingOn = false, noisy = false))
        assertEquals(Phase.WAKE_HEARD, m.phase)
        assertTrue(m.tick(1_500).isEmpty())
        assertEquals(Effect.PlayTone(Tone.WAKE), m.tick(2_000).one<Effect.PlayTone>())
        assertTrue(m.tick(2_500).none { it is Effect.PlayTone })
        assertTrue(Effect.BeginCommand in m.speechStarted(6_900))
        val utterance = m.commandHeard(8_000, heard).one<Effect.SendUtterance>().utterance
        assertTrue(utterance.paused)
    }

    @Test
    fun aWakeWithoutACommandGoesBackSilently() {
        val m = machine()
        m.wake(1_000, hit, speechGoingOn = false, noisy = false)
        m.tick(2_000) // tone
        val back = m.tick(7_001)
        assertTrue(Effect.Spot in back)
        assertTrue(back.says().isEmpty())
        assertEquals(Phase.LISTENING, m.phase)
        // Speech after the window does not start a command.
        m.wake(10_000, hit, speechGoingOn = false, noisy = false)
        m.tick(11_000)
        assertTrue(Effect.Spot in m.speechStarted(16_500))
    }

    @Test
    fun nothingHeardAfterTheWakeWritesAndSaysNothing() {
        val m = machine()
        m.wake(1_000, hit, speechGoingOn = true, noisy = false)
        val effects = m.commandHeard(2_000, heard.copy(alternatives = emptyList(), confidences = emptyList()))
        assertTrue(effects.none { it is Effect.SendUtterance || it is Effect.Say })
        assertEquals(Phase.LISTENING, m.phase)
        m.wake(3_000, hit, speechGoingOn = true, noisy = false)
        assertTrue(Effect.Spot in m.commandFailed(3_500))
    }

    @Test
    fun noAnswerInThreeSecondsSaysSoAndRefusesALateClaim() {
        val m = machine()
        heardCommand(m) // sent at 2 500, deadline 5 500
        assertTrue(m.tick(5_499).isEmpty())
        val timeout = m.tick(5_500)
        assertEquals(Effect.Say("TIMEOUT", Tone.REFUSAL, null), timeout.one<Effect.Say>())
        assertFalse(m.claim(5_501, "u1").accepted)
        assertFalse(m.answer(5_501, PageAnswer.Logged("u1", "x")).accepted)
        assertEquals(Phase.ANSWERING, m.phase)
    }

    @Test
    fun aClaimBeforeTheDeadlineGivesTheWriteItsOwnTime() {
        val m = machine()
        heardCommand(m)
        assertTrue(m.claim(5_400, "u1").accepted)
        assertTrue(m.tick(5_600).isEmpty())
        val check = m.tick(5_400 + WakeMachine.WRITE_MS)
        assertEquals(Effect.Say("CHECK", Tone.REFUSAL, null), check.one<Effect.Say>())
    }

    @Test
    fun aLoggedAnswerWithoutAClaimIsRefused() {
        val m = machine()
        heardCommand(m)
        assertFalse(m.answer(2_600, PageAnswer.Logged("u1", "anotado")).accepted)
        assertEquals(Phase.WAITING_PAGE, m.phase)
        assertTrue(m.answer(2_700, PageAnswer.Refused("u1", "Não anotei: diga a quantidade")).accepted)
    }

    @Test
    fun refusalsInfoAndIgnoredAnswers() {
        val refused = machine()
        heardCommand(refused)
        assertEquals(
            Effect.Say("Não anotei: diga a quantidade", Tone.REFUSAL, null),
            refused.answer(2_600, PageAnswer.Refused("u1", "Não anotei: diga a quantidade")).effects.one<Effect.Say>(),
        )
        val info = machine()
        heardCommand(info)
        assertEquals(
            Effect.Say("A última mamada foi às 14:10", null, null),
            info.answer(2_600, PageAnswer.Info("u1", "A última mamada foi às 14:10")).effects.one<Effect.Say>(),
        )
        val ignored = machine()
        heardCommand(ignored)
        val effects = ignored.answer(2_600, PageAnswer.Ignored("u1")).effects
        assertTrue(effects.says().isEmpty() && Effect.Spot in effects)
    }

    @Test
    fun tierBAsksForSimThenThePagePlansAgainAndWrites() {
        val m = machine()
        heardCommand(m)
        val question = "Diga sim para anotar a temperatura de 38 vírgula 5 graus."
        val ask = m.answer(2_600, PageAnswer.Ask("u1", question, "plan-7"))
        assertEquals(Effect.Say(question, null, null), ask.effects.one<Effect.Say>())
        assertTrue(Effect.BeginConfirm in m.speakingDone(5_000))
        assertEquals(Phase.CONFIRMING, m.phase)
        assertFalse("no write before the yes", m.claim(5_100, "u1").accepted)

        val yes = m.confirmHeard(6_000, ConfirmAnswer.YES)
        assertEquals(
            Effect.SendConfirmation("u1", "plan-7", ConfirmAnswer.YES, settings.pageAnswerTimeoutMs),
            yes.one<Effect.SendConfirmation>(),
        )
        assertEquals(Phase.WAITING_PAGE, m.phase)
        assertFalse("one question per command", m.answer(6_100, PageAnswer.Ask("u1", "again?", "t")).accepted)
        assertTrue(m.claim(6_200, "u1").accepted)
        val logged = m.answer(6_300, PageAnswer.Logged("u1", "Temperatura anotada"))
        assertEquals(Effect.Say("Temperatura anotada", null, Tone.SUCCESS), logged.effects.one<Effect.Say>())
    }

    @Test
    fun aQuestionEndingWithAConfirmWordIsRefused() {
        val m = machine()
        heardCommand(m)
        // The design's first wording: its own last word would be what the yes/no stage hears.
        assertFalse(m.answer(2_600, PageAnswer.Ask("u1", "Temperatura de 38 vírgula 5 graus. Confirma? Diga sim.", "t")).accepted)
        assertFalse(m.answer(2_610, PageAnswer.Ask("u1", "Anoto? Sim ou não?", "t")).accepted)
        assertEquals(Phase.WAITING_PAGE, m.phase)
        assertTrue(m.answer(2_620, PageAnswer.Ask("u1", "Diga sim para anotar a febre.", "t")).accepted)
    }

    @Test
    fun anythingButAClearSimIsNotLogged() {
        listOf(ConfirmAnswer.NO, ConfirmAnswer.NONE).forEach { answer ->
            val m = machine()
            heardCommand(m)
            m.answer(2_600, PageAnswer.Ask("u1", "Confirma?", "t"))
            m.speakingDone(4_000)
            val effects = m.confirmHeard(5_000, answer)
            assertEquals(Effect.SendConfirmation("u1", "t", answer, null), effects.one<Effect.SendConfirmation>())
            assertEquals(Effect.Say("NOT CONFIRMED", Tone.REFUSAL, null), effects.one<Effect.Say>())
            assertFalse(m.claim(5_100, "u1").accepted)
        }
        // Silence until the listening time is over counts as no.
        val m = machine()
        heardCommand(m)
        m.answer(2_600, PageAnswer.Ask("u1", "Confirma?", "t"))
        m.speakingDone(4_000)
        assertTrue(m.tick(4_000 + settings.confirmListenMs).isEmpty())
        assertTrue(m.tick(4_000 + settings.confirmListenMs + EchoGuard.MAX_MS).isEmpty())
        val late = m.tick(4_000 + settings.confirmListenMs + EchoGuard.MAX_MS + WakeMachine.CONFIRM_GRACE_MS + 1)
        assertEquals(ConfirmAnswer.NONE, late.one<Effect.SendConfirmation>().answer)
    }

    @Test
    fun listenOnlyNeverWritesNorSpeaks() {
        val m = machine(listenOnly = true)
        val utterance = heardCommand(m)
        assertTrue(utterance.listenOnly)
        assertFalse(m.claim(2_600, "u1").accepted)
        val answered = m.answer(2_700, PageAnswer.Refused("u1", "x"))
        assertTrue(answered.accepted)
        assertTrue(answered.effects.says().isEmpty())
        // A silent page: back to listening without a sentence.
        heardCommand(m, at = 10_000)
        assertTrue(m.tick(20_000).says().isEmpty())
        // No wake tone either: the command window is 1.5 s.
        m.wake(30_000, hit, speechGoingOn = false, noisy = false)
        assertTrue(m.tick(31_000).none { it is Effect.PlayTone })
        assertTrue(Effect.Spot in m.tick(31_501))
    }

    @Test
    fun nightModeKeepsTheTonesAndRefusesQuestionsItCannotSpeak() {
        val m = machine(night = true)
        heardCommand(m)
        m.claim(2_600, "u1")
        assertEquals(Effect.Say(null, null, Tone.SUCCESS), m.answer(2_700, PageAnswer.Logged("u1", "anotado")).effects.one<Effect.Say>())
        m.speakingDone(3_000)
        heardCommand(m, at = 4_000)
        val ask = m.answer(5_600, PageAnswer.Ask("u2", "Confirma?", "t"))
        assertEquals(Effect.Say(null, Tone.REFUSAL, null), ask.effects.one<Effect.Say>())
        assertTrue(Effect.Spot in m.speakingDone(6_000))
    }

    @Test
    fun theSessionLimitStopsIt() {
        val m = machine(limitMs = 2 * hour)
        assertTrue(m.tick(2 * hour - 1).isEmpty())
        assertEquals(Effect.Stop(StopReason.LIMIT), m.tick(2 * hour).one<Effect.Stop>())
        assertEquals(Phase.STOPPED, m.phase)
        assertEquals(StopReason.LIMIT, m.stopReason)
        assertTrue(m.tick(3 * hour).isEmpty())
        assertTrue(m.wake(3 * hour, hit, true, false).isEmpty())
        val forever = machine(limitMs = Long.MAX_VALUE)
        assertNull(forever.sessionEndsAt)
        assertTrue(forever.tick(1_000 * hour).isEmpty())
    }

    @Test
    fun aPauseClosesTheMicrophoneUntilResumeOrHalfAnHour() {
        val m = machine()
        heardCommand(m)
        val paused = m.pause(3_000)
        assertTrue(Effect.ReleaseMicrophone in paused)
        assertEquals(Phase.PAUSED, m.phase)
        assertEquals(PauseReason.USER, m.pauseReason)
        assertEquals(3_000 + settings.pauseMinutes * SessionRules.MINUTE_MS, m.pausedUntil)
        assertFalse("the pending command is dropped", m.claim(3_100, "u1").accepted)
        assertTrue(m.tick(3_000 + settings.pauseMinutes * SessionRules.MINUTE_MS - 1).isEmpty())
        val back = m.tick(3_000 + settings.pauseMinutes * SessionRules.MINUTE_MS)
        assertTrue(Effect.AcquireMicrophone in back && Effect.Spot in back)
        assertEquals(Phase.LISTENING, m.phase)
        assertNull(m.pausedUntil)

        m.pause(10_000_000)
        assertTrue(Effect.AcquireMicrophone in m.resume(10_000_100))
        assertTrue(m.resume(10_000_200).isEmpty())
    }

    @Test
    fun aCallPausesWithoutSpeakingAndResumesAfterIt() {
        val m = machine()
        heardCommand(m)
        val call = m.silenced(3_000, call = true)
        assertTrue(Effect.Mute in call && call.says().isEmpty())
        assertEquals(PauseReason.CALL, m.pauseReason)
        assertFalse(m.claim(3_100, "u1").accepted)
        assertTrue(m.tick(100_000).isEmpty())
        assertTrue(Effect.Spot in m.unsilenced(200_000))
        assertEquals(Phase.LISTENING, m.phase)

        m.silenced(300_000, call = false)
        assertEquals(PauseReason.MIC_TAKEN, m.pauseReason)
        // The person pauses during it: the microphone closes, and the end of the call does not reopen it.
        assertTrue(Effect.ReleaseMicrophone in m.pause(301_000))
        assertTrue(m.unsilenced(302_000).isEmpty())
        assertEquals(PauseReason.USER, m.pauseReason)
    }

    @Test
    fun stopAndPauseByVoiceComeAfterTheSentence() {
        val m = machine()
        heardCommand(m)
        m.answer(2_600, PageAnswer.Control("u1", ControlKind.STOP, "Parei de ouvir"))
        assertEquals(Phase.ANSWERING, m.phase)
        assertEquals(Effect.Stop(StopReason.VOICE), m.speakingDone(3_500).one<Effect.Stop>())
        assertEquals(Phase.STOPPED, m.phase)
        assertTrue(m.stop(3_600, StopReason.USER).isEmpty())

        val p = machine()
        heardCommand(p)
        p.answer(2_600, PageAnswer.Control("u1", ControlKind.PAUSE, "Pausado"))
        assertTrue(Effect.ReleaseMicrophone in p.speakingDone(3_500))
        assertEquals(PauseReason.USER, p.pauseReason)
    }

    @Test
    fun theNoisyFlagTravelsWithTheUtterance() {
        val m = machine()
        m.wake(1_000, hit, speechGoingOn = true, noisy = true)
        assertTrue(m.commandHeard(2_000, heard).one<Effect.SendUtterance>().utterance.noisy)
    }
}
