package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Guard of the wake word module's promises (docs/design/51-wake-word.md sections 2.5, 3.1, 7; CLAUDE.md "Hands-free"):
 * audio and recognised text stay in memory (no log, no file, no network), the model download sends nothing about the
 * person, only the on-device recogniser exists, the service cannot restart by itself and only the plugin starts it.
 * Reads the sources as text (the unit-test task runs in the module directory).
 */
class SourceGuardTest {
    private val root = listOf("src/main", "wake/src/main").map(::File).first { it.isDirectory }
    private val sources: Map<String, String> =
        File(root, "java").walkTopDown().filter { it.isFile && (it.extension == "kt" || it.extension == "java") }
            .associate { it.name to it.readText() }
    private val manifest = File(root, "AndroidManifest.xml").readText()

    /** Code only: comments are free to mention what the code never does. */
    private fun code(text: String): String =
        text.replace(Regex("/\\*[\\s\\S]*?\\*/"), "").lines().joinToString("\n") { line -> line.replace(Regex("//.*$"), "") }

    private fun filesUsing(pattern: Regex): Set<String> = sources.filter { (_, text) -> pattern.containsMatchIn(code(text)) }.keys

    @Test
    fun theModuleIsWhereExpected() {
        assertTrue(sources.keys.containsAll(setOf("LottiesWakeService.kt", "LottiesWakePlugin.kt", "AudioLoop.kt", "WakeMachine.kt")))
    }

    @Test
    fun nothingIsLogged() {
        val logging = Regex("""\bLog\.[vdiwe]\(|\bLog\.wtf\(|android\.util\.Log\b|\bprintln\(|printStackTrace\(|System\.(out|err)|\bLogger\.""")
        assertEquals(emptySet<String>(), filesUsing(logging))
    }

    @Test
    fun onlyTheModelAndTheLastStateAreWrittenToFiles() {
        val writing = Regex("""FileOutputStream|\.writeText\(|\.writeBytes\(|openFileOutput|FileWriter|RandomAccessFile|\.setOutputFile\(|MediaRecorder\(""")
        assertEquals(setOf("ModelFiles.kt", "WakeFiles.kt"), filesUsing(writing))
        // Those two files never touch what was heard or said.
        val heard = Regex("""\balternatives\b|\bspeech\b|\bUtterance\b|\bHeard\b|PageAnswer|ShortArray""")
        assertEquals(emptySet<String>(), setOf("ModelFiles.kt", "WakeFiles.kt").filter { heard.containsMatchIn(code(sources.getValue(it))) }.toSet())
        assertTrue(sources.values.none { Regex("""\.(wav|pcm|raw)"""").containsMatchIn(code(it)) })
    }

    @Test
    fun onlyTheModelDownloadUsesTheNetworkAndItSendsNothingPersonal() {
        val network = Regex("""HttpURLConnection|URLConnection|\bURL\(|java\.net\.Socket|okhttp|WebSocket""")
        assertEquals(setOf("WakeFiles.kt"), filesUsing(network))
        val headers = Regex("""setRequestProperty\("([^"]+)"""").findAll(code(sources.getValue("WakeFiles.kt"))).map { it.groupValues[1] }.toSet()
        assertEquals(setOf("Accept-Encoding", "Range"), headers)
        assertTrue(Regex("""Authorization|Cookie|addRequestProperty""").containsMatchIn(code(sources.getValue("WakeFiles.kt"))).not())
    }

    @Test
    fun stageTwoIsTheOnDeviceRecogniserOnly() {
        assertEquals(emptySet<String>(), filesUsing(Regex("""createSpeechRecognizer\(""")))
        val system = code(sources.getValue("SystemCommand.kt"))
        assertTrue(system.contains("createOnDeviceSpeechRecognizer"))
        assertTrue(system.contains("EXTRA_PREFER_OFFLINE, true"))
        assertTrue(system.contains("EXTRA_AUDIO_SOURCE, source"))
        // Kaldi prints warnings and errors only.
        assertTrue(code(sources.getValue("VoskEngine.kt")).contains("LogLevel.WARNINGS"))
    }

    @Test
    fun theServiceNeverRestartsByItselfAndOnlyThePluginStartsIt() {
        assertTrue(code(sources.getValue("LottiesWakeService.kt")).contains("START_NOT_STICKY"))
        assertEquals(emptySet<String>(), filesUsing(Regex("""START_STICKY\b|START_REDELIVER_INTENT|BOOT_COMPLETED|AlarmManager|WorkManager|JobScheduler""")))
        assertTrue(!manifest.contains("BOOT_COMPLETED") && !manifest.contains("RECEIVE_BOOT_COMPLETED"))
        assertTrue(Regex("""android:exported="false"\s*\n\s*android:foregroundServiceType="microphone"""").containsMatchIn(manifest))
        // A plain start from the visible app (the service promotes itself), never startForegroundService: a refused
        // promotion must not crash the app for "did not call startForeground".
        assertEquals(emptySet<String>(), filesUsing(Regex("""startForegroundService\(""")))
        assertEquals(setOf("LottiesWakeService.kt"), filesUsing(Regex("""\.startService\(""")))
        assertEquals(setOf("LottiesWakePlugin.kt"), filesUsing(Regex("""LottiesWakeService\.start\(""")))
        assertEquals(setOf("LottiesWakePlugin.kt"), filesUsing(Regex("""notifyListeners\(""")))
        assertTrue(code(sources.getValue("LottiesWakeService.kt")).contains("onTaskRemoved"))
    }

    @Test
    fun nativeNeverWritesEvents() {
        // No API client, no outbox, no event write: the page's hands-free runner is the only writer (design 51 3.5).
        assertEquals(emptySet<String>(), filesUsing(Regex("""/api/v1|/events|outbox|Outbox|Bearer|access_token""")))
    }
}
