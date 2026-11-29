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
 * Errors carry codes only, never anything heard.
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
    private lateinit var settings: WakeSettings
    private lateinit var pin: ModelPin
    private lateinit var store: ModelStore
    private lateinit var lastState: LastStateFile

    private val hubListener =
        object : WakeHub.Listener {
            override fun onState(status: JSONObject) = emit("wakeState", status)

            override fun onUtterance(utterance: JSONObject) = emit("wakeUtterance", utterance)

            override fun onConfirmation(confirmation: JSONObject) = emit("wakeConfirmation", confirmation)

            override fun onModelProgress(progress: JSONObject) = emit("wakeModelProgress", progress)
        }

    override fun load() {
        settings = WakeSettings.parse(BuildConfig.WAKE_CONFIG_JSON)
        pin = ModelPin.parse(BuildConfig.WAKE_MODEL_JSON)
        store = ModelStore.shared(context, pin)
        lastState = LastStateFile(context)
        WakeHub.listener = hubListener
    }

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
            ?: WakeHub.lastStatus?.let { JSONObject(it.toString()).put("model", WakeWire.model(store.status())) }
            ?: WakeWire.status(Phase.OFF, null, null, null, null, false, false, null, false, emptyList(), store.status(), "unknown")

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

    @PluginMethod
    fun prepareModel(call: PluginCall) {
        if (pin.sha256 == null) {
            resolve(call, WakeWire.model(store.status()))
            return
        }
        val url = pin.downloadUrl(call.getString("origin") ?: "")
        if (url == null) {
            call.reject("The origin must be the https web origin", "invalid")
            return
        }
        if (store.downloading) {
            call.reject("A download is running", "busy")
            return
        }
        val started =
            runCatching {
                downloads.execute {
                    val result = store.download(url) { progress -> WakeHub.modelProgress(WakeWire.model(progress)) }
                    resolve(call, WakeWire.model(result))
                }
            }
        if (started.isFailure) call.reject("The download could not start", "error")
    }

    @PluginMethod
    fun deleteModel(call: PluginCall) {
        main.post {
            WakeHub.session?.stop(StopReason.OPTED_OUT)
            WakeHub.lastStatus = null
            val started =
                runCatching {
                    downloads.execute {
                        store.delete()
                        lastState.delete()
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
        val refusal = refusal(call)
        if (refusal != null) {
            call.reject(refusal.second, refusal.first)
            return
        }
        WakeHub.pendingStart = WakeWire.startOptions(call.data, settings)
        WakeHub.lastStatus = null
        try {
            // A plain start from the visible app; the service promotes itself to a microphone foreground service.
            LottiesWakeService.start(context)
        } catch (error: Exception) {
            WakeHub.pendingStart = null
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
                call.getBoolean("listenOnly", false) == true,
                call.getBoolean("night", false) == true,
                null,
                false,
                emptyList(),
                store.status(),
                "unknown",
            ),
        )
    }

    /** Why a start is refused, as (code, message); null when it may start. Every check fails closed. */
    private fun refusal(call: PluginCall): Pair<String, String>? {
        if (WakeHub.session != null) return "busy" to "Already running"
        val visible = activity?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
        if (!visible) return "not_visible" to "Start needs the app on screen"
        if (getPermissionState(MICROPHONE) != PermissionState.GRANTED) return "microphone_denied" to "Microphone permission"
        if (!notificationVisible()) return "notifications_denied" to "Notifications are off or blocked"
        if (settings.problems(pin).isNotEmpty() || pin.problems().isNotEmpty()) return "model_problem" to "Wake data"
        val options =
            try {
                WakeWire.startOptions(call.data, settings)
            } catch (error: IllegalArgumentException) {
                return "invalid" to "Start options"
            }
        if (SessionRules.limitMs(options.limitHours, settings) == null) return "invalid" to "Session limit not offered"
        val grammar = options.commandGrammar
        if (grammar != null && grammar.problems(pin).isNotEmpty()) return "invalid" to "Command grammar"
        val below33 = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
        val noEngine =
            when (options.commandEngine) {
                "vosk" -> grammar == null
                "system" -> below33
                else -> below33 && grammar == null
            }
        if (noEngine) return "command_engine_unavailable" to "No command recogniser"
        if (store.modelDir() == null) return "model_absent" to "The model is not installed"
        val battery = context.getSystemService(BatteryManager::class.java)
        val percent = battery?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.takeIf { it in 0..100 }
        if (SessionRules.batteryStops(percent, battery?.isCharging == true, settings)) return "battery" to "Battery low"
        return null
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
        main.post { resolve(call, WakeHub.session?.stop(reason) ?: currentStatus()) }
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
