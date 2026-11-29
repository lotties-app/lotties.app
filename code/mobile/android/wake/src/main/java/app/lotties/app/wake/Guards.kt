package app.lotties.app.wake

import java.text.Normalizer

/*
 * Small decisions of the wake word service that must hold on every phone, kept pure for JVM tests
 * (docs/design/51-wake-word.md section 3.7): the echo guard of the "sim" stage, who heard stage 2, which voice speaks.
 */

/**
 * The phone hears itself: after a tier B question the yes/no stage must not take the end of our own sentence (or its
 * echo through a Bluetooth speaker) for the person's "sim". Audio is discarded during playback and for `guardMs`
 * after the text-to-speech engine says it finished; a wireless output adds its own latency.
 */
object EchoGuard {
    /** After the engine's "done": the tail of the speaker and the microphone's own latency. */
    const val BASE_MS = 400L

    /** Bluetooth and hearing-aid outputs play the sound later than "done" (A2DP is commonly 150-300 ms, more on some). */
    const val WIRELESS_EXTRA_MS = 800L

    const val MAX_MS = BASE_MS + WIRELESS_EXTRA_MS

    fun guardMs(wirelessOutput: Boolean): Long = BASE_MS + if (wirelessOutput) WIRELESS_EXTRA_MS else 0L

    /**
     * A question whose last words are words the yes/no grammar listens for ("... Diga sim.") would end with the very
     * sound the stage is waiting for; native refuses such an `ask` (contract, design 51 section 3.6).
     */
    fun endsWithConfirmWord(sentence: String, confirmPhrases: List<String>, tail: Int = 2): Boolean {
        val words = Normalizer.normalize(sentence.lowercase(), Normalizer.Form.NFC)
            .split(Regex("[^\\p{L}\\p{N}]+"))
            .filter(String::isNotEmpty)
        val last = words.takeLast(tail)
        val confirmWords = confirmPhrases.flatMap { it.split(' ') }.filter(String::isNotEmpty).toSet()
        return last.any { it in confirmWords }
    }
}

/**
 * The listening window of the yes/no stage on the audio thread's clock: discard frames until the guard is over, then
 * feed `listenMs` of audio. A word that is already being spoken when the window opens overlaps the guard (our own
 * voice, or its echo): a result starting there is rejected.
 */
class ConfirmWindow(private val guardMs: Long, private val listenMs: Long) {
    enum class Step { DISCARD, FEED, END }

    private var startedAt = 0L
    private var openedAt = -1L

    /** The first fed frame was loud: speech was going on across the end of the guard. */
    var loudAtOpen = false
        private set

    val isOpen: Boolean get() = openedAt >= 0

    fun begin(nowMs: Long) {
        startedAt = nowMs
        openedAt = -1L
        loudAtOpen = false
    }

    fun frame(nowMs: Long, loud: Boolean): Step {
        if (openedAt < 0) {
            if (nowMs - startedAt < guardMs) return Step.DISCARD
            openedAt = nowMs
            loudAtOpen = loud
            return Step.FEED
        }
        return if (nowMs - openedAt >= listenMs) Step.END else Step.FEED
    }

    /**
     * Whether a result may count: not when speech crossed the opening and the first word starts within
     * `OVERLAP_S` of it (`windowStartSeconds` on the recogniser's clock).
     */
    fun accepts(words: List<HeardWord>, windowStartSeconds: Double): Boolean {
        val first = words.firstOrNull() ?: return true
        return !(loudAtOpen && first.start < windowStartSeconds + OVERLAP_S)
    }

    companion object {
        const val OVERLAP_S = 0.15
    }
}

/**
 * Stage 2 on the system recogniser and our capture being silenced meanwhile (design 51 section 2.4): either the
 * recogniser ignored our pipe and opened the microphone itself (it heard the person), or another app took the
 * microphone (the recogniser read our silence). Only a result that came while the microphone is ours again is used.
 */
object AudioPathRule {
    enum class Decision { OURS, OWN_MIC, DEAF, NOTHING }

    fun decide(silencedDuring: Boolean, silencedNow: Boolean, heardSomething: Boolean): Decision =
        when {
            !heardSomething -> Decision.NOTHING
            !silencedDuring -> Decision.OURS
            // Still silenced: another capturer holds the microphone; what came back is not trusted.
            silencedNow -> Decision.DEAF
            else -> Decision.OWN_MIC
        }
}

/** A text-to-speech voice as the phone describes it (android.speech.tts.Voice, copied for pure tests). */
data class VoiceInfo(
    val name: String,
    val language: String,
    val country: String,
    val networkRequired: Boolean,
    val features: Set<String>,
    val quality: Int,
)

object VoiceChoice {
    /** TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED: the voice's data is not on the phone. */
    const val FEATURE_NOT_INSTALLED = "notInstalled"

    /** TextToSpeech.Engine.KEY_FEATURE_NETWORK_SYNTHESIS (deprecated constant): synthesised on a server. */
    const val FEATURE_NETWORK = "networkTts"

    /** The best installed, offline voice of `language`-`country`, or null (then tones only). */
    fun pick(voices: List<VoiceInfo>, language: String, country: String): VoiceInfo? =
        voices.filter { voice ->
            voice.language.equals(language, ignoreCase = true) &&
                voice.country.equals(country, ignoreCase = true) &&
                !voice.networkRequired &&
                FEATURE_NOT_INSTALLED !in voice.features &&
                FEATURE_NETWORK !in voice.features
        }.maxWithOrNull(compareBy<VoiceInfo> { it.quality }.thenBy { it.name })
}
