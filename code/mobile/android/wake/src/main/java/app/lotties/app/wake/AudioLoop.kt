package app.lotties.app.wake

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import org.vosk.Recognizer
import kotlin.math.roundToLong

/**
 * The microphone and everything that reads it (docs/design/51-wake-word.md section 2.5): one `AudioRecord` at 16 kHz
 * mono (source VOICE_RECOGNITION, not privacy-sensitive, so Google Assistant keeps working), a 3 s ring buffer, the
 * energy gate, the stage 1 spotter, and stage 2 or 3 when the service asks. Runs on its own thread; the recognisers
 * are used only here. Audio never leaves memory: it is not written, logged or sent, except into the on-device system
 * recogniser's pipe during stage 2 (SystemCommand). Events are called on the audio thread; the service posts them on.
 */
class AudioLoop(
    private val context: Context,
    private val settings: WakeSettings,
    engine: VoskEngine,
    /** Stage 2 on Vosk: its grammar; null when stage 2 runs on the system recogniser. */
    commandGrammar: List<String>?,
    private val events: Events,
) {
    interface Events {
        /** A wake; `lagMs`: how long ago the wake word ended; `speechGoingOn`: the person is still talking. */
        fun onWake(hit: WakeHit, lagMs: Long, speechGoingOn: Boolean, noisy: Boolean)

        fun onSpeechStarted()

        /** Stage 2 on Vosk ended with its n-best texts (possibly none). */
        fun onCommandHeard(alternatives: List<String>)

        /** Stage 2 on the system recogniser: our end of the command audio (the pipe was closed). */
        fun onCommandAudioEnded()

        fun onConfirm(answer: ConfirmAnswer)

        /** The system silenced our capture (a call, another app), or gave it back. */
        fun onSilenced(silenced: Boolean)

        fun onAudioError()
    }

    sealed interface Mode {
        /**
         * Stage 1. `guardMs` > 0 after the phone spoke or played a tone: audio is discarded for that long first (the
         * echo guard), and nothing heard before the mode began reaches the spotter (no pre-roll into our own voice).
         */
        data class Spot(val guardMs: Long = 0) : Mode

        data object Muted : Mode

        /** Stage 2 from the end of the last wake word: into `feeder` (system recogniser) or, when null, Vosk. */
        data class Command(val feeder: PipeFeeder?) : Mode

        /** Stage 3 after our own question: discard `guardMs` after playback (echo), then the yes/no grammar. */
        data class Confirm(val guardMs: Long) : Mode
    }

    private class Request(val generation: Int, val mode: Mode)

    private val rate = settings.sampleRateHz
    private val ring = RingBuffer((rate * settings.ringBufferMs / 1000).toInt())
    private val gate = EnergyGate(FRAME_MS, settings.gateOpenAboveNoiseDb, settings.gateOpenForMs, settings.adaptiveWindowMs)
    private val activity = FrameActivity((settings.ringBufferMs / FRAME_MS).toInt().coerceAtLeast(1))
    private val timeline = FeedTimeline()
    private val matcher = WakeMatcher(settings.wakePhrases)
    private val debounce = WakeDebounce()
    private val spotter: Recognizer = engine.recognizer(settings.wakeGrammar(), rate, words = true)
    private val confirmer: Recognizer = engine.recognizer(settings.confirmGrammar(), rate, words = true)
    private val commander: Recognizer? =
        commandGrammar?.let { engine.recognizer(it, rate, words = false, alternatives = COMMAND_ALTERNATIVES) }

    private val preRollSamples = rate * settings.gatePreRollMs / 1000
    private val chunk = ShortArray(rate * SPOT_CHUNK_MS / 1000)
    private var chunkFill = 0
    private var chunkStart = 0L
    private var lastFedEnd = 0L

    /**
     * Final spotter results that held a wake phrase below the threshold since this loop started (the soak's rejected
     * candidates, design 51 section 6.4). Written on the audio thread only, read by the service for its status.
     */
    @Volatile
    var rejectedCandidates: Int = 0
        private set

    private var active: Mode = Mode.Muted
    private var applied = -1
    private var awaiting = false
    private var speechReported = false
    private var wakeEnd = 0L
    private var commandFrom = 0L
    private var commandPrimed = false
    private var speechSeen = false
    private var confirmWindow = ConfirmWindow(EchoGuard.BASE_MS, settings.confirmListenMs)
    private var confirmerFed = 0L
    private var windowStartSeconds = -1.0
    private var spotGuardUntil = 0L

    /** Hand-off between `stop`/`close` and an audio thread that did not end in time (it then cleans up itself). */
    private val lock = Any()
    private var threadDone = true
    private var releaseOnExit = false
    private var closeOnExit: (() -> Unit)? = null
    private var closed = false

    @Volatile
    private var request = Request(0, Mode.Muted)

    @Volatile
    private var running = false

    @Volatile
    private var silenced = false

    @Volatile
    private var ignoreActivityUntil = 0L

    /** Whether the system silences our capture right now (a call, another app). */
    val isSilenced: Boolean get() = silenced

    /** The gate was open most of the last window (TV, crying): the wake threshold is raised. */
    @Volatile
    var noisy = false
        private set

    private var record: AudioRecord? = null
    private var thread: Thread? = null
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private var recordingCallback: AudioManager.AudioRecordingCallback? = null

    fun setMode(mode: Mode) {
        request = Request(request.generation + 1, mode)
    }

    /** Frames of the next `ms` never count as speech (our own tone or voice in the microphone). */
    fun ignoreActivityFor(ms: Long) {
        ignoreActivityUntil = System.nanoTime() + ms * 1_000_000
    }

    /** Opens the microphone; false when it cannot (no permission, busy, error). Muted until `setMode`. */
    @SuppressLint("MissingPermission")
    fun start(): Boolean {
        if (running) return true
        // An earlier audio thread that has not ended yet still owns the recognisers: no second one.
        synchronized(lock) { if (!threadDone || closed) return false }
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return false
        }
        val minimum = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minimum <= 0) return false
        val created =
            try {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    rate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minimum, rate * 2),
                )
            } catch (error: Exception) {
                return false
            }
        if (created.state != AudioRecord.STATE_INITIALIZED) {
            created.release()
            return false
        }
        try {
            created.startRecording()
        } catch (error: Exception) {
            created.release()
            return false
        }
        if (created.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            runCatching { created.stop() }
            created.release()
            return false
        }
        record = created
        silenced = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) watchSilencing(created)
        request = Request(request.generation + 1, Mode.Muted)
        applied = -1
        synchronized(lock) {
            threadDone = false
            releaseOnExit = false
        }
        running = true
        thread = Thread(::loop, "lotties-wake-audio").also { it.start() }
        return true
    }

    /**
     * Closes the microphone and forgets the audio in memory. Stopping the recording unblocks the thread's read; if it
     * still has not ended after JOIN_MS (a slow decode), it releases the recording and the memory itself on its way out.
     */
    fun stop() {
        running = false
        recordingCallback?.let { runCatching { audioManager.unregisterAudioRecordingCallback(it) } }
        recordingCallback = null
        record?.let { current -> runCatching { current.stop() } }
        thread?.let { runCatching { it.join(JOIN_MS) } }
        thread = null
        synchronized(lock) {
            if (threadDone) releaseRecordAndMemory() else releaseOnExit = true
        }
    }

    /**
     * After `stop`: frees the recognisers, then runs `after` (the owner frees the model there). Never while the audio
     * thread may still use them: then the thread does both when it ends.
     */
    fun close(after: () -> Unit = {}) {
        stop()
        synchronized(lock) {
            if (closed) return
            closed = true
            if (threadDone) {
                freeRecognisers()
                after()
            } else {
                closeOnExit = after
            }
        }
    }

    /** The caller holds `lock` and the audio thread is not running. */
    private fun releaseRecordAndMemory() {
        record?.let { current ->
            runCatching { current.stop() }
            runCatching { current.release() }
        }
        record = null
        (active as? Mode.Command)?.feeder?.abort()
        active = Mode.Muted
        ring.clear()
        activity.clear()
        gate.reset()
        chunkFill = 0
        awaiting = false
    }

    private fun freeRecognisers() {
        runCatching { spotter.close() }
        runCatching { confirmer.close() }
        runCatching { commander?.close() }
    }

    /** Android 10+ reports when the system silences our capture; below it a call simply feeds silence (UNVERIFIED). */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun watchSilencing(current: AudioRecord) {
        val callback =
            object : AudioManager.AudioRecordingCallback() {
                override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>?) {
                    val ours = configs?.firstOrNull { it.clientAudioSessionId == current.audioSessionId } ?: return
                    val now = ours.isClientSilenced
                    if (now != silenced) {
                        silenced = now
                        events.onSilenced(now)
                    }
                }
            }
        recordingCallback = callback
        audioManager.registerAudioRecordingCallback(callback, Handler(Looper.getMainLooper()))
    }

    private fun loop() {
        try {
            listen()
        } finally {
            synchronized(lock) {
                threadDone = true
                if (releaseOnExit) {
                    releaseOnExit = false
                    releaseRecordAndMemory()
                }
                closeOnExit?.let { after ->
                    closeOnExit = null
                    freeRecognisers()
                    runCatching { after() }
                }
            }
        }
    }

    private fun listen() {
        runCatching { Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO) }
        val frame = ShortArray(rate * FRAME_MS / 1000)
        while (running) {
            val current = record ?: break
            val read =
                try {
                    current.read(frame, 0, frame.size)
                } catch (error: Exception) {
                    -1
                }
            if (!running) break
            if (read < 0) {
                running = false
                events.onAudioError()
                break
            }
            if (read == 0) continue
            try {
                step(frame, read)
            } catch (error: Exception) {
                running = false
                events.onAudioError()
                break
            }
        }
    }

    private fun step(frame: ShortArray, count: Int) {
        val start = ring.written
        ring.write(frame, count)
        var change = EnergyGate.Change.NONE
        var loud = false
        if (silenced) {
            gate.reset()
            activity.record(start, false)
        } else {
            val db = EnergyGate.levelDb(frame, 0, count)
            change = gate.process(db, start)
            loud = gate.isLoud(db)
            activity.record(start, System.nanoTime() >= ignoreActivityUntil && loud)
        }
        noisy = gate.openShare() > settings.gateOpenShare
        val wanted = request
        if (wanted.generation != applied) {
            applied = wanted.generation
            enter(wanted.mode)
        }
        when (val mode = active) {
            is Mode.Spot -> if (!silenced) guardedSpot(frame, count, start, change)
            Mode.Muted -> if (awaiting) await()
            is Mode.Command -> command(mode, frame, count)
            is Mode.Confirm -> confirm(frame, count, loud)
        }
    }

    private fun enter(mode: Mode) {
        (active as? Mode.Command)?.let { previous -> if (previous != mode) previous.feeder?.abort() }
        active = mode
        when (mode) {
            is Mode.Spot -> {
                awaiting = false
                spotter.reset()
                debounce.reset()
                chunkFill = 0
                lastFedEnd = ring.written
                spotGuardUntil = nowMs() + mode.guardMs
            }
            Mode.Muted -> Unit
            is Mode.Command -> {
                awaiting = false
                commandFrom = wakeEnd
                commandPrimed = false
                speechSeen = false
                commander?.reset()
            }
            is Mode.Confirm -> {
                awaiting = false
                // Everything heard while the phone spoke (and before) is dropped: the window starts after the guard.
                confirmWindow = ConfirmWindow(mode.guardMs, settings.confirmListenMs)
                confirmWindow.begin(nowMs())
                windowStartSeconds = -1.0
                confirmer.reset()
            }
        }
    }

    /* ---- Stage 1 ---- */

    /** The echo guard: until it is over nothing is fed, and the pre-roll never reaches back into it. */
    private fun guardedSpot(frame: ShortArray, count: Int, start: Long, change: EnergyGate.Change) {
        if (nowMs() < spotGuardUntil) {
            lastFedEnd = ring.written
            return
        }
        spot(frame, count, start, change)
    }

    private fun spot(frame: ShortArray, count: Int, start: Long, change: EnergyGate.Change) {
        when {
            change == EnergyGate.Change.OPENED -> {
                val from = maxOf(gate.openedAt - preRollSamples, lastFedEnd, ring.oldest)
                val past = ring.copyFrom(from)
                feedSpot(past, past.size, from)
            }
            gate.isOpen -> feedSpot(frame, count, start)
            change == EnergyGate.Change.CLOSED -> {
                feedSpot(frame, count, start)
                if (active is Mode.Spot) flushSpot(final = true)
            }
        }
    }

    private fun feedSpot(samples: ShortArray, count: Int, absoluteStart: Long) {
        if (chunkFill > 0 && absoluteStart != chunkStart + chunkFill) flushSpot(final = false)
        var index = 0
        while (index < count && active is Mode.Spot) {
            if (chunkFill == 0) chunkStart = absoluteStart + index
            val take = minOf(count - index, chunk.size - chunkFill)
            System.arraycopy(samples, index, chunk, chunkFill, take)
            chunkFill += take
            index += take
            if (chunkFill == chunk.size) flushSpot(final = false)
        }
    }

    private fun flushSpot(final: Boolean) {
        if (chunkFill > 0) {
            timeline.fed(chunkStart, chunkFill)
            val endpoint = spotter.acceptWaveForm(chunk, chunkFill)
            lastFedEnd = chunkStart + chunkFill
            chunkFill = 0
            inspect(if (endpoint) spotter.result else spotter.partialResult, endpoint)
        }
        if (final && active is Mode.Spot) inspect(spotter.finalResult, true)
    }

    private fun inspect(json: String, final: Boolean) {
        val threshold = settings.confidenceMin + if (noisy) settings.raiseBy else 0.0
        val words = VoskResults.words(json)
        val hit = matcher.find(words, threshold)
        // Counted on final results only: a partial repeats the same words many times.
        if (final && hit == null && matcher.rejected(words, threshold)) rejectedCandidates++
        val confirmed = if (final) hit.also { debounce.reset() } else debounce.partial(hit)
        if (confirmed != null) woke(confirmed.copy(partial = !final))
    }

    private fun woke(hit: WakeHit) {
        val fedSample = (hit.endSeconds * rate).roundToLong()
        val absolute = timeline.absoluteAt(fedSample) ?: ring.written
        wakeEnd = (absolute - rate * COMMAND_LEAD_MS / 1000).coerceIn(ring.oldest, ring.written)
        val lagMs = (ring.written - wakeEnd) * 1000 / rate
        val goingOn = gate.isOpen && activity.trailingQuietMs(FRAME_MS) < GOING_ON_QUIET_MS
        awaiting = true
        speechReported = false
        chunkFill = 0
        spotter.reset()
        debounce.reset()
        active = Mode.Muted
        events.onWake(hit, lagMs, goingOn, noisy)
    }

    private fun await() {
        if (speechReported) return
        val loud = activity.activeMsSince(wakeEnd + rate * WAKE_TAIL_MS / 1000, FRAME_MS)
        if (loud >= settings.gateOpenForMs) {
            speechReported = true
            events.onSpeechStarted()
        }
    }

    /* ---- Stage 2 ---- */

    private fun command(mode: Mode.Command, frame: ShortArray, count: Int) {
        val samples = if (commandPrimed) frame.copyOf(count) else ring.copyFrom(commandFrom)
        commandPrimed = true
        val feeder = mode.feeder
        var ended = false
        if (feeder != null) {
            if (!feeder.offer(samples)) ended = true
        } else {
            val recognizer = commander ?: return
            if (recognizer.acceptWaveForm(samples, samples.size)) {
                finishCommand(VoskResults.alternatives(recognizer.result))
                return
            }
        }
        if (!speechSeen && activity.activeMsSince(commandFrom, FRAME_MS) >= settings.gateOpenForMs) speechSeen = true
        val elapsedMs = (ring.written - commandFrom) * 1000 / rate
        if ((speechSeen && activity.trailingQuietMs(FRAME_MS) >= END_QUIET_MS) || elapsedMs >= settings.commandMaxMs) {
            ended = true
        }
        if (!ended) return
        if (feeder != null) {
            feeder.finish()
            active = Mode.Muted
            events.onCommandAudioEnded()
        } else {
            finishCommand(VoskResults.alternatives(commander?.finalResult ?: ""))
        }
    }

    private fun finishCommand(alternatives: List<String>) {
        active = Mode.Muted
        events.onCommandHeard(alternatives)
    }

    /* ---- Stage 3 ---- */

    private fun confirm(frame: ShortArray, count: Int, loud: Boolean) {
        val words =
            when (confirmWindow.frame(nowMs(), loud)) {
                ConfirmWindow.Step.DISCARD -> return
                ConfirmWindow.Step.FEED -> {
                    if (windowStartSeconds < 0) windowStartSeconds = confirmerFed.toDouble() / rate
                    feedConfirmer(frame, count) ?: return
                }
                ConfirmWindow.Step.END -> VoskResults.words(confirmer.finalResult)
            }
        active = Mode.Muted
        val answer =
            if (confirmWindow.accepts(words, windowStartSeconds)) {
                ConfirmRules.classify(words, settings.yes, settings.no)
            } else {
                ConfirmAnswer.NONE
            }
        events.onConfirm(answer)
    }

    /** Feeds one frame; the words of an endpoint with speech, or null to keep listening. */
    private fun feedConfirmer(frame: ShortArray, count: Int): List<HeardWord>? {
        val endpoint = confirmer.acceptWaveForm(frame, count)
        confirmerFed += count
        if (!endpoint) return null
        // An endpoint on silence before the time is up: keep listening.
        return VoskResults.words(confirmer.result).ifEmpty { null }
    }

    private fun nowMs(): Long = System.nanoTime() / 1_000_000

    private companion object {
        const val FRAME_MS = 20
        const val SPOT_CHUNK_MS = 100
        const val COMMAND_LEAD_MS = 60
        const val WAKE_TAIL_MS = 100
        const val GOING_ON_QUIET_MS = 200L
        const val END_QUIET_MS = 1_000L
        const val COMMAND_ALTERNATIVES = 3
        const val JOIN_MS = 1_000L
    }
}
