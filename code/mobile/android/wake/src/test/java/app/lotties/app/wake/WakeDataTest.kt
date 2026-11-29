package app.lotties.app.wake

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The wake data native reads: the real wakeConfig.json and wakeModel.json of code/web/src/handsFree (the unit-test task
 * runs in the module directory), and the copies compiled into BuildConfig by wake/build.gradle.
 */
class WakeDataTest {
    private fun source(name: String): String {
        val file = listOf("../../../web/src/handsFree/$name", "code/web/src/handsFree/$name").map(::File).firstOrNull(File::isFile)
        return requireNotNull(file) { "$name not found from ${File(".").absolutePath}" }.readText()
    }

    private val settings = WakeSettings.parse(source("wakeConfig.json"))
    private val pin = ModelPin.parse(source("wakeModel.json"))

    @Test
    fun buildConfigHoldsTheSameFiles() {
        assertEquals(JSONObject(source("wakeConfig.json")).toString(), JSONObject(BuildConfig.WAKE_CONFIG_JSON).toString())
        assertEquals(JSONObject(source("wakeModel.json")).toString(), JSONObject(BuildConfig.WAKE_MODEL_JSON).toString())
        assertEquals(source("wakeConfig.json"), BuildConfig.WAKE_CONFIG_JSON)
    }

    @Test
    fun theRepositoryDataIsUsable() {
        assertEquals(emptyList<String>(), settings.problems(pin))
        assertEquals(emptyList<String>(), pin.problems())
    }

    @Test
    fun grammarWordsFollowTheWebRule() {
        // wakeGrammarWords() of wakeConfig.ts: wake phrases' words, [unk], distractors, yes, no; once, first seen.
        assertEquals(
            listOf("lotes", "lótus", "peça", "ao", "pede", "pro", UNK, "sim", "pode", "confirmo", "não"),
            settings.grammarWords(),
        )
        assertEquals(settings.wakePhrases + UNK, settings.wakeGrammar())
        assertEquals(listOf("sim", "pode", "confirmo", "não", UNK), settings.confirmGrammar())
        assertEquals("[\"lotes\",\"[unk]\"]", WordCheck.grammarJson(listOf("lotes", UNK)))
    }

    @Test
    fun theSpokenWakeWordIsNeverAGrammarWord() {
        val broken = settings.copy(wakePhrases = listOf("lótis", "lotes"))
        assertTrue(broken.problems(pin).any { it.contains("lótis") })
        assertTrue(settings.copy(garbageWord = "").problems(pin).isNotEmpty())
        assertTrue(settings.copy(wakePhrases = listOf("Lotes")).problems(pin).isNotEmpty())
        assertTrue(settings.copy(sampleRateHz = 8000).problems(pin).isNotEmpty())
        assertTrue(settings.copy(defaultLimitHours = 3).problems(pin).isNotEmpty())
    }

    @Test
    fun theServedPathAndTheDownloadUrlFollowThePin() {
        assertEquals("models/wake/vosk-model-small-pt-0.3-6e1ce909032e.zip", pin.servedPath())
        assertEquals("model-6e1ce909032e", pin.installFolder())
        assertEquals(
            "https://lotties.app/models/wake/vosk-model-small-pt-0.3-6e1ce909032e.zip",
            pin.downloadUrl("https://lotties.app"),
        )
        assertEquals(
            "https://example.test:8443/models/wake/vosk-model-small-pt-0.3-6e1ce909032e.zip",
            pin.downloadUrl("https://example.test:8443/"),
        )
        listOf(
            "http://lotties.app",
            "https://lotties.app/other",
            "https://user@lotties.app",
            "https://lotties.app?x=1",
            "file:///sdcard/model.zip",
            "",
            "not a url",
        ).forEach { assertNull(it, pin.downloadUrl(it)) }
        assertNull(pin.copy(sha256 = null).downloadUrl("https://lotties.app"))
    }

    @Test
    fun aCommandGrammarIsCheckedLikeTheWakeData() {
        val good = CommandGrammar(1, pin.name, "pt-BR", listOf("marque uma mamadeira", "fralda de xixi", UNK))
        assertEquals(emptyList<String>(), good.problems(pin))
        assertEquals(listOf("marque", "uma", "mamadeira", "fralda", "de", "xixi", UNK), good.words())
        assertTrue(good.copy(phrases = listOf("fralda")).problems(pin).isNotEmpty())
        assertTrue(good.copy(model = "other").problems(pin).isNotEmpty())
        assertTrue(good.copy(phrases = listOf("Fralda", UNK)).problems(pin).isNotEmpty())
        assertNull(CommandGrammar.from(null))
        assertNull(CommandGrammar.from(JSONObject.NULL))
        val parsed = CommandGrammar.from(
            JSONObject("""{"version":1,"model":"${pin.name}","language":"pt-BR","phrases":["fralda","[unk]"]}"""),
        )
        assertEquals(listOf("fralda", UNK), parsed?.phrases)
    }

    @Test
    fun aMissingOrUncheckableWordFailsClosed() {
        val known = setOf("lotes", UNK)
        assertEquals(listOf("lótus"), WordCheck.missing(listOf("lotes", "lótus", UNK, "lotes")) { if (it in known) 1 else -1 })
        assertEquals(listOf("lotes"), WordCheck.missing(listOf("lotes")) { throw UnsatisfiedLinkError("no symbol") })
        assertEquals(emptyList<String>(), WordCheck.missing(listOf("lotes")) { 7 })
    }
}
