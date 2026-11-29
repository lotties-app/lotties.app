package app.lotties.app.wake

import java.io.File

/** Shared test data: the repository's wakeConfig.json (the unit-test task runs in the module directory). */
object Fixtures {
    fun handsFree(name: String): String {
        val file = listOf("../../../web/src/handsFree/$name", "code/web/src/handsFree/$name").map(::File).firstOrNull(File::isFile)
        return requireNotNull(file) { "$name not found from ${File(".").absolutePath}" }.readText()
    }

    val settings: WakeSettings by lazy { WakeSettings.parse(handsFree("wakeConfig.json")) }

    val sentences = NativeSentences(pageTimeout = "TIMEOUT", notConfirmed = "NOT CONFIRMED", checkInApp = "CHECK")
}

/** The key names (android.jar's org.json, which the tests compile against, has `keys()` but no `keySet()`). */
fun org.json.JSONObject.keyNames(): Set<String> = keys().asSequence().toSet()
