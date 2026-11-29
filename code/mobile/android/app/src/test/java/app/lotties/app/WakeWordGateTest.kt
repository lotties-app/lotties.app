package app.lotties.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The wake word service is in the app only with LOTTIES_WAKE_WORD=true (app/build.gradle; docs/design/51-wake-word.md
 * "Android service (as built)"). This guards the default build: the app's own manifest has no microphone foreground
 * service (whose permission would need a Play Console declaration), the :wake module (which has them) is a dependency
 * only behind the flag, and the default copy of WakeWordPlugins registers nothing. CI also checks the merged manifest
 * of both builds (android-compile-check.yml). Reads the sources as text; the unit-test task runs in the module directory.
 */
class WakeWordGateTest {
    private fun file(path: String): File =
        requireNotNull(listOf(path, "app/$path").map(::File).firstOrNull(File::exists)) { "$path not found from ${File(".").absolutePath}" }

    @Test
    fun theAppManifestHasNoMicrophoneService() {
        val manifest = file("src/main/AndroidManifest.xml").readText()
        listOf("FOREGROUND_SERVICE_MICROPHONE", "foregroundServiceType", "LottiesWakeService", "FOREGROUND_SERVICE\"")
            .forEach { assertFalse(it, manifest.contains(it)) }
    }

    @Test
    fun theWakeModuleIsADependencyOnlyBehindTheFlag() {
        val gradle = file("build.gradle").readText().replace("\r\n", "\n")
        assertTrue(gradle.contains("def wakeWord = wakeWordFlag == 'true'"))
        val uses = Regex("""project\(':wake'\)""").findAll(gradle).toList()
        assertEquals(1, uses.size)
        val before = gradle.substring(0, uses.single().range.first)
        assertTrue(before.trimEnd().endsWith("if (wakeWord) {\n        implementation"))
        assertTrue(gradle.contains("java.srcDir(wakeWord ? 'src/wakeOn/java' : 'src/wakeOff/java')"))
    }

    @Test
    fun theDefaultBuildRegistersNoWakePlugin() {
        val off = file("src/wakeOff/java/app/lotties/app/WakeWordPlugins.java").readText()
        assertTrue(off.contains("Collections.emptyList()"))
        assertFalse(off.contains("LottiesWake"))
        assertTrue(file("src/wakeOn/java/app/lotties/app/WakeWordPlugins.java").readText().contains("LottiesWakePlugin.class"))
        // The microphone service and its permission live only in the wake module's manifest.
        val wake = file("../wake/src/main/AndroidManifest.xml").readText()
        assertTrue(wake.contains("android.permission.FOREGROUND_SERVICE_MICROPHONE"))
        assertTrue(wake.contains("android:foregroundServiceType=\"microphone\""))
    }
}
