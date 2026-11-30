package app.lotties.app.wake

import org.json.JSONObject

/**
 * The in-process link between the LottiesWake plugin (the WebView's side) and LottiesWakeService. Both run in the
 * app's process on the main thread. The service publishes state and messages; the plugin, while the WebView lives,
 * forwards them to the page. With no plugin attached (the WebView is gone) an utterance reaches nobody and the
 * service's 3 s deadline answers for it. Messages live only in memory and are never logged.
 */
object WakeHub {
    interface Listener {
        fun onState(status: JSONObject)

        fun onUtterance(utterance: JSONObject)

        fun onConfirmation(confirmation: JSONObject)

        fun onModelProgress(progress: JSONObject)
    }

    /** What the plugin asks of a running service. */
    interface Session {
        /** The session's wake language, null before the service took its start options. */
        fun language(): String?

        fun status(): JSONObject

        fun pause(): JSONObject

        fun resume(): JSONObject

        fun stop(reason: StopReason): JSONObject

        /** False unless `ref` is the running session's and the machine grants it. */
        fun claim(id: String, ref: SessionRef): Boolean

        fun answer(answer: PageAnswer, ref: SessionRef): Boolean
    }

    @Volatile
    var listener: Listener? = null

    /** The running service, or null. Set by the service in onCreate, cleared in onDestroy. */
    @Volatile
    var session: Session? = null

    /** The options of the next start, handed from the plugin to the service (memory only), and its stop guard. */
    val gate = StartGate()

    /** The last status a stopped service published, until the next start (so `status()` can tell why it stopped). */
    @Volatile
    var lastStatus: JSONObject? = null

    fun state(status: JSONObject) {
        lastStatus = status
        listener?.onState(status)
    }

    fun utterance(utterance: JSONObject) {
        listener?.onUtterance(utterance)
    }

    fun confirmation(confirmation: JSONObject) {
        listener?.onConfirmation(confirmation)
    }

    fun modelProgress(progress: JSONObject) {
        listener?.onModelProgress(progress)
    }
}
