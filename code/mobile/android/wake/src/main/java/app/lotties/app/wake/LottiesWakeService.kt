package app.lotties.app.wake

import android.app.KeyguardManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import androidx.core.app.ServiceCompat
import org.json.JSONObject
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * The always-listening wake word service (docs/design/51-wake-word.md sections 2.5, 3.1, 3.4, 3.6, 3.7, 4). A foreground
 * service of type microphone with a permanent notification, started only by LottiesWakePlugin while the app is on
 * screen (a tap, with `startService`: the service then promotes itself, and a failed promotion just stops it), or acted
 * on from its own notification. START_NOT_STICKY and no boot receiver: after a reboot, a kill or a swipe-away it stays
 * off until the person starts it again; the last-state file (times only) tells the app when it stopped.
 *
 * Stage 1 Vosk spotter, stage 2 the on-device system recogniser fed our audio (Android 13+) or Vosk with the T1 command
 * grammar, stage 3 Vosk yes/no; the page decides and writes, native speaks its answers (offline voice) and tones.
 * One wake language per session (pt-BR or en, from the start options): its config, model, strings, voice and
 * recogniser tag. Everything it sends carries the session id, the account key given at start and the language; a call
 * for another session or account is refused. Audio and recognised text stay in memory: nothing here writes, logs or
 * sends them.
 */
class LottiesWakeService : Service(), WakeHub.Session, AudioLoop.Events, SystemCommand.Listener {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    /** Every wake language of the build (BuildConfig.WAKE_DATA_JSON); empty when it cannot be read (fail closed). */
    private val languages: Map<String, WakeLanguageData> by lazy {
        runCatching { WakeLanguages.parse(BuildConfig.WAKE_DATA_JSON) }.getOrDefault(emptyMap())
    }
    /** The session's language data, set by `begin`. */
    private lateinit var data: WakeLanguageData
    private val settings: WakeSettings get() = data.settings
    private lateinit var strings: Context
    private lateinit var notifier: WakeNotifier
    private lateinit var lastState: LastStateFile

    private var machine: WakeMachine? = null
    private var session: SessionRef? = null
    private var engine: VoskEngine? = null
    private var audio: AudioLoop? = null
    private var speaker: Speaker? = null
    private var systemCommand: SystemCommand? = null
    private var commandEngine: CommandEngine? = null
    private var missingWords: List<String> = emptyList()
    /** The session's extra voice phrases the model dropped (null: no extra, or not on Vosk), for `WakeStatus`. */
    private var extraDropped: Int? = null
    /** The on-device recogniser language the probe resolved (stage 2 on the system recogniser). */
    private var systemTag: String? = null
    private var cpu: PowerManager.WakeLock? = null
    private val store: ModelStore get() = ModelStore.shared(this, data.pin, WakeLanguages.pins(languages))

    private var startedAtWall = 0L
    private var wakeWall = 0L
    /** Whether the keyguard showed at the last wake (null: unknown), for `WakeStatus.lastWake`. */
    private var wakeLocked: Boolean? = null
    private var inCall = false
    private var silencedByOthers = false
    /** Our capture went silent during stage 2 on the system recogniser (AudioPathRule decides at its end). */
    private var silencedInCommand = false
    private var lastSlowTick = 0L
    private var lastMinuteTick = 0L

    /** Once true, nothing runs any more: every callback, tick and post checks it. */
    private var torn = false

    private val ticker =
        object : Runnable {
            override fun run() {
                if (torn) return
                tick()
                if (!torn) main.postDelayed(this, TICK_MS)
            }
        }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        lastState = LastStateFile(this)
        WakeHub.gate.serviceCreated()
        WakeHub.session = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (torn) {
            stopSelf()
            return START_NOT_STICKY
        }
        when (intent?.action) {
            ACTION_START -> begin()
            ACTION_PAUSE -> machine?.let { perform(it.pause(now())) } ?: stopSelf()
            ACTION_RESUME -> machine?.let { perform(it.resume(now())) } ?: stopSelf()
            ACTION_STOP -> machine?.let { perform(it.stop(now(), StopReason.USER)) } ?: stopSelf()
            // Swiped away (Android 14+ allows it for foreground services): listening never goes on unseen.
            ACTION_DISMISSED -> if (machine == null) stopSelf() else showNotification(force = true)
            else -> if (machine == null) stopSelf()
        }
        return START_NOT_STICKY
    }

    /** Swiped away from the recent apps: listening stops (owner answer Q12). */
    override fun onTaskRemoved(rootIntent: Intent?) {
        stopSession(StopReason.TASK_REMOVED)
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        // Destroyed without our own stop (the system): the same teardown, recorded as an error stop.
        stopSession(StopReason.ERROR)
        teardown(StopReason.ERROR, fromDestroy = true)
        if (WakeHub.session === this) WakeHub.session = null
        WakeHub.gate.serviceDestroyed()
        worker.shutdownNow()
        super.onDestroy()
    }

    /* ---- Start ---- */

    private fun begin() {
        if (machine != null || ::data.isInitialized) return
        // The options the plugin reserved; null when the page stopped (stop, sign-out, account switch, opt-out) before
        // Android delivered this start: then nothing is opened and nothing is said (the plugin already published it).
        val start = WakeHub.gate.take()
        val chosen = start?.let { languages[it.language] }
        if (start == null || chosen == null) {
            if (start != null) WakeHub.state(stoppedStatus(StopReason.MODEL_PROBLEM, start))
            teardown(StopReason.ERROR, fromDestroy = false, record = false)
            return
        }
        data = chosen
        session = SessionRef(UUID.randomUUID().toString(), start.accountKey, start.language)
        strings = localized(start.locale)
        notifier = WakeNotifier(this, strings, settings.pauseMinutes)
        notifier.ensureChannel()
        // Started with startService (not startForegroundService): a refused promotion simply stops the service.
        if (!promote()) {
            WakeHub.state(stoppedStatus(StopReason.MICROPHONE_DENIED, start))
            teardown(StopReason.ERROR, fromDestroy = false, record = false)
            return
        }
        if (!notifier.visible()) {
            WakeHub.state(stoppedStatus(StopReason.NOTIFICATIONS_DENIED, start))
            teardown(StopReason.NOTIFICATIONS_DENIED, fromDestroy = false, record = false)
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
        chooseCommandEngine(start) { engine ->
            // The probe answers later: a stop meanwhile (torn, or the machine stopped) wins, nothing is prepared.
            when {
                torn || machine?.isRunning != true -> Unit
                engine == null -> fail(StopReason.COMMAND_ENGINE_UNAVAILABLE)
                else -> {
                    commandEngine = engine
                    if (!submit { prepare(start, engine) }) fail(StopReason.ERROR)
                }
            }
        }
    }

    /** Runs `task` on the worker; false once the service is torn down or the worker is shut (never throws). */
    private fun submit(task: () -> Unit): Boolean {
        if (torn) return false
        return try {
            worker.execute { task() }
            true
        } catch (error: RejectedExecutionException) {
            false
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
        val probed: (String?) -> CommandEngine? = { tag ->
            systemTag = tag
            if (tag != null) CommandEngine.SYSTEM else null
        }
        when (start.commandEngine) {
            "vosk" -> done(if (grammarOk) CommandEngine.VOSK else null)
            "system" -> SystemCommand.probe(this, start.locale, main) { tag -> done(probed(tag)) }
            else ->
                SystemCommand.probe(this, start.locale, main) { tag ->
                    done(probed(tag) ?: if (grammarOk) CommandEngine.VOSK else null)
                }
        }
    }

    /** Worker thread: load the model, check every grammar word (fail closed), make the recognisers, open the mic. */
    private fun prepare(start: StartOptions, chosen: CommandEngine) {
        val folder = store.modelDir()
        if (folder == null || data.problems().isNotEmpty()) {
            main.post { fail(StopReason.MODEL_PROBLEM) }
            return
        }
        val loaded =
            try {
                VoskEngine.load(folder)
            } catch (error: ModelException) {
                // Deleted only when the files no longer match what was installed (never for out of memory).
                store.loadFailed(error.cause)
                main.post { fail(StopReason.MODEL_PROBLEM) }
                return
            }
        val vosk = start.commandGrammar?.takeIf { chosen == CommandEngine.VOSK }
        // The base words fail closed as before; the extra voice phrases (design 53) only lose the phrases with a word
        // the model lacks, counted for the status.
        val words = settings.grammarWords() + vosk?.words().orEmpty()
        val missing = loaded.missingWords(words)
        if (missing.isNotEmpty()) {
            loaded.close()
            main.post {
                missingWords = missing
                fail(StopReason.MODEL_PROBLEM)
            }
            return
        }
        val kept = vosk?.takeIf { it.extra != null }?.let { it.keepExtra(loaded.missingWords(it.extraWords())) }
        val grammar = vosk?.let { it.phrases + kept?.phrases.orEmpty() }
        val loop =
            try {
                AudioLoop(this, settings, loaded, grammar, this)
            } catch (error: Throwable) {
                loaded.close()
                main.post { fail(StopReason.MODEL_PROBLEM) }
                return
            }
        main.post {
            val current = machine
            if (torn || current == null || !current.isRunning) {
                // Stopped (or destroyed) while the model was loading: nothing is opened.
                loop.close { loaded.close() }
                return@post
            }
            engine = loaded
            audio = loop
            extraDropped = kept?.dropped
            val tag = systemTag
            if (chosen == CommandEngine.SYSTEM && tag != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                systemCommand = SystemCommand(this, tag, main, this)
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

    private fun stopSession(reason: StopReason) {
        if (torn) return
        val current = machine
        if (current != null && current.isRunning) perform(current.stop(now(), reason))
    }

    /* ---- Effects ---- */

    private fun perform(effects: List<Effect>) {
        for (effect in effects) {
            if (torn) return
            when (effect) {
                Effect.StateChanged -> publish()
                is Effect.Spot -> {
                    systemCommand?.cancel()
                    silencedInCommand = false
                    // After our own sentence or tone: the echo guard before the spotter listens again.
                    audio?.setMode(AudioLoop.Mode.Spot(if (effect.echoGuard) EchoGuard.guardMs(wirelessOutput()) else 0L))
                }
                Effect.Mute -> audio?.setMode(AudioLoop.Mode.Muted)
                Effect.BeginCommand -> beginCommand()
                Effect.BeginConfirm -> audio?.setMode(AudioLoop.Mode.Confirm(EchoGuard.guardMs(wirelessOutput())))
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
                    val ref = session ?: continue
                    val wall = System.currentTimeMillis()
                    WakeHub.utterance(WakeWire.utterance(effect.utterance, wakeWall, wall + effect.answerInMs, ref))
                }
                is Effect.SendConfirmation -> {
                    val ref = session ?: continue
                    WakeHub.confirmation(
                        WakeWire.confirmation(
                            effect.id,
                            effect.token,
                            effect.answer,
                            effect.answerInMs?.let { System.currentTimeMillis() + it },
                            ref,
                        ),
                    )
                }
                is Effect.Stop -> teardown(effect.reason, fromDestroy = false)
            }
        }
    }

    private fun beginCommand() {
        val loop = audio ?: return
        silencedInCommand = false
        if (commandEngine == CommandEngine.SYSTEM) {
            val feeder = systemCommand?.begin()
            if (feeder == null) {
                machine?.let { perform(it.commandFailed(now())) }
                return
            }
            loop.setMode(AudioLoop.Mode.Command(feeder))
        } else {
            loop.setMode(AudioLoop.Mode.Command(null))
        }
    }

    private fun say(effect: Effect.Say) {
        val voice = speaker
        if (voice == null) {
            machine?.let { perform(it.speakingDone(now(), spoke = false)) }
            return
        }
        // Our own voice and tones reach the microphone: they never count as the person speaking.
        val tonesMs = listOfNotNull(effect.toneBefore, effect.toneAfter).sumOf { Tones.durationMs(it) }
        val speechMs = effect.text?.let { SPEECH_ESTIMATE_BASE_MS + it.length * SPEECH_ESTIMATE_PER_CHAR_MS } ?: 0L
        audio?.ignoreActivityFor(tonesMs + speechMs + ECHO_MS)
        voice.say(effect.text, effect.toneBefore, effect.toneAfter) { spoke ->
            if (!torn) machine?.let { perform(it.speakingDone(now(), spoke)) }
        }
    }

    /** A Bluetooth or hearing-aid output plays later than the engine's "done": the echo guard is longer then. */
    private fun wirelessOutput(): Boolean {
        val manager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return true
        val wireless = mutableSetOf(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) wireless += AudioDeviceInfo.TYPE_HEARING_AID
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            wireless += AudioDeviceInfo.TYPE_BLE_HEADSET
            wireless += AudioDeviceInfo.TYPE_BLE_SPEAKER
        }
        return runCatching { manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in wireless } }.getOrDefault(true)
    }

    /* ---- Ticks: deadlines, session limit, notification, calls, battery, heartbeat ---- */

    private fun tick() {
        if (torn) return
        val current = machine ?: return
        val time = now()
        perform(current.tick(time))
        if (torn) return
        if (time - lastSlowTick >= SECOND_MS) {
            lastSlowTick = time
            // Notifications turned off or our channel blocked: listening stops (it never goes on unseen).
            if (!notifier.visible()) {
                fail(StopReason.NOTIFICATIONS_DENIED)
                return
            }
            checkCall()
            if (torn) return
            publishIfNoisyChanged()
        }
        if (time - lastMinuteTick >= SessionRules.MINUTE_MS) {
            lastMinuteTick = time
            checkBattery()
            if (!torn) lastState.write(LastState(startedAtWall, System.currentTimeMillis()))
        }
    }

    private var lastNoisy = false

    private fun publishIfNoisyChanged() {
        val noisy = audio?.noisy == true
        if (noisy != lastNoisy) {
            lastNoisy = noisy
            publish()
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
        // During stage 2 on the system recogniser the decision waits for its end (onHeard, onFailed).
        if (current.phase == Phase.COMMAND && commandEngine == CommandEngine.SYSTEM) return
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
            if (torn) return@post
            wakeWall = System.currentTimeMillis() - lagMs
            wakeLocked = (getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isKeyguardLocked
            machine?.let { perform(it.wake(now(), hit, speechGoingOn, noisy)) }
        }
    }

    override fun onSpeechStarted() {
        main.post { if (!torn) machine?.let { perform(it.speechStarted(now())) } }
    }

    override fun onCommandHeard(alternatives: List<String>) {
        main.post {
            if (torn) return@post
            val heard = Heard(alternatives, alternatives.map { null }, CommandEngine.VOSK, AudioPath.OURS)
            machine?.let { perform(it.commandHeard(now(), heard)) }
        }
    }

    override fun onCommandAudioEnded() = Unit

    override fun onConfirm(answer: ConfirmAnswer) {
        main.post { if (!torn) machine?.let { perform(it.confirmHeard(now(), answer)) } }
    }

    override fun onSilenced(silenced: Boolean) {
        main.post {
            if (torn) return@post
            silencedByOthers = silenced
            if (silenced && machine?.phase == Phase.COMMAND && commandEngine == CommandEngine.SYSTEM) silencedInCommand = true
            silenceChanged()
        }
    }

    override fun onAudioError() {
        main.post { if (!torn) fail(StopReason.AUDIO_ERROR) }
    }

    /* ---- SystemCommand.Listener (main) ---- */

    override fun onHeard(alternatives: List<String>, confidences: List<Double?>) {
        if (torn) return
        val current = machine ?: return
        val silencedNow = silencedByOthers || audio?.isSilenced == true
        when (AudioPathRule.decide(silencedInCommand, silencedNow, alternatives.isNotEmpty())) {
            AudioPathRule.Decision.OURS ->
                perform(current.commandHeard(now(), Heard(alternatives, confidences, CommandEngine.SYSTEM, AudioPath.OURS)))
            AudioPathRule.Decision.OWN_MIC ->
                perform(current.commandHeard(now(), Heard(alternatives, confidences, CommandEngine.SYSTEM, AudioPath.OWN_MIC)))
            // Another app has the microphone: what came back is dropped, and the session pauses as for a capturer.
            AudioPathRule.Decision.DEAF, AudioPathRule.Decision.NOTHING -> perform(current.commandFailed(now()))
        }
        silencedInCommand = false
        silenceChanged()
    }

    override fun onFailed() {
        if (torn) return
        machine?.let { perform(it.commandFailed(now())) }
        silencedInCommand = false
        silenceChanged()
    }

    /* ---- WakeHub.Session (main thread; the plugin posts to main) ---- */

    override fun language(): String? = if (::data.isInitialized) data.language else null

    override fun status(): JSONObject = statusJson()

    override fun pause(): JSONObject {
        if (!torn) machine?.let { perform(it.pause(now())) }
        return statusJson()
    }

    override fun resume(): JSONObject {
        if (!torn) machine?.let { perform(it.resume(now())) }
        return statusJson()
    }

    override fun stop(reason: StopReason): JSONObject {
        // Before this instance took its start options: the reservation is cancelled, so `begin` finds nothing.
        if (machine == null) WakeHub.gate.cancel()
        stopSession(reason)
        return statusJson()
    }

    override fun claim(id: String, ref: SessionRef): Boolean {
        val current = machine ?: return false
        if (torn || !ref.matches(session)) return false
        val outcome = current.claim(now(), id)
        perform(outcome.effects)
        return outcome.accepted
    }

    override fun answer(answer: PageAnswer, ref: SessionRef): Boolean {
        val current = machine ?: return false
        if (torn || !ref.matches(session)) return false
        val outcome = current.answer(now(), answer)
        perform(outcome.effects)
        return outcome.accepted
    }

    /* ---- State out ---- */

    private fun publish() {
        WakeHub.state(statusJson())
        showNotification(force = false)
        holdCpu()
    }

    /**
     * The partial wake lock of a pause by the person (CpuHold): the microphone is closed then, so nothing else keeps
     * the phone awake for the end of the pause, the session limit and the battery check. Released on any other phase.
     */
    private fun holdCpu() {
        val current = machine
        val timeout =
            if (torn || current == null) null else CpuHold.timeoutMs(current.phase, current.pauseReason, current.pausedUntil, now())
        if (timeout == null) {
            releaseCpu()
            return
        }
        val lock =
            cpu ?: runCatching {
                (getSystemService(Context.POWER_SERVICE) as PowerManager)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, CPU_TAG)
                    .apply { setReferenceCounted(false) }
            }.getOrNull()?.also { cpu = it } ?: return
        runCatching { lock.acquire(timeout) }
    }

    private fun releaseCpu() {
        cpu?.let { lock -> runCatching { if (lock.isHeld) lock.release() } }
    }

    private fun showNotification(force: Boolean) {
        val current = machine ?: return
        if (torn || current.phase == Phase.STOPPED || !::notifier.isInitialized) return
        val kind =
            when {
                current.phase == Phase.STARTING -> WakeNotifier.Kind.STARTING
                current.phase != Phase.PAUSED -> WakeNotifier.Kind.LISTENING
                current.pauseReason == PauseReason.USER -> WakeNotifier.Kind.PAUSED_USER
                current.pauseReason == PauseReason.CALL -> WakeNotifier.Kind.PAUSED_CALL
                else -> WakeNotifier.Kind.PAUSED_MICROPHONE
            }
        if (!notifier.update(kind, current.pausedUntil?.let(::wall), force)) fail(StopReason.NOTIFICATIONS_DENIED)
    }

    private fun statusJson(): JSONObject {
        val current = machine
        val modelStatus = ModelStore.statuses(this, languages)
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
            models = modelStatus,
            speech = speech,
            session = session,
            lastWake = current.lastWake?.let { WakeMoment(it, wakeWall, wakeLocked) },
            meters = meters(),
            extraDropped = extraDropped,
        )
    }

    /** CPU time, battery and rejected candidates for the soak (design 51 section 6.5); no speech, no audio. */
    private fun meters(): Meters {
        val battery = getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val percent = battery?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.takeIf { it in 0..100 }
        return Meters(Process.getElapsedCpuTime(), percent, battery?.isCharging, audio?.rejectedCandidates)
    }

    /** A start that never became a session: stopped, with the account and language it was for (no session id). */
    private fun stoppedStatus(reason: StopReason, start: StartOptions): JSONObject =
        WakeWire.status(
            Phase.STOPPED,
            reason.wire,
            System.currentTimeMillis(),
            null,
            null,
            start.listenOnly,
            start.night,
            null,
            false,
            emptyList(),
            ModelStore.statuses(this, languages),
            "unknown",
            SessionRef("", start.accountKey, start.language),
        )

    /* ---- Stop: one teardown, run once, from a stop or from onDestroy ---- */

    private fun teardown(reason: StopReason, fromDestroy: Boolean, record: Boolean = true) {
        if (torn) return
        torn = true
        main.removeCallbacks(ticker)
        releaseCpu()
        if (record && machine != null) recordStop(reason)
        release()
        runCatching { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) }
        if (!fromDestroy) stopSelf()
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
        // The recognisers, then the model, are freed only after the audio thread has ended (AudioLoop.close).
        if (loop != null) loop.close { model?.close() } else model?.close()
    }

    /* ---- Clocks and strings ---- */

    /** Monotonic ms (counts deep sleep): the machine's clock. */
    private fun now(): Long = SystemClock.elapsedRealtime()

    private fun wall(monotonic: Long): Long = System.currentTimeMillis() - (SystemClock.elapsedRealtime() - monotonic)

    /**
     * The service speaks and shows the session's language, whatever the phone's: `pt-BR` reads values-pt-rBR, an
     * English tag (`en-GB`...) reads values (English).
     */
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
        const val ACTION_DISMISSED = "app.lotties.app.wake.DISMISSED"

        private const val TICK_MS = 250L
        private const val SECOND_MS = 1_000L
        private const val ECHO_MS = 250L
        private const val SPEECH_ESTIMATE_BASE_MS = 600L
        private const val SPEECH_ESTIMATE_PER_CHAR_MS = 70L
        private const val CPU_TAG = "lotties:wake-pause"

        /**
         * Only LottiesWakePlugin calls this, from a tap while the app is on screen (a foreground app may start a
         * service; the service then calls startForeground with the microphone type itself).
         */
        fun start(context: Context) {
            context.startService(Intent(context, LottiesWakeService::class.java).setAction(ACTION_START))
        }
    }
}
