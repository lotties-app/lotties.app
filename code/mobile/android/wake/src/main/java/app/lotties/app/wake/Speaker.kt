package app.lotties.app.wake

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Bundle
import android.os.Handler
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Spoken answers and tones (docs/design/51-wake-word.md section 4.2). Speech uses only an installed offline voice of
 * the session's language (VoiceChoice: the session's locale, else for English another English region, never another
 * language); without one the answers are tones only.
 * The sentences come from the page (or the native fallback sentences) and are passed to the phone's text-to-speech
 * engine on the device; nothing is logged or kept. Main thread for `say` and `tone`; callbacks come back on `main`.
 */
class Speaker(context: Context, private val locale: Locale, private val main: Handler) {
    private val appContext = context.applicationContext
    private val tones: ExecutorService = Executors.newSingleThreadExecutor()
    private var tts: TextToSpeech? = null

    /** Null until the engine answered; then whether an offline voice of the locale is set. */
    @Volatile
    var offlineVoice: Boolean? = null
        private set

    /** Bumped by `stop`: callbacks of an older sequence are dropped. */
    private var sequence = 0

    fun init() {
        if (tts != null) return
        tts = TextToSpeech(appContext) { status ->
            main.post { onEngine(status) }
        }
    }

    private fun onEngine(status: Int) {
        val engine = tts ?: return
        if (status != TextToSpeech.SUCCESS) {
            offlineVoice = false
            return
        }
        // Installed, offline voices only (VoiceChoice): never one that needs the network or is not downloaded.
        val voice =
            runCatching {
                val voices = engine.voices.orEmpty().toList()
                val infos = voices.map { voice ->
                    VoiceInfo(
                        name = voice.name,
                        language = voice.locale.language,
                        country = voice.locale.country,
                        networkRequired = voice.isNetworkConnectionRequired,
                        features = voice.features.orEmpty(),
                        quality = voice.quality,
                    )
                }
                VoiceChoice.pick(infos, locale.language, locale.country, Locale.getDefault().country)
                    ?.let { chosen -> voices[infos.indexOf(chosen)] }
            }.getOrNull()
        offlineVoice = voice != null && runCatching { engine.setVoice(voice) == TextToSpeech.SUCCESS }.getOrDefault(false)
        engine.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
        )
        engine.setOnUtteranceProgressListener(
            object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) = Unit

                override fun onDone(utteranceId: String?) {
                    main.post { finishSpeech(utteranceId, spoke = true) }
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    main.post { finishSpeech(utteranceId, spoke = false) }
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    main.post { finishSpeech(utteranceId, spoke = false) }
                }
            },
        )
    }

    private var speechDone: ((Boolean) -> Unit)? = null
    private var speechId: String? = null
    private var speechWatchdog: Runnable? = null

    /**
     * `before` tone, the sentence (when an offline voice exists), `after` tone, then `done` (on main) with whether the
     * sentence was spoken to its end: false without a text, without an offline voice (or before the engine answered),
     * on an engine error and when the watchdog cut it.
     */
    fun say(text: String?, before: Tone?, after: Tone?, done: (spoke: Boolean) -> Unit) {
        val ticket = sequence
        val afterSpeech: (Boolean) -> Unit = { spoke ->
            if (after != null) {
                tone(after) { if (ticket == sequence) done(spoke) }
            } else {
                done(spoke)
            }
        }
        val sentence: () -> Unit = {
            if (ticket == sequence) {
                if (text != null && offlineVoice == true) speakNow(text, ticket, afterSpeech) else afterSpeech(false)
            }
        }
        if (before != null) tone(before, sentence) else sentence()
    }

    private fun speakNow(text: String, ticket: Int, done: (Boolean) -> Unit) {
        val engine = tts
        if (engine == null) {
            done(false)
            return
        }
        val id = "wake-$ticket-${System.nanoTime()}"
        speechId = id
        speechDone = done
        // Still talking after the longest plausible time: cut, so the spotter never listens to our own voice.
        val watchdog = Runnable {
            runCatching { tts?.stop() }
            finishSpeech(id, spoke = false)
        }
        speechWatchdog = watchdog
        main.postDelayed(watchdog, SPEECH_BASE_MS + text.length * SPEECH_PER_CHAR_MS)
        if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), id) != TextToSpeech.SUCCESS) finishSpeech(id, spoke = false)
    }

    private fun finishSpeech(id: String?, spoke: Boolean) {
        if (id == null || id != speechId) return
        speechId = null
        speechWatchdog?.let { main.removeCallbacks(it) }
        speechWatchdog = null
        val done = speechDone
        speechDone = null
        done?.invoke(spoke)
    }

    /** Plays `tone` once (blocking a worker thread), then `done` on main. */
    fun tone(tone: Tone, done: (() -> Unit)? = null) {
        val ticket = sequence
        val started = runCatching {
            tones.execute {
                play(Tones.pcm(tone))
                main.post { if (ticket == sequence) done?.invoke() }
            }
        }
        if (started.isFailure) done?.invoke()
    }

    private fun play(pcm: ShortArray) {
        val track =
            runCatching {
                AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build(),
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(Tones.SAMPLE_RATE)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build(),
                    )
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(pcm.size * 2)
                    .build()
            }.getOrNull() ?: return
        try {
            track.write(pcm, 0, pcm.size)
            track.play()
            Thread.sleep(pcm.size * 1000L / Tones.SAMPLE_RATE + TONE_TAIL_MS)
        } catch (_: Exception) {
            // A tone that cannot play is skipped.
        } finally {
            runCatching { track.stop() }
            track.release()
        }
    }

    /** Cuts any speech or pending callback (pause, stop, a call). */
    fun stop() {
        sequence++
        speechWatchdog?.let { main.removeCallbacks(it) }
        speechWatchdog = null
        speechId = null
        speechDone = null
        runCatching { tts?.stop() }
    }

    fun shutdown() {
        stop()
        runCatching { tts?.shutdown() }
        tts = null
        tones.shutdownNow()
    }

    private companion object {
        const val SPEECH_BASE_MS = 4_000L
        const val SPEECH_PER_CHAR_MS = 120L
        const val TONE_TAIL_MS = 40L
    }
}
