package app.lotties.app.wake

import org.json.JSONObject

/*
 * Reading Vosk's JSON results (docs/design/51-wake-word.md sections 2.2 and 4.1): the wake decision of stage 1, the
 * yes/no of stage 3, the n-best texts of the Vosk command grammar. The texts are handed on in memory and never logged.
 * Pure: no Android API, JVM unit tests.
 */

/** One recognised word with its MBR confidence and its times on the recogniser's clock (seconds of audio fed). */
data class HeardWord(val word: String, val start: Double, val end: Double, val conf: Double)

/**
 * A wake: the engine spelling heard, its lowest word confidence, and where it ended on the recogniser's clock.
 * `partial`: it was confirmed by two partial results in a row, not by a final one (the guided test reports it).
 */
data class WakeHit(val phrase: String, val confidence: Double, val endSeconds: Double, val partial: Boolean = false)

enum class ConfirmAnswer(val wire: String) { YES("yes"), NO("no"), NONE("none") }

object VoskResults {
    /** The words of a partial (`partial_result`) or final (`result`) answer; empty when there are none. */
    fun words(json: String): List<HeardWord> {
        val root = runCatching { JSONObject(json) }.getOrNull() ?: return emptyList()
        val list = root.optJSONArray("partial_result") ?: root.optJSONArray("result") ?: return emptyList()
        return (0 until list.length()).mapNotNull { index ->
            val item = list.optJSONObject(index) ?: return@mapNotNull null
            val word = item.optString("word", "")
            if (word.isEmpty()) null
            else HeardWord(word, item.optDouble("start", 0.0), item.optDouble("end", 0.0), item.optDouble("conf", 0.0))
        }
    }

    /** The plain text of a final answer (`text`), or of the best alternative; blank when nothing was heard. */
    fun text(json: String): String {
        val root = runCatching { JSONObject(json) }.getOrNull() ?: return ""
        root.optJSONArray("alternatives")?.let { return it.optJSONObject(0)?.optString("text", "")?.trim() ?: "" }
        return root.optString("text", "").trim()
    }

    /**
     * The n-best texts of a final answer with alternatives (`set_max_alternatives`), best first, without `[unk]`-only
     * or blank ones and without repeats. Vosk's n-best "confidence" is a lattice score, not 0-1, so none is reported.
     */
    fun alternatives(json: String): List<String> {
        val root = runCatching { JSONObject(json) }.getOrNull() ?: return emptyList()
        val list = root.optJSONArray("alternatives")
        val texts =
            if (list == null) listOf(root.optString("text", ""))
            else (0 until list.length()).map { list.optJSONObject(it)?.optString("text", "") ?: "" }
        return texts
            .map { text -> text.split(' ').filter { it.isNotEmpty() && it != UNK }.joinToString(" ") }
            .filter(String::isNotEmpty)
            .distinct()
    }
}

/** Finds the wake phrases in a word sequence (stage 1). */
class WakeMatcher(phrases: List<String>) {
    private val tokenized: List<Pair<String, List<String>>> =
        phrases.map { it to it.split(' ').filter(String::isNotEmpty) }.filter { it.second.isNotEmpty() }

    /**
     * The latest wake phrase in `words` whose every word has a confidence of at least `threshold`; at the same end the
     * longest phrase wins ("peça ao lotes" over "lotes"). Null when there is none.
     */
    fun find(words: List<HeardWord>, threshold: Double): WakeHit? {
        var best: WakeHit? = null
        var bestLength = 0
        for ((phrase, tokens) in tokenized) {
            for (start in 0..words.size - tokens.size) {
                val slice = words.subList(start, start + tokens.size)
                if (slice.map(HeardWord::word) != tokens) continue
                val confidence = slice.minOf(HeardWord::conf)
                if (confidence < threshold) continue
                val end = slice.last().end
                val current = best
                if (current == null || end > current.endSeconds + END_TOLERANCE_S ||
                    (end >= current.endSeconds - END_TOLERANCE_S && tokens.size > bestLength)
                ) {
                    best = WakeHit(phrase, confidence, end)
                    bestLength = tokens.size
                }
            }
        }
        return best
    }

    /**
     * A rejected candidate (the soak counts them, design 51 section 6.4): `words` hold a wake phrase, but no word of it
     * reached `threshold`, so no wake. Engine spellings only, never anything else heard.
     */
    fun rejected(words: List<HeardWord>, threshold: Double): Boolean =
        find(words, threshold) == null && find(words, 0.0) != null

    companion object {
        const val END_TOLERANCE_S = 0.1
    }
}

/**
 * A partial result can still change: a wake counts on a final result, or on the same hit (phrase, end within 0.1 s) in
 * two partials in a row.
 */
class WakeDebounce {
    private var last: WakeHit? = null

    fun partial(hit: WakeHit?): WakeHit? {
        val previous = last
        last = hit
        if (hit == null || previous == null) return null
        val same = previous.phrase == hit.phrase &&
            kotlin.math.abs(previous.endSeconds - hit.endSeconds) <= WakeMatcher.END_TOLERANCE_S
        return if (same) hit else null
    }

    fun reset() {
        last = null
    }
}

/** Stage 3: "sim" (and the other yes words) confirms; any no word refuses; anything else, or silence, is none. */
object ConfirmRules {
    /** A yes word must be at least this sure (UNVERIFIED value, to tune from the guided test like T1). */
    const val YES_MIN_CONFIDENCE = 0.6

    fun classify(words: List<HeardWord>, yes: List<String>, no: List<String>): ConfirmAnswer {
        val heard = words.map(HeardWord::word)
        fun contains(phrase: String): Boolean {
            val tokens = phrase.split(' ').filter(String::isNotEmpty)
            return tokens.isNotEmpty() && (0..heard.size - tokens.size).any { heard.subList(it, it + tokens.size) == tokens }
        }
        // A "não" anywhere wins: a doubt never writes.
        if (no.any(::contains)) return ConfirmAnswer.NO
        val sureYes = yes.any { phrase ->
            val tokens = phrase.split(' ').filter(String::isNotEmpty)
            (0..words.size - tokens.size).any { start ->
                val slice = words.subList(start, start + tokens.size)
                slice.map(HeardWord::word) == tokens && slice.all { it.conf >= YES_MIN_CONFIDENCE }
            }
        }
        // Anything else said with the yes ("sim, mas ...", or speech the grammar maps to [unk]) is not a clear yes.
        val others = heard.filter { word -> yes.none { word in it.split(' ') } }
        return if (sureYes && others.isEmpty()) ConfirmAnswer.YES else ConfirmAnswer.NONE
    }
}
