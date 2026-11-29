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

/**
 * The phone must not wake itself (design 51 section 4.2, "the app never says the wake word"): a sentence native speaks
 * (its own, or the page's) that names the wake word, a wake phrase or a spelling stage 2 writes it with ("Open
 * Lotties", "Abra o Lotties") would be heard by the spotter. Native's sentences never do (a test reads both string
 * files); a page sentence that does is refused (`answer` is false).
 */
object SelfWake {
    private fun words(text: String): List<String> =
        Normalizer.normalize(text.lowercase(java.util.Locale.ROOT), Normalizer.Form.NFC)
            .replace('’', '\'')
            .split(Regex("[^\\p{L}\\p{N}']+"))
            .map { it.trim('\'') }
            .filter(String::isNotEmpty)

    /** Whether `sentence` says a wake phrase (as consecutive words), the spoken wake word or a recognised spelling. */
    fun names(sentence: String, settings: WakeSettings): Boolean {
        val heard = words(sentence)
        if (heard.isEmpty()) return false
        val single = (settings.recognizedSpellings + settings.spokenWakeWord).flatMap(::words).toSet()
        if (heard.any { it in single || it.removeSuffix("'s") in single }) return true
        return settings.wakePhrases.map(::words).filter(List<String>::isNotEmpty).any { phrase ->
            heard.windowed(phrase.size).any { it == phrase }
        }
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

    /**
     * The best installed, offline voice for `language`-`country`, or null (then tones only). Exactly that language and
     * country first; for English only (as the recogniser, LanguageTags.candidates) another installed English voice:
     * the phone's region, US, GB, then any. Never a voice of another language: a session's sentences are in its own
     * language, and pt-BR never falls back to another Portuguese. Java's `Locale` names English "en" (ISO 639) and
     * may name Portuguese "pt" or "por" (`Voice.locale` from an ISO 639-2 engine).
     */
    fun pick(voices: List<VoiceInfo>, language: String, country: String, deviceRegion: String? = null): VoiceInfo? {
        val offline = voices.filter { voice ->
            !voice.networkRequired && FEATURE_NOT_INSTALLED !in voice.features && FEATURE_NETWORK !in voice.features
        }
        val wanted = primary(language)
        val sameLanguage = offline.filter { primary(it.language) == wanted }
        val best = compareBy<VoiceInfo> { it.quality }.thenBy { it.name }
        sameLanguage.filter { sameCountry(it.country, country) }.maxWithOrNull(best)?.let { return it }
        if (wanted != "en") return null
        val order = listOfNotNull(deviceRegion?.takeIf(String::isNotBlank), "US", "GB")
        for (region in order) {
            sameLanguage.filter { sameCountry(it.country, region) }.maxWithOrNull(best)?.let { return it }
        }
        return sameLanguage.maxWithOrNull(best)
    }

    /** "BR" and "BRA" (ISO 3166 alpha-2 and alpha-3, as some engines report it) are the same country. */
    private fun sameCountry(a: String, b: String): Boolean {
        if (a.equals(b, ignoreCase = true)) return true
        val alpha3 = { code: String ->
            if (code.length == 2) runCatching { java.util.Locale.Builder().setRegion(code).build().isO3Country }.getOrNull() else code
        }
        val x = alpha3(a)
        return x != null && x.isNotEmpty() && x.equals(alpha3(b), ignoreCase = true)
    }

    private fun primary(language: String): String =
        when (val lower = language.lowercase(java.util.Locale.ROOT)) {
            "eng" -> "en"
            "por" -> "pt"
            else -> lower
        }
}
