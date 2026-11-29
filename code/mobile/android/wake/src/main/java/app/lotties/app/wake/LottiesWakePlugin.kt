package app.lotties.app.wake

import android.Manifest
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Capacitor plugin `LottiesWake`: the only way into the wake word service (code/web/src/platform/wakeWord.ts; the
 * contract in docs/design/51-wake-word.md "Contract (as built)"). Registered only in a build with LOTTIES_WAKE_WORD=true
 * (app/build.gradle), and no screen calls it yet (task T4 builds the web host). The service starts only from `start`,
 * which needs the app on screen (a tap): Android refuses a microphone foreground service started from the background.
 * Every wake language of the build (pt-BR, en) has its own config and model; a session runs in one of them. Errors
 * carry codes only, never anything heard.
 * UNVERIFIED: written without Android Studio, compiled by CI only, never run on a phone.
 */
@CapacitorPlugin(
    name = "LottiesWake",
    permissions = [
        Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = MICROPHONE),
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = NOTIFICATIONS),
    ],
)
class LottiesWakePlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private val downloads = Executors.newSingleThreadExecutor()
    /** Every wake language of the build; empty when the data cannot be read (then every start is `model_problem`). */
    private var languages: Map<String, WakeLanguageData> = emptyMap()
    private lateinit var lastState: LastStateFile

    private val hubListener =
        object : WakeHub.Listener {
            override fun onState(status: JSONObject) = emit("wakeState", status)

            override fun onUtterance(utterance: JSONObject) = emit("wakeUtterance", utterance)

            override fun onConfirmation(confirmation: JSONObject) = emit("wakeConfirmation", confirmation)

            override fun onModelProgress(progress: JSONObject) = emit("wakeModelProgress", progress)
        }

    override fun load() {
        languages = runCatching { WakeLanguages.parse(BuildConfig.WAKE_DATA_JSON) }.getOrDefault(emptyMap())
        lastState = LastStateFile(context)
        WakeHub.listener = hubListener
    }

    private fun store(data: WakeLanguageData): ModelStore = ModelStore.shared(context, data.pin, WakeLanguages.pins(languages))

    private fun models(): Map<String, ModelStatus> = ModelStore.statuses(context, languages)

    /** The plugin's clock for the start gate (monotonic). */
    private fun now(): Long = SystemClock.elapsedRealtime()

    override fun handleOnDestroy() {
        if (WakeHub.listener === hubListener) WakeHub.listener = null
        downloads.shutdownNow()
        super.handleOnDestroy()
    }

    private fun emit(event: String, data: JSONObject) {
        val payload = runCatching { JSObject.fromJSONObject(data) }.getOrNull() ?: return
        notifyListeners(event, payload)
    }

    private fun resolve(call: PluginCall, data: JSONObject) {
        call.resolve(runCatching { JSObject.fromJSONObject(data) }.getOrDefault(JSObject()))
    }

    /* ---- Status and permissions ---- */

    @PluginMethod
    fun status(call: PluginCall) {
        main.post { resolve(call, currentStatus()) }
    }

    private fun currentStatus(): JSONObject =
        WakeHub.session?.status()
            ?: WakeHub.lastStatus?.let { JSONObject(it.toString()).put("models", WakeWire.models(models())) }
            ?: WakeWire.status(Phase.OFF, null, null, null, null, false, false, null, false, emptyList(), models(), "unknown")

    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        call.resolve(permissions())
    }

    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val wanted = mutableListOf<String>()
        if (getPermissionState(MICROPHONE) != PermissionState.GRANTED) wanted += MICROPHONE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && getPermissionState(NOTIFICATIONS) != PermissionState.GRANTED) {
            wanted += NOTIFICATIONS
        }
        if (wanted.isEmpty()) {
            call.resolve(permissions())
        } else {
            requestPermissionForAliases(wanted.toTypedArray(), call, "onPermissions")
        }
    }

    @PermissionCallback
    private fun onPermissions(call: PluginCall) {
        call.resolve(permissions())
    }

    private fun permissions(): JSObject =
        JSObject()
            .put("microphone", permissionName(getPermissionState(MICROPHONE)))
            .put("notifications", notificationPermission())

    private fun notificationPermission(): String =
        when {
            notificationsOn() -> "granted"
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> permissionName(getPermissionState(NOTIFICATIONS)).let { if (it == "granted") "denied" else it }
            else -> "denied"
        }

    private fun notificationsOn(): Boolean = NotificationManagerCompat.from(context).areNotificationsEnabled()

    /** Notifications on and our channel not blocked: the session must always be visible. */
    private fun notificationVisible(): Boolean = WakeNotifier.visible(context)

    private fun permissionName(state: PermissionState?): String =
        when (state) {
            PermissionState.GRANTED -> "granted"
            PermissionState.DENIED -> "denied"
            else -> "prompt"
        }

    /* ---- The model ---- */

    /** `prepareModel({origin, language})`: that language's pinned model. One download at a time (`busy`). */
    @PluginMethod
    fun prepareModel(call: PluginCall) {
        val language =
            try {
                WakeWire.language(call.data, languages.keys, required = true)
            } catch (error: IllegalArgumentException) {
                null
            }
        val data = language?.let { languages[it] }
        if (data == null) {
            call.reject("Unknown wake language", "invalid")
            return
        }
        val modelStore = store(data)
        if (data.pin.sha256 == null) {
            resolve(call, WakeWire.model(modelStore.status()))
            return
        }
        val url = data.pin.downloadUrl(call.getString("origin") ?: "")
        if (url == null) {
            call.reject("The origin must be the https web origin", "invalid")
            return
        }
        if (ModelStore.anyDownloading()) {
            call.reject("A download is running", "busy")
            return
        }
        val started =
            runCatching {
                downloads.execute {
                    val result =
                        modelStore.download(url) { progress -> WakeHub.modelProgress(WakeWire.modelProgress(data.language, progress)) }
                    resolve(call, WakeWire.model(result))
                }
            }
        if (started.isFailure) call.reject("The download could not start", "error")
    }

    /**
     * `deleteModel({language?})`: that language's model, or every model and the last-state file without a language
     * (opt-out, sign-out, account switch). A session, or a start not yet taken by the service, in a deleted language
     * stops (`opted_out`).
     */
    @PluginMethod
    fun deleteModel(call: PluginCall) {
        val language =
            try {
                WakeWire.language(call.data, languages.keys, required = false)
            } catch (error: IllegalArgumentException) {
                call.reject("Unknown wake language", "invalid")
                return
            }
        main.post {
            stopOnMain(StopReason.OPTED_OUT, language)
            if (language == null) WakeHub.lastStatus = null
            val data = language?.let { languages[it] }
            val started =
                runCatching {
                    downloads.execute {
                        if (data == null) {
                            ModelStore.deleteAll(context)
                            lastState.delete()
                        } else {
                            store(data).delete()
                        }
                        call.resolve()
                    }
                }
            if (started.isFailure) call.reject("Could not delete", "error")
        }
    }

    /* ---- The session ---- */

    @PluginMethod
    fun start(call: PluginCall) {
        main.post { startOnMain(call) }
    }

    private fun startOnMain(call: PluginCall) {
        val checked = check(call)
        val options = checked.second
        if (options == null) {
            val (code, message) = checked.first ?: ("error" to "Start options")
            call.reject(message, code)
            return
        }
        // Reserved atomically on the main thread: a second quick start is `busy`, it never replaces these options.
        if (!WakeHub.gate.reserve(options, now())) {
            call.reject("Already running or starting", "busy")
            return
        }
        WakeHub.lastStatus = null
        try {
            // A plain start from the visible app; the service promotes itself to a microphone foreground service.
            LottiesWakeService.start(context)
        } catch (error: Exception) {
            WakeHub.gate.startFailed()
            call.reject("The service could not start", "error")
            return
        }
        resolve(
            call,
            WakeWire.status(
                Phase.STARTING,
                null,
                System.currentTimeMillis(),
                null,
                null,
                options.listenOnly,
                options.night,
                null,
                false,
                emptyList(),
                models(),
                "unknown",
                SessionRef("", options.accountKey, options.language),
            ),
        )
    }

    /**
     * The start options, or why a start is refused as (code, message). Every check fails closed. `busy` here is only
     * a hint (the reservation in `startOnMain` decides).
     */
    private fun check(call: PluginCall): Pair<Pair<String, String>?, StartOptions?> {
        fun no(code: String, message: String) = (code to message) to null
        if (WakeHub.gate.busy(now()) || WakeHub.session != null) return no("busy", "Already running or starting")
        val visible = activity?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
        if (!visible) return no("not_visible", "Start needs the app on screen")
        if (getPermissionState(MICROPHONE) != PermissionState.GRANTED) return no("microphone_denied", "Microphone permission")
        if (!notificationVisible()) return no("notifications_denied", "Notifications are off or blocked")
        if (languages.isEmpty()) return no("model_problem", "Wake data")
        val options =
            try {
                WakeWire.startOptions(call.data, languages.keys)
            } catch (error: IllegalArgumentException) {
                return no("invalid", "Start options")
            }
        val data = languages[options.language] ?: return no("invalid", "Start options")
        if (data.problems().isNotEmpty()) return no("model_problem", "Wake data")
        val settings = data.settings
        if (SessionRules.limitMs(options.limitHours, settings) == null) return no("invalid", "Session limit not offered")
        val grammar = options.commandGrammar
        if (grammar != null && grammar.problems(data.pin, options.language).isNotEmpty()) return no("invalid", "Command grammar")
        val below33 = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
        val noEngine =
            when (options.commandEngine) {
                "vosk" -> grammar == null
                "system" -> below33
                else -> below33 && grammar == null
            }
        if (noEngine) return no("command_engine_unavailable", "No command recogniser")
        if (store(data).modelDir() == null) return no("model_absent", "The model is not installed")
        val battery = context.getSystemService(BatteryManager::class.java)
        val percent = battery?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.takeIf { it in 0..100 }
        if (SessionRules.batteryStops(percent, battery?.isCharging == true, settings)) return no("battery", "Battery low")
        return null to options
    }

    @PluginMethod
    fun pause(call: PluginCall) {
        main.post { resolve(call, WakeHub.session?.pause() ?: currentStatus()) }
    }

    @PluginMethod
    fun resume(call: PluginCall) {
        main.post { resolve(call, WakeHub.session?.resume() ?: currentStatus()) }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        val reason = StopReason.fromWire(call.getString("reason"))
        if (reason == null || reason !in StopReason.FROM_PAGE) {
            call.reject("Unknown stop reason", "invalid")
            return
        }
        main.post { resolve(call, stopOnMain(reason, null)) }
    }

    /**
     * Stops the session, and first a start the service has not taken yet (it then finds nothing and opens nothing),
     * so a stop right after a start (sign-out, account switch) always wins. `language` non-null: only a session or a
     * start in that language. Returns the status after it.
     */
    private fun stopOnMain(reason: StopReason, language: String?): JSONObject {
        val cancelled =
            WakeHub.gate.cancel(language)?.let { options ->
                WakeWire.status(
                    Phase.STOPPED,
                    reason.wire,
                    System.currentTimeMillis(),
                    null,
                    null,
                    options.listenOnly,
                    options.night,
                    null,
                    false,
                    emptyList(),
                    models(),
                    "unknown",
                    SessionRef("", options.accountKey, options.language),
                ).also(WakeHub::state)
            }
        val running = WakeHub.session
        // A service that has not begun yet (no language) is stopped only by a stop of every language.
        val after =
            if (running != null && (language == null || running.language() == language)) running.stop(reason) else null
        return cancelled ?: after ?: currentStatus()
    }

    /** Granted only for the running session and its account (`sessionId`, `accountKey`), before the deadline. */
    @PluginMethod
    fun claim(call: PluginCall) {
        val id = call.getString("id")
        val ref = WakeWire.ref(call.data)
        main.post {
            val granted = id != null && ref != null && WakeHub.session?.claim(id, ref) == true
            call.resolve(JSObject().put("granted", granted))
        }
    }

    @PluginMethod
    fun answer(call: PluginCall) {
        val answer = WakeWire.answer(call.data)
        val ref = WakeWire.ref(call.data)
        if (answer == null || ref == null) {
            call.reject("Not an answer", "invalid")
            return
        }
        main.post {
            val accepted = WakeHub.session?.answer(answer, ref) == true
            call.resolve(JSObject().put("accepted", accepted))
        }
    }

    /* ---- The last stop (times only) ---- */

    @PluginMethod
    fun lastStop(call: PluginCall) {
        main.post {
            val state = if (WakeHub.session == null) lastState.read() else null
            if (state == null) {
                call.resolve(JSObject())
                return@post
            }
            val bootAt = System.currentTimeMillis() - SystemClock.elapsedRealtime()
            val (stoppedAt, reason) = state.lastStop(bootAt)
            call.resolve(JSObject().put("stoppedAt", stoppedAt).put("reason", reason))
        }
    }

    @PluginMethod
    fun clearLastStop(call: PluginCall) {
        main.post {
            if (WakeHub.session == null) lastState.delete()
            call.resolve()
        }
    }
}

private const val MICROPHONE = "microphone"
private const val NOTIFICATIONS = "notifications"
