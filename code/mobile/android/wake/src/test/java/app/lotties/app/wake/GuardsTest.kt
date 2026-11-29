package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The echo guard of the "sim" stage, who heard stage 2, and the voice choice (design 51 sections 3.6, 3.7, 4.2). */
class GuardsTest {
    private val confirmWords = listOf("sim", "pode", "confirmo", "não")

    @Test
    fun aWirelessOutputGetsALongerGuard() {
        assertEquals(EchoGuard.BASE_MS, EchoGuard.guardMs(wirelessOutput = false))
        assertEquals(EchoGuard.MAX_MS, EchoGuard.guardMs(wirelessOutput = true))
        assertTrue(EchoGuard.MAX_MS >= 1_000)
    }

    @Test
    fun aQuestionMustNotEndWithAWordTheStageListensFor() {
        assertTrue(EchoGuard.endsWithConfirmWord("Temperatura de 38 vírgula 5 graus. Confirma? Diga sim.", confirmWords))
        assertTrue(EchoGuard.endsWithConfirmWord("Pode? SIM!", confirmWords))
        assertTrue(EchoGuard.endsWithConfirmWord("Anoto, sim ou não", confirmWords))
        assertTrue(EchoGuard.endsWithConfirmWord("Confirmo… sim", confirmWords))
        assertFalse(EchoGuard.endsWithConfirmWord("Diga sim para anotar a temperatura de 38 vírgula 5 graus.", confirmWords))
        assertFalse(EchoGuard.endsWithConfirmWord("Confirma?", confirmWords))
        assertFalse(EchoGuard.endsWithConfirmWord("", confirmWords))
    }

    @Test
    fun theWindowDiscardsPlaybackAndTheGuardThenListens() {
        val window = ConfirmWindow(guardMs = 400, listenMs = 4_000)
        window.begin(nowMs = 10_000)
        // Our own sentence's tail (loud) inside the guard is never fed.
        assertEquals(ConfirmWindow.Step.DISCARD, window.frame(10_000, loud = true))
        assertEquals(ConfirmWindow.Step.DISCARD, window.frame(10_399, loud = true))
        assertFalse(window.isOpen)
        assertEquals(ConfirmWindow.Step.FEED, window.frame(10_400, loud = false))
        assertTrue(window.isOpen)
        assertFalse(window.loudAtOpen)
        assertEquals(ConfirmWindow.Step.FEED, window.frame(14_399, loud = true))
        assertEquals(ConfirmWindow.Step.END, window.frame(14_400, loud = false))
    }

    @Test
    fun aResultThatOverlapsTheGuardIsRejected() {
        val sim = HeardWord("sim", start = 12.02, end = 12.3, conf = 0.95)
        val crossing = ConfirmWindow(guardMs = 400, listenMs = 4_000).apply {
            begin(0)
            frame(400, loud = true) // speech still going on when the window opens: an echo, or a reply cut in half
        }
        assertTrue(crossing.loudAtOpen)
        assertFalse(crossing.accepts(listOf(sim), windowStartSeconds = 12.0))
        // The same speech starting clearly after the opening counts.
        assertTrue(crossing.accepts(listOf(sim.copy(start = 12.4)), windowStartSeconds = 12.0))
        val quiet = ConfirmWindow(guardMs = 400, listenMs = 4_000).apply {
            begin(0)
            frame(400, loud = false)
        }
        assertTrue(quiet.accepts(listOf(sim), windowStartSeconds = 12.0))
        assertTrue(crossing.accepts(emptyList(), windowStartSeconds = 12.0))
    }

    @Test
    fun stageTwoIsUsedOnlyWhenTheMicrophoneIsOursAgain() {
        assertEquals(AudioPathRule.Decision.OURS, AudioPathRule.decide(silencedDuring = false, silencedNow = false, heardSomething = true))
        assertEquals(AudioPathRule.Decision.OWN_MIC, AudioPathRule.decide(silencedDuring = true, silencedNow = false, heardSomething = true))
        // Still silenced at the end: another app holds the microphone and the recogniser read our silence.
        assertEquals(AudioPathRule.Decision.DEAF, AudioPathRule.decide(silencedDuring = true, silencedNow = true, heardSomething = true))
        assertEquals(AudioPathRule.Decision.NOTHING, AudioPathRule.decide(silencedDuring = true, silencedNow = true, heardSomething = false))
        assertEquals(AudioPathRule.Decision.NOTHING, AudioPathRule.decide(silencedDuring = false, silencedNow = false, heardSomething = false))
    }

    @Test
    fun onlyAnInstalledOfflineVoiceOfTheLocaleSpeaks() {
        val voices = listOf(
            VoiceInfo("pt-br-x-net", "pt", "BR", networkRequired = true, features = emptySet(), quality = 500),
            VoiceInfo("pt-br-x-cloud", "por", "BRA", networkRequired = false, features = setOf(VoiceChoice.FEATURE_NETWORK), quality = 500),
            VoiceInfo("pt-br-x-big", "pt", "BR", networkRequired = false, features = setOf(VoiceChoice.FEATURE_NOT_INSTALLED), quality = 400),
            VoiceInfo("pt-pt-x-local", "pt", "PT", networkRequired = false, features = emptySet(), quality = 400),
            VoiceInfo("pt-br-x-low", "pt", "BR", networkRequired = false, features = emptySet(), quality = 200),
            VoiceInfo("pt-br-x-local", "pt", "BR", networkRequired = false, features = setOf("embeddedTts"), quality = 300),
        )
        assertEquals("pt-br-x-local", VoiceChoice.pick(voices, "pt", "BR")?.name)
        assertNull(VoiceChoice.pick(voices.filter { it.networkRequired || it.features.isNotEmpty() && "embeddedTts" !in it.features }, "pt", "BR"))
        assertNull(VoiceChoice.pick(emptyList(), "pt", "BR"))
        // An engine that names pt-BR in ISO 639-2 / 3166 alpha-3 still counts; pt-PT never replaces pt-BR.
        val iso3 = VoiceInfo("pt-br-x-iso3", "por", "BRA", networkRequired = false, features = emptySet(), quality = 300)
        assertEquals("pt-br-x-iso3", VoiceChoice.pick(listOf(iso3), "pt", "BR")?.name)
        val portugal = voices.filter { it.country == "PT" }
        assertNull(VoiceChoice.pick(portugal, "pt", "BR", deviceRegion = "PT"))
    }

    @Test
    fun anEnglishSessionFallsBackToAnotherEnglishVoiceNeverAnotherLanguage() {
        fun voice(name: String, language: String, country: String, quality: Int = 300) =
            VoiceInfo(name, language, country, networkRequired = false, features = emptySet(), quality = quality)
        val voices = listOf(
            voice("en-us", "en", "US"),
            voice("en-au", "en", "AU", quality = 400),
            voice("en-gb-net", "en", "GB").copy(networkRequired = true),
            voice("pt-br", "pt", "BR", quality = 500),
        )
        // en-GB asked, no installed offline en-GB voice: the phone's region first, then US.
        assertEquals("en-au", VoiceChoice.pick(voices, "en", "GB", deviceRegion = "AU")?.name)
        assertEquals("en-us", VoiceChoice.pick(voices, "en", "GB", deviceRegion = "BR")?.name)
        assertEquals("en-us", VoiceChoice.pick(voices, "en", "US")?.name)
        // Only another language installed: tones only, never English text in a Portuguese voice.
        assertNull(VoiceChoice.pick(voices.filter { it.language == "pt" }, "en", "US", deviceRegion = "BR"))
        // And the other way round: a pt-BR session never speaks with an English voice.
        assertNull(VoiceChoice.pick(voices.filter { it.language == "en" }, "pt", "BR"))
        assertEquals("en-eng", VoiceChoice.pick(listOf(voice("en-eng", "eng", "USA")), "en", "US")?.name)
    }

    @Test
    fun aSentenceNamingTheWakeWordIsCaughtInBothLanguages() {
        val pt = Fixtures.settings
        val en = Fixtures.settingsEn
        listOf("Abra o Lotties.", "Peça ao LÓTIS", "o lótus", "pede pro lotes anotar", "lote").forEach {
            assertTrue(it, SelfWake.names(it, pt))
        }
        listOf("Não anotei.", "Abra o aplicativo.", "Mamadeira de 120 mililitros anotada", "").forEach {
            assertFalse(it, SelfWake.names(it, pt))
        }
        listOf("Open Lotties.", "Lottie's here", "ask lottie", "a LOT EASE", "lotty", "Lotus", "Lotties’ diaper").forEach {
            assertTrue(it, SelfWake.names(it, en))
        }
        listOf("I didn't log it.", "Please open the app.", "lots of milk", "a lot easier", "Bottle of 4 ounces logged.").forEach {
            assertFalse(it, SelfWake.names(it, en))
        }
    }
}
