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
    val locale: String,
    val limitHours: Int?,
    val night: Boolean,
    val listenOnly: Boolean,
    /** "auto", "system" or "vosk". */
    val commandEngine: String,
    val commandGrammar: CommandGrammar?,
)

/** The model's state for `WakeModelStatus`. */
data class ModelStatus(
    val state: String,
    val problem: ModelProblem?,
    val receivedBytes: Long,
    val totalBytes: Long,
)

object WakeWire {
    /** Throws IllegalArgumentException("invalid") on anything outside the contract. */
    fun startOptions(options: JSONObject, settings: WakeSettings): StartOptions {
        try {
            val locale = options.getString("locale")
            if (locale != settings.language) throw IllegalArgumentException("locale must be ${settings.language}")
            val limitHours = if (options.isNull("limitHours")) null else options.getInt("limitHours")
            val engine = options.optString("commandEngine", "auto")
            if (engine !in setOf("auto", "system", "vosk")) throw IllegalArgumentException("commandEngine")
            return StartOptions(
                locale = locale,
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
    fun utterance(utterance: Utterance, spokenAt: Long, answerBy: Long): JSONObject =
        JSONObject()
            .put("id", utterance.id)
            .put("spokenAt", spokenAt)
            .put("answerBy", answerBy)
            .put("alternatives", JSONArray(utterance.heard.alternatives))
            .put("confidences", JSONArray(utterance.heard.confidences.map { it ?: JSONObject.NULL }))
            .put("engine", utterance.heard.engine.wire)
            .put("audioPath", utterance.heard.audioPath.wire)
            .put("wake", JSONObject().put("phrase", utterance.wake.phrase).put("confidence", utterance.wake.confidence))
            .put("paused", utterance.paused)
            .put("noisy", utterance.noisy)
            .put("listenOnly", utterance.listenOnly)

    /** `WakeConfirmation`. */
    fun confirmation(id: String, token: String, answer: ConfirmAnswer, answerBy: Long?): JSONObject =
        JSONObject()
            .put("id", id)
            .put("token", token)
            .put("answer", answer.wire)
            .put("answerBy", answerBy ?: JSONObject.NULL)

    fun model(status: ModelStatus): JSONObject =
        JSONObject()
            .put("state", status.state)
            .put("problem", status.problem?.wire ?: JSONObject.NULL)
            .put("receivedBytes", status.receivedBytes)
            .put("totalBytes", status.totalBytes)

    /** `WakeStatus`. Times are epoch ms (null: none). */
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
        model: ModelStatus,
        speech: String,
    ): JSONObject =
        JSONObject()
            .put("available", true)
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
            .put("model", model(model))
            .put("speech", speech)
}
