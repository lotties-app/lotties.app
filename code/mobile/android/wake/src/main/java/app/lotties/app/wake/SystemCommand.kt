package app.lotties.app.wake

import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Stage 2 on the phone's own on-device recogniser, fed OUR audio (docs/design/51-wake-word.md section 2.4): Android 13+
 * `createOnDeviceSpeechRecognizer` with `EXTRA_AUDIO_SOURCE`, a pipe the audio thread writes the ring buffer and the
 * live audio into. Never the default recogniser (it may stream audio to a server) and always `EXTRA_PREFER_OFFLINE`.
 * Android documents that a recogniser that does not support the extra opens the microphone itself: the service then
 * sees its own capture silenced and reports `audioPath: own_mic` (to check on the owner's phones, task T6).
 * Main thread only (SpeechRecognizer's rule). The texts go to the page in memory and are never logged. Below Android 13
 * `begin` returns null (the service never makes one there).
 */
class SystemCommand(
    private val context: Context,
    /** The installed on-device language `probe` resolved for the session (never bare `en`, never another language). */
    private val locale: String,
    private val main: Handler,
    private val listener: Listener,
) {
    interface Listener {
        fun onHeard(alternatives: List<String>, confidences: List<Double?>)

        fun onFailed()
    }

    private var recognizer: SpeechRecognizer? = null
    private var feeder: PipeFeeder? = null
    private var finished = false

    /** Starts listening on a new pipe; the audio thread writes into the returned feeder. Null when it cannot start. */
    fun begin(): PipeFeeder? {
        cancel()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null
        finished = false
        val pipe =
            try {
                ParcelFileDescriptor.createPipe()
            } catch (error: IOException) {
                return null
            }
        val created =
            try {
                SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            } catch (error: Exception) {
                pipe.forEach { runCatching { it.close() } }
                return null
            }
        recognizer = created
        val sink = PipeFeeder(pipe[1])
        feeder = sink
        created.setRecognitionListener(listener(created))
        try {
            created.startListening(intent(pipe[0]))
        } catch (error: Exception) {
            cancel()
            pipe[0].close()
            return null
        }
        // The recogniser holds its own copy of the read end.
        runCatching { pipe[0].close() }
        sink.start()
        return sink
    }

    fun cancel() {
        feeder?.abort()
        feeder = null
        val current = recognizer ?: return
        recognizer = null
        main.post {
            runCatching { current.cancel() }
            runCatching { current.destroy() }
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun intent(source: ParcelFileDescriptor): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, MAX_RESULTS)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, source)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, SAMPLE_RATE)
        }

    private fun listener(owner: SpeechRecognizer) =
        object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) = Unit

            override fun onBeginningOfSpeech() = Unit

            override fun onRmsChanged(rmsdB: Float) = Unit

            override fun onBufferReceived(buffer: ByteArray?) = Unit

            override fun onEndOfSpeech() = Unit

            override fun onError(error: Int) {
                if (recognizer !== owner || finished) return
                finished = true
                cancel()
                listener.onFailed()
            }

            override fun onResults(results: Bundle?) {
                if (recognizer !== owner || finished) return
                finished = true
                val texts = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                val scores = results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                val alternatives = texts.map(String::trim).filter(String::isNotEmpty)
                val confidences = texts.indices
                    .filter { texts[it].trim().isNotEmpty() }
                    .map { index -> scores?.getOrNull(index)?.takeIf { it in 0f..1f }?.toDouble() }
                cancel()
                listener.onHeard(alternatives, confidences)
            }

            override fun onPartialResults(partialResults: Bundle?) = Unit

            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val MAX_RESULTS = 5
        private const val PROBE_MS = 4_000L

        /**
         * Whether stage 2 can run on the system recogniser, and in which installed language: Android 13+, an on-device
         * recogniser, and `locale` (or, for English only, another English region the phone has installed: the
         * device's region, en-US, en-GB, any; LanguageTags.resolveInstalled) reported installed on the phone (no
         * download is started here). Answers on `main` within 4 s: the tag to use, or null.
         */
        fun probe(context: Context, locale: String, main: Handler, answer: (String?) -> Unit) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                answer(null)
                return
            }
            probe33(context, locale, main, answer)
        }

        @RequiresApi(Build.VERSION_CODES.TIRAMISU)
        private fun probe33(context: Context, locale: String, main: Handler, answer: (String?) -> Unit) {
            if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
                answer(null)
                return
            }
            val recognizer =
                try {
                    SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
                } catch (error: Exception) {
                    answer(null)
                    return
                }
            var answered = false
            lateinit var timeout: Runnable
            fun reply(value: String?) {
                if (answered) return
                answered = true
                main.removeCallbacks(timeout)
                main.post {
                    runCatching { recognizer.destroy() }
                }
                answer(value)
            }
            timeout = Runnable { reply(null) }
            main.postDelayed(timeout, PROBE_MS)
            val check = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            }
            try {
                recognizer.checkRecognitionSupport(
                    check,
                    context.mainExecutor,
                    object : RecognitionSupportCallback {
                        override fun onSupportResult(recognitionSupport: RecognitionSupport) {
                            reply(
                                LanguageTags.resolveInstalled(
                                    locale,
                                    Locale.getDefault().country,
                                    recognitionSupport.installedOnDeviceLanguages,
                                ),
                            )
                        }

                        override fun onError(error: Int) = reply(null)
                    },
                )
            } catch (error: Exception) {
                reply(null)
            }
        }
    }
}

/**
 * Writes 16-bit little-endian PCM into the recogniser's pipe on its own thread, so the audio thread never blocks on a
 * slow reader. `finish` closes the pipe after the queued audio (end of audio for the recogniser); `abort` drops it.
 */
class PipeFeeder(output: ParcelFileDescriptor) {
    private val stream = ParcelFileDescriptor.AutoCloseOutputStream(output)
    private val queue = LinkedBlockingQueue<ShortArray>(MAX_CHUNKS)

    @Volatile
    var closed = false
        private set

    private val thread =
        Thread({
            try {
                while (true) {
                    val chunk = queue.poll(POLL_S, TimeUnit.SECONDS) ?: if (closed) break else continue
                    if (chunk === END) break
                    val bytes = ByteBuffer.allocate(chunk.size * 2).order(ByteOrder.LITTLE_ENDIAN)
                    bytes.asShortBuffer().put(chunk)
                    stream.write(bytes.array())
                }
            } catch (_: Exception) {
                // The reader went away: the recogniser ended or was cancelled.
            } finally {
                closed = true
                queue.clear()
                runCatching { stream.close() }
            }
        }, "lotties-wake-pipe")

    fun start() {
        thread.start()
    }

    /** False when the pipe is closed or the queue is full (the caller ends the command). */
    fun offer(samples: ShortArray): Boolean = !closed && queue.offer(samples)

    fun finish() {
        if (!closed && !queue.offer(END)) abort()
    }

    fun abort() {
        closed = true
        queue.clear()
        thread.interrupt()
    }

    private companion object {
        val END = ShortArray(0)
        const val MAX_CHUNKS = 1_000
        const val POLL_S = 1L
    }
}
