package app.lotties.app.wake

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.text.Normalizer

/*
 * The wake data as native reads it (docs/design/51-wake-word.md sections 2.3, 2.5, 4.1, 6.2, 16). Every language of
 * code/web/src/handsFree/wakeLanguages.json (pt-BR: wakeConfig.json + wakeModel.json; en: wakeConfig.en.json +
 * wakeModel.en.json) is compiled into BuildConfig.WAKE_DATA_JSON (wake/build.gradle), so these classes parse the very
 * files the web and the CI vocabulary check read. Pure: no Android API, JVM unit tests.
 */

/** The wake languages native knows (wakeConfig.ts `WAKE_LANGUAGES`). */
val WAKE_LANGUAGES: List<String> = listOf("pt-BR", "en")

/**
 * A lower-case phrase of single-space-separated words, NFC, per language (wakeConfig.ts `wakePhrasePattern`): pt-BR
 * words with accents; English words of ASCII letters with at most one inner apostrophe. Null for another language.
 */
private fun phrasePattern(language: String): Regex? =
    when (language) {
        "pt-BR" -> Regex("^[a-zà-ÿ]+( [a-zà-ÿ]+)*$")
        "en" -> Regex("^[a-z]+(?:'[a-z]+)?( [a-z]+(?:'[a-z]+)?)*$")
        else -> null
    }

/** The garbage word of Vosk grammars ("anything else"). */
const val UNK = "[unk]"

private fun isPhrase(text: String, language: String) =
    text == Normalizer.normalize(text, Normalizer.Form.NFC) && phrasePattern(language)?.matches(text) == true

private fun words(phrase: String) = phrase.split(' ').filter(String::isNotEmpty)

private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }

private fun JSONArray.ints(): List<Int> = (0 until length()).map { getInt(it) }

/** One language's wake config (wakeConfig.json, wakeConfig.en.json). */
data class WakeSettings(
    val version: Int,
    val language: String,
    val model: String,
    val spokenWakeWord: String,
    val wakePhrases: List<String>,
    /** How stage 2 writes the wake word (`recognized.spellings`): what native's own sentences must never say. */
    val recognizedSpellings: List<String>,
    val confidenceMin: Double,
    val raiseBy: Double,
    val gateOpenShare: Double,
    val adaptiveWindowMs: Long,
    val commandStartWindowMs: Long,
    val toneAfterSilenceMs: Long,
    val afterToneWindowMs: Long,
    val garbageWord: String,
    val distractors: List<String>,
    val yes: List<String>,
    val no: List<String>,
    val confirmListenMs: Long,
    val sampleRateHz: Int,
    val ringBufferMs: Long,
    val gateOpenAboveNoiseDb: Double,
    val gateOpenForMs: Long,
    val gatePreRollMs: Long,
    val commandMaxMs: Long,
    val pageAnswerTimeoutMs: Long,
    val defaultLimitHours: Int,
    val limitChoicesHours: List<Int>,
    val allowUntilStopped: Boolean,
    val pauseMinutes: Int,
    val stopBelowBatteryPercent: Int,
) {
    /** Stage 1: the wake phrases, then the garbage path (`[unk]`, else the distractors). */
    fun wakeGrammar(): List<String> = wakePhrases + garbage()

    /** Stage 3 after a tier B question: yes and no words, then the garbage path. */
    fun confirmGrammar(): List<String> = yes + no + garbage()

    private fun garbage(): List<String> = if (garbageWord.isNotEmpty()) listOf(garbageWord) + distractors else distractors

    /** Every word a grammar uses, once, first-seen order: wakeGrammarWords() of wakeConfig.ts and the CI check. */
    fun grammarWords(): List<String> =
        (wakePhrases.flatMap(::words) + listOf(garbageWord).filter(String::isNotEmpty) + distractors.flatMap(::words) +
            yes.flatMap(::words) + no.flatMap(::words)).distinct()

    /** What is wrong with the data, as messages; empty when native may use it. The checks of wakeConfigProblems(). */
    fun problems(pin: ModelPin): List<String> {
        val problems = mutableListOf<String>()
        fun phraseList(label: String, list: List<String>, required: Boolean) {
            if (required && list.isEmpty()) problems += "$label is empty"
            if (list.toSet().size != list.size) problems += "$label has a duplicate"
            list.filterNot { isPhrase(it, language) }.forEach { problems += "$label: \"$it\" is not lower-case words (NFC)" }
        }
        if (version <= 0) problems += "version must be positive"
        if (language !in WAKE_LANGUAGES) problems += "language must be one of $WAKE_LANGUAGES"
        if (model != pin.name) problems += "model \"$model\" is not the pinned model \"${pin.name}\""
        phraseList("wake.phrases", wakePhrases, true)
        phraseList("garbage.distractors", distractors, false)
        phraseList("confirm.yes", yes, true)
        phraseList("confirm.no", no, true)
        phraseList("recognized.spellings", recognizedSpellings, true)
        val spoken = Normalizer.normalize(spokenWakeWord, Normalizer.Form.NFC)
        if (wakePhrases.any { spoken in words(it) }) problems += "wake.phrases must not use \"$spoken\""
        if (garbageWord != UNK) problems += "garbage.word must be $UNK"
        if (wakePhrases.any { it in distractors }) problems += "a distractor is also a wake phrase"
        if (no.any { it in yes }) problems += "a word is both yes and no"
        if ((yes + no).any { it in wakePhrases }) problems += "a confirm word is also a wake phrase"
        if (!(confidenceMin > 0.0 && confidenceMin <= 1.0)) problems += "wake.confidenceMin must be in (0, 1]"
        if (!(raiseBy > 0.0 && confidenceMin + raiseBy <= 1.0)) problems += "wake.adaptive.raiseBy is out of range"
        if (!(gateOpenShare > 0.0 && gateOpenShare < 1.0)) problems += "wake.adaptive.gateOpenShare must be in (0, 1)"
        listOf(
            "wake.adaptive.windowMs" to adaptiveWindowMs,
            "wake.commandStartWindowMs" to commandStartWindowMs,
            "wake.toneAfterSilenceMs" to toneAfterSilenceMs,
            "wake.afterToneWindowMs" to afterToneWindowMs,
            "confirm.listenMs" to confirmListenMs,
            "audio.ringBufferMs" to ringBufferMs,
            "audio.gate.openForMs" to gateOpenForMs,
            "audio.gate.preRollMs" to gatePreRollMs,
            "command.maxMs" to commandMaxMs,
            "command.pageAnswerTimeoutMs" to pageAnswerTimeoutMs,
        ).filter { it.second <= 0 }.forEach { problems += "${it.first} must be positive" }
        if (toneAfterSilenceMs >= commandStartWindowMs) problems += "wake.toneAfterSilenceMs must be shorter than the window"
        if (sampleRateHz != 16_000) problems += "audio.sampleRateHz must be 16000"
        if (gatePreRollMs >= ringBufferMs) problems += "audio.gate.preRollMs must fit in audio.ringBufferMs"
        if (!(gateOpenAboveNoiseDb > 0.0)) problems += "audio.gate.openAboveNoiseDb must be positive"
        if (limitChoicesHours.isEmpty() || limitChoicesHours.any { it <= 0 }) problems += "session.limitChoicesHours"
        if (limitChoicesHours.zipWithNext().any { (a, b) -> b <= a }) problems += "session.limitChoicesHours must increase"
        if (defaultLimitHours !in limitChoicesHours) problems += "session.defaultLimitHours must be a choice"
        if (pauseMinutes <= 0) problems += "session.pauseMinutes must be positive"
        if (stopBelowBatteryPercent !in 1..99) problems += "session.stopBelowBatteryPercent must be in 1..99"
        return problems
    }

    companion object {
        /** Throws JSONException when a key is missing or has the wrong type. */
        fun parse(json: String): WakeSettings {
            val root = JSONObject(json)
            val wake = root.getJSONObject("wake")
            val adaptive = wake.getJSONObject("adaptive")
            val garbage = root.getJSONObject("garbage")
            val confirm = root.getJSONObject("confirm")
            val audio = root.getJSONObject("audio")
            val gate = audio.getJSONObject("gate")
            val command = root.getJSONObject("command")
            val session = root.getJSONObject("session")
            return WakeSettings(
                version = root.getInt("version"),
                language = root.getString("language"),
                model = root.getString("model"),
                spokenWakeWord = root.getString("spokenWakeWord"),
                wakePhrases = wake.getJSONArray("phrases").strings(),
                recognizedSpellings = root.getJSONObject("recognized").getJSONArray("spellings").strings(),
                confidenceMin = wake.getDouble("confidenceMin"),
                raiseBy = adaptive.getDouble("raiseBy"),
                gateOpenShare = adaptive.getDouble("gateOpenShare"),
                adaptiveWindowMs = adaptive.getLong("windowMs"),
                commandStartWindowMs = wake.getLong("commandStartWindowMs"),
                toneAfterSilenceMs = wake.getLong("toneAfterSilenceMs"),
                afterToneWindowMs = wake.getLong("afterToneWindowMs"),
                garbageWord = garbage.getString("word"),
                distractors = garbage.getJSONArray("distractors").strings(),
                yes = confirm.getJSONArray("yes").strings(),
                no = confirm.getJSONArray("no").strings(),
                confirmListenMs = confirm.getLong("listenMs"),
                sampleRateHz = audio.getInt("sampleRateHz"),
                ringBufferMs = audio.getLong("ringBufferMs"),
                gateOpenAboveNoiseDb = gate.getDouble("openAboveNoiseDb"),
                gateOpenForMs = gate.getLong("openForMs"),
                gatePreRollMs = gate.getLong("preRollMs"),
                commandMaxMs = command.getLong("maxMs"),
                pageAnswerTimeoutMs = command.getLong("pageAnswerTimeoutMs"),
                defaultLimitHours = session.getInt("defaultLimitHours"),
                limitChoicesHours = session.getJSONArray("limitChoicesHours").ints(),
                allowUntilStopped = session.getBoolean("allowUntilStopped"),
                pauseMinutes = session.getInt("pauseMinutes"),
                stopBelowBatteryPercent = session.getInt("stopBelowBatteryPercent"),
            )
        }
    }
}

/** wakeModel.json: the pin of the speech model. */
data class ModelPin(
    val name: String,
    val bytes: Long,
    val md5: String,
    /** Null: not pinned, never downloaded. */
    val sha256: String?,
    val license: String,
) {
    private val sha12: String? get() = sha256?.take(12)

    /** The served path, the rule of wakeModelPath() in wakeConfig.ts: models/wake/<name>-<12 hex of the SHA-256>.zip. */
    fun servedPath(): String? = sha12?.let { "$MODEL_DIR/$name-$it.zip" }

    /** The folder an installed copy of this pin lives in (a new pin is a new folder). */
    fun installFolder(): String? = sha12?.let { "model-$it" }

    /**
     * The download URL on `origin` (the Lotties web origin: https, a host, an optional port, nothing else), or null
     * when the origin is not one or the model is not pinned. The SHA-256 pin decides what is installed, not the origin.
     */
    fun downloadUrl(origin: String): String? {
        val path = servedPath() ?: return null
        val uri = runCatching { URI(origin.trim()) }.getOrNull() ?: return null
        if (uri.scheme != "https" || uri.host.isNullOrEmpty() || uri.rawUserInfo != null) return null
        if (!(uri.rawPath.isNullOrEmpty() || uri.rawPath == "/") || uri.rawQuery != null || uri.rawFragment != null) return null
        val port = if (uri.port == -1) "" else ":${uri.port}"
        return "https://${uri.host}$port/$path"
    }

    fun problems(): List<String> {
        val problems = mutableListOf<String>()
        if (!Regex("^[a-z0-9][a-z0-9.-]*$").matches(name)) problems += "model name must be a plain file name"
        if (bytes <= 0) problems += "model bytes must be positive"
        if (!Regex("^[0-9a-f]{32}$").matches(md5)) problems += "model md5 must be 32 hex digits"
        if (sha256 != null && !Regex("^[0-9a-f]{64}$").matches(sha256)) problems += "model sha256 must be 64 hex digits"
        if (license != "Apache-2.0") problems += "model license must be Apache-2.0"
        return problems
    }

    companion object {
        const val MODEL_DIR = "models/wake"

        fun parse(json: String): ModelPin {
            val root = JSONObject(json)
            return ModelPin(
                name = root.getString("name"),
                bytes = root.getLong("bytes"),
                md5 = root.getString("md5"),
                sha256 = if (root.isNull("sha256")) null else root.getString("sha256"),
                license = root.getString("license"),
            )
        }
    }
}

/**
 * The stage 2 grammar of the Vosk fallback (`WakeCommandGrammar` in code/web/src/platform/wakeWordTypes.ts), produced
 * by task T1's generator from the parser lexicon. Until it exists the web passes null and a session that would need
 * it does not start (`command_engine_unavailable`).
 */
data class CommandGrammar(
    val version: Int,
    val model: String,
    val language: String,
    val phrases: List<String>,
    /**
     * The admin-published voice phrases the page kept (`WakeCommandGrammar.extra`, docs/design/53-voice-synonym-catalog.md
     * section 5.2), or null. Unlike `phrases`, a word the model lacks drops only that phrase (`keepExtra`).
     */
    val extra: GrammarExtra? = null,
) {
    /** The base grammar's words: checked fail closed (a missing one means no session). Never the extra phrases'. */
    fun words(): List<String> = phrases.flatMap(::words).distinct()

    /** Every word of the extra phrases, once (empty without `extra`), to look up in the model. */
    fun extraWords(): List<String> = extra?.phrases.orEmpty().flatMap(::words).distinct()

    /**
     * The extra phrases whose every word the model knows, and how many were dropped. `missing`: the extra words the
     * model lacks or could not check (`VoskEngine.missingWords` of `extraWords()`). Never fails: an extra phrase never
     * stops listening.
     */
    fun keepExtra(missing: Collection<String>): ExtraKept {
        val all = extra?.phrases.orEmpty()
        val lacking = missing.toSet()
        val kept = all.filter { phrase -> phrase.split(' ').none { it in lacking } }
        return ExtraKept(kept, all.size - kept.size)
    }

    /** `sessionLanguage`: the session's wake language; the grammar must be that language's, for that language's pin. */
    fun problems(pin: ModelPin, sessionLanguage: String): List<String> {
        val problems = mutableListOf<String>()
        if (version <= 0) problems += "version must be positive"
        if (model != pin.name) problems += "model \"$model\" is not the pinned model"
        if (language != sessionLanguage) problems += "language must be the session's ($sessionLanguage)"
        if (phrases.isEmpty() || phrases.size > MAX_PHRASES) problems += "phrases must hold 1 to $MAX_PHRASES phrases"
        if (UNK !in phrases) problems += "phrases must include $UNK"
        if (phrases.toSet().size != phrases.size) problems += "phrases has a duplicate"
        phrases.filter { it != UNK && !isPhrase(it, language) }.take(5).forEach { problems += "\"$it\" is not lower-case words (NFC)" }
        return problems
    }

    companion object {
        const val MAX_PHRASES = 20_000

        /** Null for a missing grammar (JSON null or absent); throws JSONException for a malformed one. */
        fun from(value: Any?): CommandGrammar? {
            if (value == null || value == JSONObject.NULL) return null
            val root = value as? JSONObject ?: throw org.json.JSONException("commandGrammar must be an object")
            val language = root.getString("language")
            val phrases = root.getJSONArray("phrases").strings()
            return CommandGrammar(
                version = root.getInt("version"),
                model = root.getString("model"),
                language = language,
                phrases = phrases,
                extra = GrammarExtra.from(root.opt("extra"), language, phrases),
            )
        }
    }
}

/** What `CommandGrammar.keepExtra` kept of the extra phrases, and how many it dropped (`WakeStatus.extraDropped`). */
data class ExtraKept(val phrases: List<String>, val dropped: Int)

/** `WakeCommandGrammar.extra`: the expanded voice phrases and the document version they come from. */
data class GrammarExtra(val phrasesVersion: Int, val phrases: List<String>) {
    companion object {
        /**
         * The extra member, or null when absent or malformed: a bad `extra` is ignored as a whole and the base grammar
         * is still used (design 53 section 5.6). Malformed: `phrasesVersion` not a positive integer; `phrases` not a
         * non-empty array of strings; a phrase outside the language's phrase rule (lower-case words, single spaces,
         * NFC), `[unk]`, a duplicate, one already in `base`; or base plus extra over `CommandGrammar.MAX_PHRASES`.
         */
        fun from(value: Any?, language: String, base: List<String>): GrammarExtra? {
            val root = value as? JSONObject ?: return null
            val version =
                when (val raw = root.opt("phrasesVersion")) {
                    is Int -> raw.toLong()
                    is Long -> raw
                    else -> return null
                }
            if (version !in 1..Int.MAX_VALUE.toLong()) return null
            val array = root.opt("phrases") as? JSONArray ?: return null
            val phrases = (0 until array.length()).map { array.opt(it) as? String ?: return null }
            if (phrases.isEmpty() || base.size + phrases.size > CommandGrammar.MAX_PHRASES) return null
            if (phrases.toSet().size != phrases.size) return null
            val baseSet = base.toSet()
            if (phrases.any { it == UNK || it in baseSet || !isPhrase(it, language) }) return null
            return GrammarExtra(version.toInt(), phrases)
        }
    }
}

/** The vocabulary check that fails closed (design 51 section 2.3): Vosk silently drops a word it does not know. */
object WordCheck {
    /** The words `lookup` does not find (a negative symbol), or cannot check (it throws). Empty: all known. */
    fun missing(words: List<String>, lookup: (String) -> Int): List<String> =
        words.distinct().filter { word -> runCatching { lookup(word) }.getOrDefault(-1) < 0 }

    /** Grammar JSON for Vosk: a list of phrases (org.json escapes quotes; UTF-8 text stays as is). */
    fun grammarJson(phrases: List<String>): String = JSONArray(phrases).toString()
}

/** One wake language as native uses it: its config and its model pin. */
data class WakeLanguageData(val language: String, val settings: WakeSettings, val pin: ModelPin) {
    /** What is wrong with this language's data; empty when a session may run in it. */
    fun problems(): List<String> {
        val problems = settings.problems(pin) + pin.problems()
        return if (settings.language != language) problems + "the config of $language says ${settings.language}" else problems
    }
}

/**
 * BuildConfig.WAKE_DATA_JSON: `{"<language>": {"config": <wake config>, "model": <model pin>}, ...}`, made by
 * wake/build.gradle from wakeLanguages.json. Throws JSONException when a part is missing or malformed.
 */
object WakeLanguages {
    fun parse(json: String): Map<String, WakeLanguageData> {
        val root = JSONObject(json)
        return root.keys().asSequence().toList().associateWith { language ->
            val entry = root.getJSONObject(language)
            WakeLanguageData(
                language = language,
                settings = WakeSettings.parse(entry.getJSONObject("config").toString()),
                pin = ModelPin.parse(entry.getJSONObject("model").toString()),
            )
        }
    }

    /** Every pin of the build: installs keep all of them (two languages' models may coexist). */
    fun pins(languages: Map<String, WakeLanguageData>): List<ModelPin> = languages.values.map(WakeLanguageData::pin)
}
