package app.lotties.app.wake

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The wake data native reads: the real files of code/web/src/handsFree named by wakeLanguages.json (the unit-test task
 * runs in the module directory), and the copies compiled into BuildConfig.WAKE_DATA_JSON by wake/build.gradle.
 */
class WakeDataTest {
    private val index = JSONObject(Fixtures.handsFree("wakeLanguages.json"))
    private val settings = Fixtures.settings
    private val pin = ModelPin.parse(Fixtures.handsFree("wakeModel.json"))
    private val en = Fixtures.settingsEn
    private val enPin = ModelPin.parse(Fixtures.handsFree("wakeModel.en.json"))

    @Test
    fun buildConfigHoldsEveryLanguageOfTheIndex() {
        val compiled = JSONObject(BuildConfig.WAKE_DATA_JSON)
        assertEquals(index.keyNames(), compiled.keyNames())
        assertEquals(setOf("pt-BR", "en"), compiled.keyNames())
        assertEquals(WAKE_LANGUAGES.toSet(), compiled.keyNames())
        for (language in index.keyNames()) {
            val files = index.getJSONObject(language)
            val entry = compiled.getJSONObject(language)
            assertEquals(JSONObject(Fixtures.handsFree(files.getString("config"))).toString(), entry.getJSONObject("config").toString())
            assertEquals(JSONObject(Fixtures.handsFree(files.getString("model"))).toString(), entry.getJSONObject("model").toString())
        }
    }

    @Test
    fun everyLanguageOfTheBuildIsUsable() {
        val languages = Fixtures.languages
        assertEquals(setOf("pt-BR", "en"), languages.keys)
        languages.forEach { (language, data) ->
            assertEquals(language, data.language)
            assertEquals(language, data.settings.language)
            assertEquals(emptyList<String>(), data.problems())
        }
        assertEquals(settings, languages.getValue("pt-BR").settings)
        assertEquals(en, languages.getValue("en").settings)
        // Two pins, two install folders: both models may be on the phone at once.
        assertEquals(2, WakeLanguages.pins(languages).mapNotNull(ModelPin::installFolder).toSet().size)
        // A config filed under another language is not usable.
        assertTrue(WakeLanguageData("en", settings, pin).problems().isNotEmpty())
        assertTrue(settings.copy(language = "pt-PT").problems(pin).isNotEmpty())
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
        // English: four wake phrases, [unk] and 17 distractors; the yes/no grammar carries the distractors too.
        assertEquals(listOf("lottie", "lot ease", "hey lottie", "ask lottie"), en.wakePhrases)
        assertEquals(en.wakePhrases + UNK + en.distractors, en.wakeGrammar())
        assertEquals(17, en.distractors.size)
        assertEquals(listOf("yes", "yeah", "confirm", "no", "nope", UNK) + en.distractors, en.confirmGrammar())
        assertTrue(en.grammarWords().containsAll(listOf("lottie", "lot", "ease", "hey", "ask", UNK, "yes", "nope")))
        assertFalse("the spoken word is not in the model", "lotties" in en.grammarWords())
    }

    @Test
    fun theSpokenWakeWordIsNeverAGrammarWord() {
        val broken = settings.copy(wakePhrases = listOf("lótis", "lotes"))
        assertTrue(broken.problems(pin).any { it.contains("lótis") })
        assertTrue(en.copy(wakePhrases = listOf("lotties")).problems(enPin).any { it.contains("lotties") })
        assertTrue(settings.copy(garbageWord = "").problems(pin).isNotEmpty())
        assertTrue(settings.copy(wakePhrases = listOf("Lotes")).problems(pin).isNotEmpty())
        assertTrue(settings.copy(sampleRateHz = 8000).problems(pin).isNotEmpty())
        assertTrue(settings.copy(defaultLimitHours = 3).problems(pin).isNotEmpty())
        assertTrue(settings.copy(recognizedSpellings = emptyList()).problems(pin).isNotEmpty())
    }

    @Test
    fun thePhraseRuleIsPerLanguage() {
        // English allows one inner apostrophe (the model writes possessives so), pt-BR does not; English has no accents.
        assertEquals(emptyList<String>(), en.copy(distractors = en.distractors + "lottie's mom").problems(enPin))
        assertTrue(settings.copy(distractors = listOf("lote's")).problems(pin).isNotEmpty())
        assertTrue(en.copy(distractors = listOf("lótus")).problems(enPin).isNotEmpty())
        assertTrue(en.copy(distractors = listOf("'lot")).problems(enPin).isNotEmpty())
    }

    @Test
    fun theServedPathAndTheDownloadUrlFollowThePin() {
        assertEquals("models/wake/vosk-model-small-pt-0.3-6e1ce909032e.zip", pin.servedPath())
        assertEquals("model-6e1ce909032e", pin.installFolder())
        assertEquals("models/wake/vosk-model-small-en-us-0.15-30f26242c4eb.zip", enPin.servedPath())
        assertEquals("model-30f26242c4eb", enPin.installFolder())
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
        assertEquals(emptyList<String>(), good.problems(pin, "pt-BR"))
        assertEquals(listOf("marque", "uma", "mamadeira", "fralda", "de", "xixi", UNK), good.words())
        assertTrue(good.copy(phrases = listOf("fralda")).problems(pin, "pt-BR").isNotEmpty())
        assertTrue(good.copy(model = "other").problems(pin, "pt-BR").isNotEmpty())
        assertTrue(good.copy(phrases = listOf("Fralda", UNK)).problems(pin, "pt-BR").isNotEmpty())
        // The grammar must be the session's language and that language's pin.
        assertTrue(good.problems(pin, "en").isNotEmpty())
        assertTrue(good.problems(enPin, "pt-BR").isNotEmpty())
        assertNull(CommandGrammar.from(null))
        assertNull(CommandGrammar.from(JSONObject.NULL))
        val parsed = CommandGrammar.from(
            JSONObject("""{"version":1,"model":"${pin.name}","language":"pt-BR","phrases":["fralda","[unk]"]}"""),
        )
        assertEquals(listOf("fralda", UNK), parsed?.phrases)
    }

    @Test
    fun theRepositoryCommandGrammarsAreAcceptedForTheirOwnLanguageOnly() {
        val pt = requireNotNull(CommandGrammar.from(JSONObject(Fixtures.handsFree("commandGrammar.json"))))
        val english = requireNotNull(CommandGrammar.from(JSONObject(Fixtures.handsFree("commandGrammar.en.json"))))
        assertEquals(emptyList<String>(), pt.problems(pin, "pt-BR"))
        assertEquals(emptyList<String>(), english.problems(enPin, "en"))
        assertTrue(english.problems(enPin, "pt-BR").isNotEmpty())
        assertTrue(english.problems(pin, "en").isNotEmpty())
        assertTrue(pt.problems(pin, "en").isNotEmpty())
    }

    private fun extraOf(json: String, base: List<String> = listOf("fralda", UNK)) =
        GrammarExtra.from(JSONObject(json), "pt-BR", base)

    @Test
    fun theExtraPhrasesAreReadOnlyWhenWellFormed() {
        assertEquals(GrammarExtra(7, listOf("trocou a fralda", "nanou")), extraOf("""{"phrasesVersion":7,"phrases":["trocou a fralda","nanou"]}"""))
        assertNull(GrammarExtra.from(null, "pt-BR", listOf(UNK)))
        assertNull(GrammarExtra.from(JSONObject.NULL, "pt-BR", listOf(UNK)))
        listOf(
            """{"phrases":["nanou"]}""",
            """{"phrasesVersion":0,"phrases":["nanou"]}""",
            """{"phrasesVersion":-1,"phrases":["nanou"]}""",
            """{"phrasesVersion":1.5,"phrases":["nanou"]}""",
            """{"phrasesVersion":"1","phrases":["nanou"]}""",
            """{"phrasesVersion":4294967296,"phrases":["nanou"]}""",
            """{"phrasesVersion":1}""",
            """{"phrasesVersion":1,"phrases":[]}""",
            """{"phrasesVersion":1,"phrases":"nanou"}""",
            """{"phrasesVersion":1,"phrases":["nanou",3]}""",
            """{"phrasesVersion":1,"phrases":["nanou","nanou"]}""",
            """{"phrasesVersion":1,"phrases":["[unk]"]}""",
            // Already in the base grammar.
            """{"phrasesVersion":1,"phrases":["fralda"]}""",
            // Outside the phrase rule: upper case, double space, trailing space, punctuation, not NFC.
            """{"phrasesVersion":1,"phrases":["Nanou"]}""",
            """{"phrasesVersion":1,"phrases":["trocou  a fralda"]}""",
            """{"phrasesVersion":1,"phrases":["nanou "]}""",
            """{"phrasesVersion":1,"phrases":["nanou?"]}""",
            """{"phrasesVersion":1,"phrases":["mamou no pé"]}""",
        ).forEach { assertNull(it, extraOf(it)) }
        // English: its own rule (one inner apostrophe), and a pt-BR accent is not an English word.
        assertEquals(listOf("she's asleep"), GrammarExtra.from(JSONObject("""{"phrasesVersion":1,"phrases":["she's asleep"]}"""), "en", listOf(UNK))?.phrases)
        assertNull(GrammarExtra.from(JSONObject("""{"phrasesVersion":1,"phrases":["mamãe"]}"""), "en", listOf(UNK)))
        // Base plus extra at most MAX_PHRASES.
        val base = (1 until CommandGrammar.MAX_PHRASES).map { "f" + "a".repeat(it % 50 + 1) + "b".repeat(it / 50 + 1) } + UNK
        assertEquals(CommandGrammar.MAX_PHRASES, base.toSet().size)
        assertNull(extraOf("""{"phrasesVersion":1,"phrases":["nanou"]}""", base))
        assertEquals(listOf("nanou"), extraOf("""{"phrasesVersion":1,"phrases":["nanou"]}""", base.drop(1))?.phrases)
    }

    @Test
    fun anExtraPhraseWithAMissingWordIsDroppedWhileTheBaseStaysFailClosed() {
        val grammar = CommandGrammar(
            1, pin.name, "pt-BR", listOf("fralda de xixi", UNK),
            GrammarExtra(2, listOf("trocou a fralda", "nanou", "a bebê nanou", "xixi")),
        )
        // The base words are only the base grammar's: an extra word never makes the session fail.
        assertEquals(listOf("fralda", "de", "xixi", UNK), grammar.words())
        assertEquals(listOf("trocou", "a", "fralda", "nanou", "bebê", "xixi"), grammar.extraWords())
        assertEquals(emptyList<String>(), grammar.problems(pin, "pt-BR"))
        val known = setOf("trocou", "a", "fralda", "xixi")
        val missing = WordCheck.missing(grammar.extraWords()) { if (it in known) 1 else -1 }
        assertEquals(listOf("nanou", "bebê"), missing)
        assertEquals(ExtraKept(listOf("trocou a fralda", "xixi"), 2), grammar.keepExtra(missing))
        assertEquals(ExtraKept(grammar.extra!!.phrases, 0), grammar.keepExtra(emptyList()))
        // Nothing checkable (VoskEngine.missingWords returns every word): every extra is dropped, none is used.
        assertEquals(ExtraKept(emptyList(), 4), grammar.keepExtra(grammar.extraWords()))
        // No extra: nothing kept, nothing dropped.
        assertEquals(ExtraKept(emptyList(), 0), grammar.copy(extra = null).keepExtra(listOf("nanou")))
        assertEquals(emptyList<String>(), grammar.copy(extra = null).extraWords())
    }

    @Test
    fun aMissingOrUncheckableWordFailsClosed() {
        val known = setOf("lotes", UNK)
        assertEquals(listOf("lótus"), WordCheck.missing(listOf("lotes", "lótus", UNK, "lotes")) { if (it in known) 1 else -1 })
        assertEquals(listOf("lotes"), WordCheck.missing(listOf("lotes")) { throw UnsatisfiedLinkError("no symbol") })
        assertEquals(emptyList<String>(), WordCheck.missing(listOf("lotes")) { 7 })
    }
}
