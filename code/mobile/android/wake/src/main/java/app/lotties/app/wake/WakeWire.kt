package app.lotties.app.wake

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/*
 * The JSON of the plugin contract (code/web/src/platform/wakeWordTypes.ts; docs/design/51-wake-word.md "Contract (as
 * built)"). Pure (org.json), JVM unit tests. Nothing here logs: utterances carry recognised text that stays in memory.
 */

/** `WakeStartOptions`. */
data class StartOptions(
    /** The wake language (`pt-BR`, `en`): the config, the model, the strings. Fixed for the session. */
    val language: String,
    /** The recogniser and voice tag (`pt-BR`, `en-GB`...), display form, checked against `language`. */
    val locale: String,
    /** Opaque, from the page (one per account on this device): echoed on everything the session sends. */
    val accountKey: String,
    val limitHours: Int?,
    val night: Boolean,
    val listenOnly: Boolean,
    /** "auto", "system" or "vosk". */
    val commandEngine: String,
    val commandGrammar: CommandGrammar?,
)

/**
 * Which session and account a page call is about (`WakeRef`): both must be the running session's. `language` is the
 * session's wake language, sent on everything the session sends (never compared on the way back).
 */
data class SessionRef(val sessionId: String, val accountKey: String, val language: String = "") {
    /** The same session and account (claims and answers carry no language). */
    fun matches(other: SessionRef?): Boolean = other != null && sessionId == other.sessionId && accountKey == other.accountKey
}

/** The model's state for `WakeModelStatus`. */
data class ModelStatus(
    val state: String,
    val problem: ModelProblem?,
    val receivedBytes: Long,
    val totalBytes: Long,
)

/**
 * The session's last wake for `WakeStatus.lastWake` (the guided test and the soak, design 51 sections 6.3 and 6.4): the
 * engine spelling (configuration, never speech), its confidence, partial or final, the wall time of the end of the wake
 * word, and whether the keyguard was showing then (null: unknown).
 */
data class WakeMoment(val hit: WakeHit, val at: Long, val screenLocked: Boolean?)

/**
 * `WakeStatus.meters` (design 51 section 6.5): the app process's CPU time since it started (ms,
 * `Process.getElapsedCpuTime`, the whole process, not the audio thread alone), the battery level and charging state as
 * the service reads them for its own low-battery stop, and the session's rejected wake candidates (null before the
 * microphone opened).
 */
data class Meters(val cpuMs: Long, val batteryPercent: Int?, val charging: Boolean?, val rejectedWakes: Int?)

object WakeWire {
    /**
     * Throws IllegalArgumentException("invalid") on anything outside the contract: a language this build has no data
     * for, a locale of another language (or bare `en`), a bad account key, engine or grammar shape.
     */
    fun startOptions(options: JSONObject, languages: Collection<String>): StartOptions {
        try {
            val language = options.getString("language")
            if (language !in languages) throw IllegalArgumentException("language")
            val locale = LanguageTags.sessionLocale(language, options.getString("locale"))
                ?: throw IllegalArgumentException("locale must be a tag of $language")
            val accountKey = options.getString("accountKey")
            if (!ACCOUNT_KEY.matches(accountKey)) throw IllegalArgumentException("accountKey")
            val limitHours = if (options.isNull("limitHours")) null else options.getInt("limitHours")
            val engine = options.optString("commandEngine", "auto")
            if (engine !in setOf("auto", "system", "vosk")) throw IllegalArgumentException("commandEngine")
            return StartOptions(
                language = language,
                locale = locale,
                accountKey = accountKey,
                limitHours = limitHours,
                night = options.optBoolean("night", false),
                listenOnly = options.optBoolean("listenOnly", false),
                commandEngine = engine,
                commandGrammar = CommandGrammar.from(options.opt("commandGrammar")),
            )
        } catch (error: JSONException) {
            throw IllegalArgumentException("invalid start options")
        }
    }

    /** The `sessionId` and `accountKey` of a claim or an answer, or null when one is missing (`language` is empty). */
    fun ref(json: JSONObject): SessionRef? {
        val sessionId = json.optString("sessionId", "").takeIf(String::isNotEmpty) ?: return null
        val accountKey = json.optString("accountKey", "").takeIf(String::isNotEmpty) ?: return null
        return SessionRef(sessionId, accountKey)
    }

    /** `WakeAnswer`, or null when it is not one. */
    fun answer(json: JSONObject): PageAnswer? {
        val id = json.optString("id", "").takeIf(String::isNotEmpty) ?: return null
        val speech = json.optString("speech", "")
        return when (json.optString("kind")) {
            "logged" -> PageAnswer.Logged(id, speech)
            "info" -> PageAnswer.Info(id, speech)
            "refused" -> PageAnswer.Refused(id, speech)
            "ignored" -> PageAnswer.Ignored(id)
            "ask" -> if (json.has("token")) PageAnswer.Ask(id, speech, json.optString("token", "")) else null
            "control" ->
                when (json.optString("control")) {
                    "pause" -> PageAnswer.Control(id, ControlKind.PAUSE, speech)
                    "stop" -> PageAnswer.Control(id, ControlKind.STOP, speech)
                    else -> null
                }
            else -> null
        }
    }

    /** `WakeUtterance`; `spokenAt` and `answerBy` are epoch ms on the device clock. */
    fun utterance(utterance: Utterance, spokenAt: Long, answerBy: Long, session: SessionRef): JSONObject =
        JSONObject()
            .put("id", utterance.id)
            .put("sessionId", session.sessionId)
            .put("accountKey", session.accountKey)
            .put("language", session.language)
            .put("spokenAt", spokenAt)
            .put("answerBy", answerBy)
            .put("alternatives", JSONArray(utterance.heard.alternatives))
            .put("confidences", JSONArray(utterance.heard.confidences.map { it ?: JSONObject.NULL }))
            .put("engine", utterance.heard.engine.wire)
            .put("audioPath", utterance.heard.audioPath.wire)
            .put(
                "wake",
                JSONObject()
                    .put("phrase", utterance.wake.phrase)
                    .put("confidence", utterance.wake.confidence)
                    .put("partial", utterance.wake.partial),
            )
            .put("paused", utterance.paused)
            .put("noisy", utterance.noisy)
            .put("listenOnly", utterance.listenOnly)

    /** `WakeConfirmation`. */
    fun confirmation(id: String, token: String, answer: ConfirmAnswer, answerBy: Long?, session: SessionRef): JSONObject =
        JSONObject()
            .put("id", id)
            .put("sessionId", session.sessionId)
            .put("accountKey", session.accountKey)
            .put("language", session.language)
            .put("token", token)
            .put("answer", answer.wire)
            .put("answerBy", answerBy ?: JSONObject.NULL)

    fun model(status: ModelStatus): JSONObject =
        JSONObject()
            .put("state", status.state)
            .put("problem", status.problem?.wire ?: JSONObject.NULL)
            .put("receivedBytes", status.receivedBytes)
            .put("totalBytes", status.totalBytes)

    /** `WakeModelProgress`: a model status and the language whose model it is. */
    fun modelProgress(language: String, status: ModelStatus): JSONObject = model(status).put("language", language)

    /** `WakeStatus.models`: every language's model. */
    fun models(statuses: Map<String, ModelStatus>): JSONObject =
        JSONObject().also { json -> statuses.forEach { (language, status) -> json.put(language, model(status)) } }

    /** The wake language of a `prepareModel` or `deleteModel` call: null when absent; throws for an unknown one. */
    fun language(json: JSONObject, languages: Collection<String>, required: Boolean): String? {
        if (json.isNull("language") || !json.has("language")) {
            if (required) throw IllegalArgumentException("language")
            return null
        }
        val language = json.optString("language", "")
        if (language !in languages) throw IllegalArgumentException("language")
        return language
    }

    /** `WakeStatus`. Times are epoch ms (null: none). `session`: the running (or last) session, with its language. */
    fun status(
        phase: Phase,
        reason: String?,
        since: Long?,
        sessionEndsAt: Long?,
        pausedUntil: Long?,
        listenOnly: Boolean,
        night: Boolean,
        commandEngine: CommandEngine?,
        noisy: Boolean,
        missingWords: List<String>,
        models: Map<String, ModelStatus>,
        speech: String,
        session: SessionRef? = null,
        lastWake: WakeMoment? = null,
        meters: Meters? = null,
        /** The extra grammar phrases the model dropped (design 53 section 5.2); null: absent (no extra on Vosk). */
        extraDropped: Int? = null,
    ): JSONObject =
        JSONObject()
            .also { json -> extraDropped?.let { json.put("extraDropped", it) } }
            .put("available", true)
            .put("sessionId", session?.sessionId?.takeIf(String::isNotEmpty) ?: JSONObject.NULL)
            .put("accountKey", session?.accountKey ?: JSONObject.NULL)
            .put("language", session?.language?.takeIf(String::isNotEmpty) ?: JSONObject.NULL)
            .put("phase", phase.wire)
            .put("reason", reason ?: JSONObject.NULL)
            .put("since", since ?: JSONObject.NULL)
            .put("sessionEndsAt", sessionEndsAt ?: JSONObject.NULL)
            .put("pausedUntil", pausedUntil ?: JSONObject.NULL)
            .put("listenOnly", listenOnly)
            .put("night", night)
            .put("commandEngine", commandEngine?.wire ?: JSONObject.NULL)
            .put("noisy", noisy)
            .put("missingWords", JSONArray(missingWords))
            .put("models", models(models))
            .put("speech", speech)
            .put("lastWake", lastWake?.let { wakeMomentJson(it) } ?: JSONObject.NULL)
            .put("meters", meters?.let { metersJson(it) } ?: JSONObject.NULL)

    private fun wakeMomentJson(moment: WakeMoment): JSONObject =
        JSONObject()
            .put("phrase", moment.hit.phrase)
            .put("confidence", moment.hit.confidence)
            .put("partial", moment.hit.partial)
            .put("at", moment.at)
            .put("screenLocked", moment.screenLocked ?: JSONObject.NULL)

    private fun metersJson(meters: Meters): JSONObject =
        JSONObject()
            .put("cpuMs", meters.cpuMs)
            .put("batteryPercent", meters.batteryPercent ?: JSONObject.NULL)
            .put("charging", meters.charging ?: JSONObject.NULL)
            .put("rejectedWakes", meters.rejectedWakes ?: JSONObject.NULL)

    /** What an account key may look like: opaque to native, never an e-mail or a name (no '@', no spaces). */
    private val ACCOUNT_KEY = Regex("^[A-Za-z0-9._:-]{8,128}$")
}
