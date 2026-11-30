package app.lotties.app.wake

/*
 * The wake word session as a state machine (docs/design/51-wake-word.md sections 3.4, 4.1-4.3 and 9; the contract in
 * code/web/src/platform/wakeWordTypes.ts). Pure: no Android API, no clock (every event carries `now`, a monotonic
 * millisecond count), no I/O. Each event returns the effects the service carries out (feed a recogniser, speak, send
 * to the page, stop). Main thread only. Native never writes events: it hands the page an utterance and speaks what the
 * page answers; the page must claim an utterance before it writes, and a claim is granted only before the deadline.
 */

enum class Phase(val wire: String) {
    OFF("off"),
    STARTING("starting"),
    LISTENING("listening"),
    WAKE_HEARD("wake_heard"),
    COMMAND("command"),
    WAITING_PAGE("waiting_page"),
    WRITING("writing"),
    ANSWERING("answering"),
    CONFIRMING("confirming"),
    PAUSED("paused"),
    STOPPED("stopped"),
}

enum class PauseReason(val wire: String) { USER("user"), CALL("call"), MIC_TAKEN("mic_taken") }

enum class StopReason(val wire: String) {
    USER("user"),
    VOICE("voice"),
    LIMIT("limit"),
    BATTERY("battery"),
    TASK_REMOVED("task_removed"),
    SIGNED_OUT("signed_out"),
    ACCOUNT_SWITCH("account_switch"),
    CONSENT_REQUIRED("consent_required"),
    ROLE_CANNOT_LOG("role_cannot_log"),
    OPTED_OUT("opted_out"),
    MODEL_PROBLEM("model_problem"),
    COMMAND_ENGINE_UNAVAILABLE("command_engine_unavailable"),
    MICROPHONE_DENIED("microphone_denied"),
    NOTIFICATIONS_DENIED("notifications_denied"),
    AUDIO_ERROR("audio_error"),
    ERROR("error"),
    ;

    companion object {
        /** The reasons the page may give to `stop`. */
        val FROM_PAGE: Set<StopReason> = setOf(USER, SIGNED_OUT, ACCOUNT_SWITCH, CONSENT_REQUIRED, ROLE_CANNOT_LOG, OPTED_OUT)

        fun fromWire(value: String?): StopReason? = entries.firstOrNull { it.wire == value }
    }
}

enum class CommandEngine(val wire: String) { SYSTEM("system"), VOSK("vosk") }

enum class AudioPath(val wire: String) { OURS("ours"), OWN_MIC("own_mic"), UNKNOWN("unknown") }

/** What stage 2 heard: n-best texts (memory only) and how it heard them. */
data class Heard(
    val alternatives: List<String>,
    val confidences: List<Double?>,
    val engine: CommandEngine,
    val audioPath: AudioPath,
)

data class Utterance(
    val id: String,
    val heard: Heard,
    val wake: WakeHit,
    /** The person paused after the wake word: the wake tone played. */
    val paused: Boolean,
    val noisy: Boolean,
    val listenOnly: Boolean,
)

enum class ControlKind(val wire: String) { PAUSE("pause"), STOP("stop") }

/** The page's answer to an utterance or a "yes" (`WakeAnswer`). */
sealed interface PageAnswer {
    val id: String

    data class Logged(override val id: String, val speech: String) : PageAnswer

    data class Info(override val id: String, val speech: String) : PageAnswer

    data class Refused(override val id: String, val speech: String) : PageAnswer

    data class Ignored(override val id: String) : PageAnswer

    data class Ask(override val id: String, val speech: String, val token: String) : PageAnswer

    data class Control(override val id: String, val control: ControlKind, val speech: String) : PageAnswer
}

/** The sentences native speaks on its own (the service reads them from its string resources, en and pt-BR). */
data class NativeSentences(
    /** No claim or answer from the page in time (design 3.4 step 6): nothing was written. */
    val pageTimeout: String,
    /** A tier B question without a clear "sim". */
    val notConfirmed: String,
    /** The page claimed (it may have written) but never answered. */
    val checkInApp: String,
)

sealed interface Effect {
    /** Anything the page or the notification shows changed. */
    data object StateChanged : Effect

    /**
     * Stage 1: the spotter (reset) is fed again. Also ends any stage 2 or stage 3 still running. `echoGuard`: the
     * phone spoke or played a tone since the spotter last listened, so audio is discarded for the echo guard first
     * (the phone must not wake itself on its own sentence or its echo).
     */
    data class Spot(val echoGuard: Boolean) : Effect

    /** Feed no recogniser (answering, waiting for the page); the capture keeps running. */
    data object Mute : Effect

    /** Stage 2 from the end of the wake word (the ring buffer), then live audio. */
    data object BeginCommand : Effect

    /** Stage 3: the yes/no grammar on live audio for `confirm.listenMs`. */
    data object BeginConfirm : Effect

    /** A pause by the person: the microphone is closed. */
    data object ReleaseMicrophone : Effect

    data object AcquireMicrophone : Effect

    data class PlayTone(val tone: Tone) : Effect

    /**
     * Plays `toneBefore`, speaks `text` (null: nothing), plays `toneAfter`, then reports `speakingDone` with whether
     * `text` was spoken to its end by a voice (false: no text, no offline voice, an engine error or a cut).
     */
    data class Say(val text: String?, val toneBefore: Tone?, val toneAfter: Tone?) : Effect

    /** To the page; `answerInMs` from now is the deadline (`answerBy`). */
    data class SendUtterance(val utterance: Utterance, val answerInMs: Long) : Effect

    data class SendConfirmation(val id: String, val token: String, val answer: ConfirmAnswer, val answerInMs: Long?) : Effect

    /** The session is over: release everything, write the last state, stop the service. */
    data class Stop(val reason: StopReason) : Effect
}

/** An accepted or refused page call, with what to do. */
data class Outcome(val accepted: Boolean, val effects: List<Effect>)

class WakeMachine(
    private val settings: WakeSettings,
    private val sentences: NativeSentences,
    val listenOnly: Boolean,
    val night: Boolean,
    private val newId: () -> String,
) {
    private sealed interface After {
        data object Listen : After

        data class Confirm(val utterance: Utterance, val token: String) : After

        data object Pause : After

        data class Stop(val reason: StopReason) : After
    }

    private class Pending(val utterance: Utterance, var deadline: Long, val confirmed: Boolean) {
        var claimed = false
    }

    var phase: Phase = Phase.OFF
        private set
    var pauseReason: PauseReason? = null
        private set
    var stopReason: StopReason? = null
        private set
    /** Monotonic ms when the phase began. */
    var since: Long = 0
        private set
    /** Monotonic ms of the session limit; null: until stopped. */
    var sessionEndsAt: Long? = null
        private set
    /** Monotonic ms when a pause by the person ends. */
    var pausedUntil: Long? = null
        private set

    /** The session's last wake (kept after the command, unlike `wakeHit`): the guided test and the soak read it. */
    var lastWake: WakeHit? = null
        private set

    private var wakeAt = 0L
    private var wakeHit: WakeHit? = null
    private var wakeNoisy = false
    private var toneAt: Long? = null
    private var commandAt = 0L
    private var confirmAt = 0L
    private var pending: Pending? = null
    private var after: After = After.Listen
    /** A sentence or a tone was played since the spotter last listened: the next Spot needs the echo guard. */
    private var soundSinceSpot = false

    val isRunning: Boolean get() = phase != Phase.OFF && phase != Phase.STOPPED

    /** The utterance the page may still claim or answer, if any. */
    val pendingId: String? get() = pending?.utterance?.id

    fun start(now: Long, limitMs: Long): List<Effect> {
        if (phase != Phase.OFF) return emptyList()
        sessionEndsAt = if (limitMs == Long.MAX_VALUE) null else now + limitMs
        return enter(Phase.STARTING, now)
    }

    /** The model is loaded, the words are checked, the microphone is open. */
    fun ready(now: Long): List<Effect> {
        if (phase != Phase.STARTING) return emptyList()
        soundSinceSpot = false
        return listOf(Effect.Spot(echoGuard = false)) + enter(Phase.LISTENING, now)
    }

    /** Stage 1 heard a wake phrase; `speechGoingOn`: the person is still talking (one breath). */
    fun wake(now: Long, hit: WakeHit, speechGoingOn: Boolean, noisy: Boolean): List<Effect> {
        if (phase != Phase.LISTENING) return emptyList()
        wakeAt = now
        wakeHit = hit
        lastWake = hit
        wakeNoisy = noisy
        toneAt = null
        val effects = listOf(Effect.Mute) + enter(Phase.WAKE_HEARD, now)
        return if (speechGoingOn) effects + beginCommand(now) else effects
    }

    /** The command started (loud frames after the wake word). */
    fun speechStarted(now: Long): List<Effect> {
        if (phase != Phase.WAKE_HEARD) return emptyList()
        val tone = toneAt
        val inWindow =
            if (tone != null) now - tone <= settings.afterToneWindowMs else now - wakeAt <= settings.commandStartWindowMs
        return if (inWindow) beginCommand(now) else listen(now)
    }

    /** Stage 2 ended with what it heard; nothing heard writes nothing and says nothing. */
    fun commandHeard(now: Long, heard: Heard): List<Effect> {
        if (phase != Phase.COMMAND) return emptyList()
        val hit = wakeHit
        if (heard.alternatives.isEmpty() || hit == null) return listen(now)
        val utterance = Utterance(newId(), heard, hit, toneAt != null, wakeNoisy, listenOnly)
        pending = Pending(utterance, now + settings.pageAnswerTimeoutMs, confirmed = false)
        return listOf(Effect.Mute, Effect.SendUtterance(utterance, settings.pageAnswerTimeoutMs)) +
            enter(Phase.WAITING_PAGE, now)
    }

    fun commandFailed(now: Long): List<Effect> = if (phase == Phase.COMMAND) listen(now) else emptyList()

    /** The page asks to write for `id`: granted only while native waits for it, before the deadline, never listen-only. */
    fun claim(now: Long, id: String): Outcome {
        val p = pending
        if (p == null || p.utterance.id != id || phase != Phase.WAITING_PAGE || listenOnly || now >= p.deadline) {
            return Outcome(false, emptyList())
        }
        p.claimed = true
        p.deadline = now + WRITE_MS
        return Outcome(true, enter(Phase.WRITING, now))
    }

    fun answer(now: Long, answer: PageAnswer): Outcome {
        val p = pending
        if (p == null || p.utterance.id != answer.id || now >= p.deadline) return Outcome(false, emptyList())
        if (phase != Phase.WAITING_PAGE && phase != Phase.WRITING) return Outcome(false, emptyList())
        // A sentence naming the wake word would wake the phone on its own voice (design 51 section 4.2): refused.
        if (spokenText(answer)?.let { SelfWake.names(it, settings) } == true) return Outcome(false, emptyList())
        val effects =
            when (answer) {
                // A write is announced only after a granted claim: the page must claim before it writes.
                is PageAnswer.Logged -> if (p.claimed) respond(now, answer.speech, null, Tone.SUCCESS, After.Listen) else null
                is PageAnswer.Info -> respond(now, answer.speech, null, null, After.Listen)
                is PageAnswer.Refused -> respond(now, answer.speech, Tone.REFUSAL, null, After.Listen)
                is PageAnswer.Ignored -> listen(now)
                is PageAnswer.Ask ->
                    when {
                        p.confirmed || p.claimed -> null
                        // Its last words would be the sound the yes/no stage waits for (echo): refused, the page
                        // must put the instruction first (contract, design 51 section 3.6).
                        EchoGuard.endsWithConfirmWord(answer.speech, settings.yes + settings.no) -> null
                        listenOnly -> listen(now)
                        // Night: tones only, so the question cannot be heard; a tier B command is not logged.
                        night ->
                            listOf(Effect.SendConfirmation(p.utterance.id, answer.token, ConfirmAnswer.NONE, null)) +
                                respond(now, null, Tone.REFUSAL, null, After.Listen)
                        else -> respond(now, answer.speech, null, null, After.Confirm(p.utterance, answer.token))
                    }
                is PageAnswer.Control ->
                    respond(
                        now,
                        answer.speech,
                        null,
                        null,
                        if (answer.control == ControlKind.PAUSE) After.Pause else After.Stop(StopReason.VOICE),
                    )
            } ?: return Outcome(false, emptyList())
        return Outcome(true, effects)
    }

    /**
     * The phone finished speaking (or playing the tones) of the last `Say`; `spoke`: its text was spoken to the end.
     * A question that was not spoken (no offline voice yet or at all, an engine error, a cut) never opens the yes/no
     * window: nothing can be confirmed unheard, the page gets `none` and nothing is written (refusal tone).
     */
    fun speakingDone(now: Long, spoke: Boolean = true): List<Effect> {
        if (phase != Phase.ANSWERING) return emptyList()
        return when (val next = after) {
            After.Listen -> listen(now)
            is After.Confirm ->
                if (spoke) {
                    confirmAt = now
                    listOf(Effect.BeginConfirm) + enter(Phase.CONFIRMING, now)
                } else {
                    listOf(Effect.SendConfirmation(next.utterance.id, next.token, ConfirmAnswer.NONE, null)) +
                        respond(now, null, Tone.REFUSAL, null, After.Listen)
                }
            After.Pause -> pause(now)
            is After.Stop -> stop(now, next.reason)
        }
    }

    /** Stage 3 ended. A yes goes back to the page, which plans again, claims and writes; anything else is not logged. */
    fun confirmHeard(now: Long, heard: ConfirmAnswer): List<Effect> {
        val confirm = after as? After.Confirm
        if (phase != Phase.CONFIRMING || confirm == null) return emptyList()
        val id = confirm.utterance.id
        if (heard == ConfirmAnswer.YES) {
            pending = Pending(confirm.utterance, now + settings.pageAnswerTimeoutMs, confirmed = true)
            return listOf(Effect.Mute, Effect.SendConfirmation(id, confirm.token, heard, settings.pageAnswerTimeoutMs)) +
                enter(Phase.WAITING_PAGE, now)
        }
        return listOf(Effect.SendConfirmation(id, confirm.token, heard, null)) +
            respond(now, sentences.notConfirmed, Tone.REFUSAL, null, After.Listen)
    }

    fun tick(now: Long): List<Effect> {
        val end = sessionEndsAt
        if (isRunning && end != null && now >= end) return stop(now, StopReason.LIMIT)
        return when (phase) {
            Phase.PAUSED -> {
                val until = pausedUntil
                if (pauseReason == PauseReason.USER && until != null && now >= until) resumeListening(now) else emptyList()
            }
            Phase.WAKE_HEARD -> wakeTick(now)
            Phase.COMMAND -> if (now - commandAt > settings.commandMaxMs + COMMAND_GRACE_MS) listen(now) else emptyList()
            Phase.WAITING_PAGE, Phase.WRITING -> {
                val p = pending
                if (p != null && now >= p.deadline) expire(now, p) else emptyList()
            }
            Phase.CONFIRMING ->
                if (now - confirmAt > settings.confirmListenMs + EchoGuard.MAX_MS + CONFIRM_GRACE_MS) {
                    confirmHeard(now, ConfirmAnswer.NONE)
                } else {
                    emptyList()
                }
            else -> emptyList()
        }
    }

    /** Pause by the person (app, notification, voice): the microphone closes until `pause.minutes` later or Resume. */
    fun pause(now: Long): List<Effect> {
        if (!isRunning || phase == Phase.STARTING) return emptyList()
        if (phase == Phase.PAUSED && pauseReason == PauseReason.USER) return emptyList()
        pending = null
        pauseReason = PauseReason.USER
        pausedUntil = now + settings.pauseMinutes * SessionRules.MINUTE_MS
        return listOf(Effect.ReleaseMicrophone) + enter(Phase.PAUSED, now, keepPause = true)
    }

    fun resume(now: Long): List<Effect> =
        if (phase == Phase.PAUSED && pauseReason == PauseReason.USER) resumeListening(now) else emptyList()

    /** The system silenced the capture: a call, or another app took the microphone. Nothing is spoken meanwhile. */
    fun silenced(now: Long, call: Boolean): List<Effect> {
        if (!isRunning || phase == Phase.STARTING || phase == Phase.PAUSED) return emptyList()
        pending = null
        pauseReason = if (call) PauseReason.CALL else PauseReason.MIC_TAKEN
        return listOf(Effect.Mute) + enter(Phase.PAUSED, now, keepPause = true)
    }

    fun unsilenced(now: Long): List<Effect> =
        if (phase == Phase.PAUSED && pauseReason != PauseReason.USER) listen(now) else emptyList()

    fun stop(now: Long, reason: StopReason): List<Effect> {
        if (phase == Phase.STOPPED) return emptyList()
        pending = null
        stopReason = reason
        return enter(Phase.STOPPED, now) + Effect.Stop(reason)
    }

    private fun wakeTick(now: Long): List<Effect> {
        val tone = toneAt
        return when {
            tone != null -> if (now - tone > settings.afterToneWindowMs) listen(now) else emptyList()
            listenOnly -> if (now - wakeAt > settings.commandStartWindowMs) listen(now) else emptyList()
            now - wakeAt >= settings.toneAfterSilenceMs -> {
                toneAt = now
                soundSinceSpot = true
                listOf(Effect.PlayTone(Tone.WAKE), Effect.StateChanged)
            }
            else -> emptyList()
        }
    }

    private fun beginCommand(now: Long): List<Effect> {
        commandAt = now
        return listOf(Effect.BeginCommand) + enter(Phase.COMMAND, now)
    }

    private fun expire(now: Long, p: Pending): List<Effect> {
        pending = null
        if (listenOnly) return listen(now)
        val sentence = if (p.claimed) sentences.checkInApp else sentences.pageTimeout
        return respond(now, sentence, Tone.REFUSAL, null, After.Listen)
    }

    /** Speak (unless listen-only; night keeps only the tones), then `next`. */
    private fun respond(now: Long, text: String?, toneBefore: Tone?, toneAfter: Tone?, next: After): List<Effect> {
        pending = null
        after = next
        if (listenOnly) {
            return when (next) {
                After.Listen, is After.Confirm -> listen(now)
                After.Pause -> pause(now)
                is After.Stop -> stop(now, next.reason)
            }
        }
        val spoken = if (night) null else text?.takeIf(String::isNotBlank)
        soundSinceSpot = true
        return listOf(Effect.Mute, Effect.Say(spoken, toneBefore, toneAfter)) + enter(Phase.ANSWERING, now)
    }

    private fun spokenText(answer: PageAnswer): String? =
        when (answer) {
            is PageAnswer.Logged -> answer.speech
            is PageAnswer.Info -> answer.speech
            is PageAnswer.Refused -> answer.speech
            is PageAnswer.Ask -> answer.speech
            is PageAnswer.Control -> answer.speech
            is PageAnswer.Ignored -> null
        }

    private fun resumeListening(now: Long): List<Effect> = listOf(Effect.AcquireMicrophone) + listen(now)

    private fun listen(now: Long): List<Effect> {
        pending = null
        wakeHit = null
        toneAt = null
        after = After.Listen
        val guard = soundSinceSpot
        soundSinceSpot = false
        return listOf(Effect.Spot(echoGuard = guard)) + enter(Phase.LISTENING, now)
    }

    private fun enter(next: Phase, now: Long, keepPause: Boolean = false): List<Effect> {
        if (!keepPause) {
            pauseReason = null
            pausedUntil = null
        }
        phase = next
        since = now
        return listOf(Effect.StateChanged)
    }

    companion object {
        /** After a granted claim, the page has this long to answer (a local Dexie write). */
        const val WRITE_MS = 5_000L
        /** Stage 2 hung past its own maximum. */
        const val COMMAND_GRACE_MS = 2_000L
        const val CONFIRM_GRACE_MS = 1_500L
    }
}
