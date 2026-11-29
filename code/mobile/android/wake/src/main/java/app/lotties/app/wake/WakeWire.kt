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
    /** Opaque, from the page (one per account on this device): echoed on everything the session sends. */
    val accountKey: String,
    val limitHours: Int?,
    val night: Boolean,
    val listenOnly: Boolean,
    /** "auto", "system" or "vosk". */
    val commandEngine: String,
    val commandGrammar: CommandGrammar?,
)

/** Which session and account a page call is about (`WakeRef`): both must be the running session's. */
data class SessionRef(val sessionId: String, val accountKey: String)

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
            val accountKey = options.getString("accountKey")
            if (!ACCOUNT_KEY.matches(accountKey)) throw IllegalArgumentException("accountKey")
            val limitHours = if (options.isNull("limitHours")) null else options.getInt("limitHours")
            val engine = options.optString("commandEngine", "auto")
            if (engine !in setOf("auto", "system", "vosk")) throw IllegalArgumentException("commandEngine")
            return StartOptions(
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

    /** The `sessionId` and `accountKey` of a claim or an answer, or null when one is missing. */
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
    fun confirmation(id: String, token: String, answer: ConfirmAnswer, answerBy: Long?, session: SessionRef): JSONObject =
        JSONObject()
            .put("id", id)
            .put("sessionId", session.sessionId)
            .put("accountKey", session.accountKey)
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
        session: SessionRef? = null,
    ): JSONObject =
        JSONObject()
            .put("available", true)
            .put("sessionId", session?.sessionId ?: JSONObject.NULL)
            .put("accountKey", session?.accountKey ?: JSONObject.NULL)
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

    /** What an account key may look like: opaque to native, never an e-mail or a name (no '@', no spaces). */
    private val ACCOUNT_KEY = Regex("^[A-Za-z0-9._:-]{8,128}$")
}
