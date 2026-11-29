package app.lotties.app.wake

import java.io.File

/** Shared test data: the repository's wake data of code/web/src/handsFree (the unit-test task runs in the module directory). */
object Fixtures {
    fun handsFree(name: String): String {
        val file = listOf("../../../web/src/handsFree/$name", "code/web/src/handsFree/$name").map(::File).firstOrNull(File::isFile)
        return requireNotNull(file) { "$name not found from ${File(".").absolutePath}" }.readText()
    }

    /** A module file (resources, sources) from the module directory or the Android project. */
    fun module(path: String): File =
        requireNotNull(listOf(path, "wake/$path").map(::File).firstOrNull(File::exists)) { "$path not found from ${File(".").absolutePath}" }

    /** pt-BR (wakeConfig.json). */
    val settings: WakeSettings by lazy { WakeSettings.parse(handsFree("wakeConfig.json")) }

    /** English (wakeConfig.en.json). */
    val settingsEn: WakeSettings by lazy { WakeSettings.parse(handsFree("wakeConfig.en.json")) }

    /** Every language as the build compiles it (BuildConfig.WAKE_DATA_JSON). */
    val languages: Map<String, WakeLanguageData> by lazy { WakeLanguages.parse(BuildConfig.WAKE_DATA_JSON) }

    val sentences = NativeSentences(pageTimeout = "TIMEOUT", notConfirmed = "NOT CONFIRMED", checkInApp = "CHECK")
}

/** The key names (android.jar's org.json, which the tests compile against, has `keys()` but no `keySet()`). */
fun org.json.JSONObject.keyNames(): Set<String> = keys().asSequence().toSet()
