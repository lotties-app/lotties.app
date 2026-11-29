package app.lotties.app.wake

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors

/**
 * The always-listening wake word service (docs/design/51-wake-word.md sections 2.5, 3.1, 3.4, 4; the plugin contract in
 * code/web/src/platform/wakeWordTypes.ts). A foreground service of type microphone with a permanent notification,
 * started only by LottiesWakePlugin while the app is on screen (a tap), or acted on from its own notification.
 * START_NOT_STICKY and no boot receiver: after a reboot, a kill or a swipe-away it stays off until the person starts it
 * again; the last-state file (times only) tells the app when it stopped.
 *
 * Stage 1 Vosk spotter, stage 2 the on-device system recogniser fed our audio (Android 13+) or Vosk with the T1 command
 * grammar, stage 3 Vosk yes/no; the page decides and writes, native speaks its answers (offline voice) and tones.
 * Audio and recognised text stay in memory: nothing here writes, logs or sends them.
 */
class LottiesWakeService : Service(), WakeHub.Session, AudioLoop.Events, SystemCommand.Listener {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var settings: WakeSettings
    private lateinit var pin: ModelPin
    private lateinit var strings: Context
    private lateinit var notifier: WakeNotifier
    private lateinit var lastState: LastStateFile

    private var machine: WakeMachine? = null
    private var engine: VoskEngine? = null
    private var audio: AudioLoop? = null
    private var speaker: Speaker? = null
    private var systemCommand: SystemCommand? = null
    private var commandEngine: CommandEngine? = null
    private var missingWords: List<String> = emptyList()
    private val store: ModelStore by lazy { ModelStore.shared(this, pin) }

    private var startedAtWall = 0L
    private var wakeWall = 0L
    private var ownMic = false
    private var lastNoisy = false
    private var inCall = false
    private var silencedByOthers = false
    private var lastSlowTick = 0L
    private var lastMinuteTick = 0L
    private var torn = false

    private val ticker =
        object : Runnable {
            override fun run() {
                tick()
                if (!torn) main.postDelayed(this, TICK_MS)
            }
        }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        settings = WakeSettings.parse(BuildConfig.WAKE_CONFIG_JSON)
        pin = ModelPin.parse(BuildConfig.WAKE_MODEL_JSON)
        lastState = LastStateFile(this)
        WakeHub.session = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> begin()
            ACTION_PAUSE -> machine?.let { perform(it.pause(now())) } ?: stopSelf()
            ACTION_RESUME -> machine?.let { perform(it.resume(now())) } ?: stopSelf()
            ACTION_STOP -> machine?.let { perform(it.stop(now(), StopReason.USER)) } ?: stopSelf()
            else -> if (machine == null) stopSelf()
        }
        return START_NOT_STICKY
    }

    /** Swiped away from the recent apps: listening stops (owner answer Q12). */
    override fun onTaskRemoved(rootIntent: Intent?) {
        machine?.let { perform(it.stop(now(), StopReason.TASK_REMOVED)) }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        if (!torn) {
            // Destroyed without our own stop (the system): record it as an error stop.
            machine?.let { if (it.isRunning) recordStop(StopReason.ERROR) }
            release()
        }
        if (WakeHub.session === this) WakeHub.session = null
        worker.shutdownNow()
        super.onDestroy()
    }

    /* ---- Start ---- */

    private fun begin() {
        if (machine != null) return
        val start = WakeHub.pendingStart
        WakeHub.pendingStart = null
        strings = localized(start?.locale ?: settings.language)
        notifier = WakeNotifier(this, strings, settings.pauseMinutes)
        notifier.ensureChannel()
        // Started with startForegroundService: promote first in every case, so the system never kills the app for a
        // service that did not call startForeground.
        val promoted = promote()
        if (start == null || !promoted) {
            WakeHub.state(stoppedStatus(if (promoted) StopReason.ERROR else StopReason.MICROPHONE_DENIED))
            torn = true
            if (promoted) ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }
        val created =
            WakeMachine(
                settings,
                NativeSentences(
                    pageTimeout = strings.getString(R.string.wake_say_page_timeout),
                    notConfirmed = strings.getString(R.string.wake_say_not_confirmed),
                    checkInApp = strings.getString(R.string.wake_say_check_in_app),
                ),
                listenOnly = start.listenOnly,
                night = start.night,
                newId = { UUID.randomUUID().toString() },
            )
        machine = created
        startedAtWall = System.currentTimeMillis()
        lastState.write(LastState(startedAtWall, startedAtWall))
        val limit = SessionRules.limitMs(start.limitHours, settings) ?: Long.MAX_VALUE
        perform(created.start(now(), limit))
        main.postDelayed(ticker, TICK_MS)
        speaker = Speaker(this, Locale.forLanguageTag(start.locale), main).also { it.init() }
        chooseCommandEngine(start) { chosen ->
            if (chosen == null) {
                fail(StopReason.COMMAND_ENGINE_UNAVAILABLE)
            } else {
                commandEngine = chosen
                worker.execute { prepare(start, chosen) }
            }
        }
    }

    /** Foreground with the microphone type right away (Android 14+ throws without the permission in use). */
    private fun promote(): Boolean =
        try {
            val notification = notifier.build(WakeNotifier.Kind.STARTING, null)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                ServiceCompat.startForeground(
                    this,
                    WakeNotifier.NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
                )
            } else {
                // Android 7 to 10 have no microphone type; the manifest's type does not apply there.
                startForeground(WakeNotifier.NOTIFICATION_ID, notification)
            }
            true
        } catch (error: Exception) {
            false
        }

    /** Stage 2: the system recogniser when it can take our audio here, else Vosk with the T1 grammar, else nothing. */
    private fun chooseCommandEngine(start: StartOptions, done: (CommandEngine?) -> Unit) {
        val grammarOk = start.commandGrammar != null
        when (start.commandEngine) {
            "vosk" -> done(if (grammarOk) CommandEngine.VOSK else null)
            "system" -> SystemCommand.probe(this, start.locale, main) { ok -> done(if (ok) CommandEngine.SYSTEM else null) }
            else ->
                SystemCommand.probe(this, start.locale, main) { ok ->
                    done(
                        when {
                            ok -> CommandEngine.SYSTEM
                            grammarOk -> CommandEngine.VOSK
                            else -> null
                        },
                    )
                }
        }
    }

    /** Worker thread: load the model, check every grammar word (fail closed), make the recognisers, open the mic. */
    private fun prepare(start: StartOptions, chosen: CommandEngine) {
        val modelStore = store
        val folder = modelStore.modelDir()
        if (folder == null || settings.problems(pin).isNotEmpty()) {
            main.post { fail(StopReason.MODEL_PROBLEM) }
            return
        }
        val loaded =
            try {
                VoskEngine.load(folder)
            } catch (error: ModelException) {
                modelStore.markBroken()
                main.post { fail(StopReason.MODEL_PROBLEM) }
                return
            }
        val grammar = if (chosen == CommandEngine.VOSK) start.commandGrammar?.phrases else null
        val words = settings.grammarWords() + (start.commandGrammar?.takeIf { chosen == CommandEngine.VOSK }?.words().orEmpty())
        val missing = loaded.missingWords(words)
        val garbageMissing = settings.distractors.isEmpty() && UNK in missing
        if (missing.isNotEmpty() || garbageMissing) {
            loaded.close()
            main.post {
                missingWords = missing
                fail(StopReason.MODEL_PROBLEM)
            }
            return
        }
        val loop =
            try {
                AudioLoop(this, settings, loaded, grammar, this)
            } catch (error: Exception) {
                loaded.close()
                main.post { fail(StopReason.MODEL_PROBLEM) }
                return
            }
        main.post {
            val current = machine
            if (current == null || !current.isRunning || torn) {
                loop.close()
                loaded.close()
                return@post
            }
            engine = loaded
            audio = loop
            if (chosen == CommandEngine.SYSTEM && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                systemCommand = SystemCommand(this, start.locale, main, this)
            }
            if (!loop.start()) {
                fail(StopReason.AUDIO_ERROR)
                return@post
            }
            perform(current.ready(now()))
        }
    }

    private fun fail(reason: StopReason) {
        val current = machine ?: return
        perform(current.stop(now(), reason))
    }

    /* ---- Effects ---- */

    private fun perform(effects: List<Effect>) {
        for (effect in effects) {
            if (torn) return
            when (effect) {
                Effect.StateChanged -> publish()
                Effect.Spot -> {
                    systemCommand?.cancel()
                    ownMic = false
                    audio?.setMode(AudioLoop.Mode.Spot)
                }
                Effect.Mute -> audio?.setMode(AudioLoop.Mode.Muted)
                Effect.BeginCommand -> beginCommand()
                Effect.BeginConfirm -> audio?.setMode(AudioLoop.Mode.Confirm)
                Effect.ReleaseMicrophone -> {
                    systemCommand?.cancel()
                    speaker?.stop()
                    audio?.stop()
                }
                Effect.AcquireMicrophone -> if (audio?.start() != true) fail(StopReason.AUDIO_ERROR)
                is Effect.PlayTone -> {
                    audio?.ignoreActivityFor(Tones.durationMs(effect.tone) + ECHO_MS)
                    speaker?.tone(effect.tone)
                }
                is Effect.Say -> say(effect)
                is Effect.SendUtterance -> {
                    val wall = System.currentTimeMillis()
                    WakeHub.utterance(WakeWire.utterance(effect.utterance, wakeWall, wall + effect.answerInMs))
                }
                is Effect.SendConfirmation ->
                    WakeHub.confirmation(
                        WakeWire.confirmation(
                            effect.id,
                            effect.token,
                            effect.answer,
                            effect.answerInMs?.let { System.currentTimeMillis() + it },
                        ),
                    )
                is Effect.Stop -> teardown(effect.reason)
            }
        }
    }

    private fun beginCommand() {
        val loop = audio ?: return
        val engineNow = commandEngine
        if (engineNow == CommandEngine.SYSTEM) {
            val feeder = systemCommand?.begin()
            if (feeder == null) {
                machine?.let { perform(it.commandFailed(now())) }
                return
            }
            ownMic = false
            loop.setMode(AudioLoop.Mode.Command(feeder))
        } else {
            loop.setMode(AudioLoop.Mode.Command(null))
        }
    }

    private fun say(effect: Effect.Say) {
        val voice = speaker
        if (voice == null) {
            machine?.let { perform(it.speakingDone(now())) }
            return
        }
        // Our own voice and tones reach the microphone: they never count as the person speaking.
        val tonesMs = listOfNotNull(effect.toneBefore, effect.toneAfter).sumOf { Tones.durationMs(it) }
        val speechMs = effect.text?.let { SPEECH_ESTIMATE_BASE_MS + it.length * SPEECH_ESTIMATE_PER_CHAR_MS } ?: 0L
        audio?.ignoreActivityFor(tonesMs + speechMs + ECHO_MS)
        voice.say(effect.text, effect.toneBefore, effect.toneAfter) {
            machine?.let { perform(it.speakingDone(now())) }
        }
    }

    /* ---- Ticks: deadlines, session limit, calls, battery, heartbeat ---- */

    private fun tick() {
        val current = machine ?: return
        val time = now()
        perform(current.tick(time))
        if (torn) return
        if (time - lastSlowTick >= SECOND_MS) {
            lastSlowTick = time
            checkCall()
            val noisy = audio?.noisy == true
            if (noisy != lastNoisy) {
                lastNoisy = noisy
                publish()
            }
        }
        if (time - lastMinuteTick >= SessionRules.MINUTE_MS) {
            lastMinuteTick = time
            checkBattery()
            if (!torn) lastState.write(LastState(startedAtWall, System.currentTimeMillis()))
        }
    }

    private fun checkCall() {
        val mode = (getSystemService(Context.AUDIO_SERVICE) as AudioManager).mode
        val calling = mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION ||
            mode == AudioManager.MODE_RINGTONE ||
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && mode == AudioManager.MODE_CALL_SCREENING)
        if (calling != inCall) {
            inCall = calling
            silenceChanged()
        }
    }

    private fun checkBattery() {
        val battery = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager ?: return
        val percent = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY).takeIf { it in 0..100 }
        if (SessionRules.batteryStops(percent, battery.isCharging, settings)) fail(StopReason.BATTERY)
    }

    private fun silenceChanged() {
        val current = machine ?: return
        val time = now()
        if (inCall || silencedByOthers) {
            speaker?.stop()
            systemCommand?.cancel()
            perform(current.silenced(time, call = inCall))
        } else {
            perform(current.unsilenced(time))
        }
    }

    /* ---- AudioLoop.Events (audio thread, or main for onSilenced) ---- */

    override fun onWake(hit: WakeHit, lagMs: Long, speechGoingOn: Boolean, noisy: Boolean) {
        main.post {
            wakeWall = System.currentTimeMillis() - lagMs
            machine?.let { perform(it.wake(now(), hit, speechGoingOn, noisy)) }
        }
    }

    override fun onSpeechStarted() {
        main.post { machine?.let { perform(it.speechStarted(now())) } }
    }

    override fun onCommandHeard(alternatives: List<String>) {
        main.post {
            val heard = Heard(alternatives, alternatives.map { null }, CommandEngine.VOSK, AudioPath.OURS)
            machine?.let { perform(it.commandHeard(now(), heard)) }
        }
    }

    override fun onCommandAudioEnded() = Unit

    override fun onConfirm(answer: ConfirmAnswer) {
        main.post { machine?.let { perform(it.confirmHeard(now(), answer)) } }
    }

    override fun onSilenced(silenced: Boolean) {
        main.post {
            // During stage 2 on the system recogniser, our capture going silent means the recogniser opened the
            // microphone itself instead of reading our pipe: recorded on the utterance, not a pause.
            if (machine?.phase == Phase.COMMAND && commandEngine == CommandEngine.SYSTEM) {
                if (silenced) ownMic = true
                return@post
            }
            silencedByOthers = silenced
            silenceChanged()
        }
    }

    override fun onAudioError() {
        main.post { fail(StopReason.AUDIO_ERROR) }
    }

    /* ---- SystemCommand.Listener (main) ---- */

    override fun onHeard(alternatives: List<String>, confidences: List<Double?>) {
        val path = if (ownMic) AudioPath.OWN_MIC else AudioPath.OURS
        machine?.let { perform(it.commandHeard(now(), Heard(alternatives, confidences, CommandEngine.SYSTEM, path))) }
    }

    override fun onFailed() {
        machine?.let { perform(it.commandFailed(now())) }
    }

    /* ---- WakeHub.Session (main thread; the plugin posts to main) ---- */

    override fun status(): JSONObject = statusJson()

    override fun pause(): JSONObject {
        machine?.let { perform(it.pause(now())) }
        return statusJson()
    }

    override fun resume(): JSONObject {
        machine?.let { perform(it.resume(now())) }
        return statusJson()
    }

    override fun stop(reason: StopReason): JSONObject {
        machine?.let { perform(it.stop(now(), reason)) }
        return statusJson()
    }

    override fun claim(id: String): Boolean {
        val current = machine ?: return false
        val outcome = current.claim(now(), id)
        perform(outcome.effects)
        return outcome.accepted
    }

    override fun answer(answer: PageAnswer): Boolean {
        val current = machine ?: return false
        val outcome = current.answer(now(), answer)
        perform(outcome.effects)
        return outcome.accepted
    }

    /* ---- State out ---- */

    private fun publish() {
        val status = statusJson()
        WakeHub.state(status)
        val current = machine ?: return
        if (current.phase == Phase.STOPPED || !::notifier.isInitialized) return
        val kind =
            when {
                current.phase == Phase.STARTING -> WakeNotifier.Kind.STARTING
                current.phase != Phase.PAUSED -> WakeNotifier.Kind.LISTENING
                current.pauseReason == PauseReason.USER -> WakeNotifier.Kind.PAUSED_USER
                current.pauseReason == PauseReason.CALL -> WakeNotifier.Kind.PAUSED_CALL
                else -> WakeNotifier.Kind.PAUSED_MICROPHONE
            }
        notifier.update(kind, current.pausedUntil?.let(::wall))
    }

    private fun statusJson(): JSONObject {
        val current = machine
        val modelStatus = store.status()
        val speech =
            when (speaker?.offlineVoice) {
                true -> "offline_voice"
                false -> "tones_only"
                null -> "unknown"
            }
        if (current == null) {
            return WakeWire.status(Phase.OFF, null, null, null, null, false, false, null, false, emptyList(), modelStatus, speech)
        }
        val reason =
            when (current.phase) {
                Phase.PAUSED -> current.pauseReason?.wire
                Phase.STOPPED -> current.stopReason?.wire
                else -> null
            }
        return WakeWire.status(
            phase = current.phase,
            reason = reason,
            since = wall(current.since),
            sessionEndsAt = current.sessionEndsAt?.let(::wall),
            pausedUntil = current.pausedUntil?.let(::wall),
            listenOnly = current.listenOnly,
            night = current.night,
            commandEngine = commandEngine,
            noisy = audio?.noisy == true,
            missingWords = missingWords,
            model = modelStatus,
            speech = speech,
        )
    }

    private fun stoppedStatus(reason: StopReason): JSONObject =
        WakeWire.status(
            Phase.STOPPED,
            reason.wire,
            System.currentTimeMillis(),
            null,
            null,
            false,
            false,
            null,
            false,
            emptyList(),
            store.status(),
            "unknown",
        )

    /* ---- Stop ---- */

    private fun teardown(reason: StopReason) {
        if (torn) return
        recordStop(reason)
        torn = true
        main.removeCallbacks(ticker)
        release()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun recordStop(reason: StopReason) {
        val nowWall = System.currentTimeMillis()
        lastState.write(LastState(startedAtWall.takeIf { it > 0 } ?: nowWall, nowWall, nowWall, reason.wire))
    }

    private fun release() {
        systemCommand?.cancel()
        systemCommand = null
        speaker?.shutdown()
        speaker = null
        val loop = audio
        val model = engine
        audio = null
        engine = null
        loop?.stop()
        // Recognisers and the model are freed off the main thread, after the audio thread has stopped.
        runCatching {
            worker.execute {
                loop?.close()
                model?.close()
            }
        }
    }

    /* ---- Clocks and strings ---- */

    /** Monotonic ms (counts deep sleep): the machine's clock. */
    private fun now(): Long = SystemClock.elapsedRealtime()

    private fun wall(monotonic: Long): Long = System.currentTimeMillis() - (SystemClock.elapsedRealtime() - monotonic)

    /** The service speaks and shows the session's language (pt-BR), whatever the phone's language. */
    private fun localized(locale: String): Context {
        val configuration = Configuration(resources.configuration)
        configuration.setLocale(Locale.forLanguageTag(locale))
        return createConfigurationContext(configuration)
    }

    companion object {
        const val ACTION_START = "app.lotties.app.wake.START"
        const val ACTION_PAUSE = "app.lotties.app.wake.PAUSE"
        const val ACTION_RESUME = "app.lotties.app.wake.RESUME"
        const val ACTION_STOP = "app.lotties.app.wake.STOP"

        private const val TICK_MS = 250L
        private const val SECOND_MS = 1_000L
        private const val ECHO_MS = 250L
        private const val SPEECH_ESTIMATE_BASE_MS = 600L
        private const val SPEECH_ESTIMATE_PER_CHAR_MS = 70L

        /** Only LottiesWakePlugin calls this, from a tap while the app is on screen. */
        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, LottiesWakeService::class.java).setAction(ACTION_START))
        }
    }
}
