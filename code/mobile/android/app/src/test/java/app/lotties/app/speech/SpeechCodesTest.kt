package app.lotties.app.speech

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechCodesTest {

    @Test
    fun languageTagsMatchWhateverTheSeparatorAndCase() {
        assertTrue(SpeechCodes.sameLanguage("pt-BR", "pt_BR"))
        assertTrue(SpeechCodes.sameLanguage(" PT-br ", "pt-BR"))
        assertFalse(SpeechCodes.sameLanguage("pt-PT", "pt-BR"))
        assertFalse(SpeechCodes.sameLanguage("pt", "pt-BR"))
    }

    @Test
    fun englishFallsBackToAnInstalledEnglishVariantInOrder() {
        val installed = listOf("pt-BR", "en-GB", "en-US", "en-IN")
        // Exact first.
        assertEquals("en-IN", SpeechCodes.resolveLanguage("en-IN", "GB", installed, emptyList(), emptyList()).tag)
        // Then the device's region, then en-US, then en-GB, then any English.
        assertEquals("en-GB", SpeechCodes.resolveLanguage("en-AU", "GB", installed, emptyList(), emptyList()).tag)
        assertEquals("en-US", SpeechCodes.resolveLanguage("en-AU", "AU", installed, emptyList(), emptyList()).tag)
        assertEquals("en-GB", SpeechCodes.resolveLanguage("en-AU", null, listOf("en-GB", "en-IN"), emptyList(), emptyList()).tag)
        assertEquals("en-IN", SpeechCodes.resolveLanguage("en", "BR", listOf("pt-BR", "en-IN"), emptyList(), emptyList()).tag)
        val resolved = SpeechCodes.resolveLanguage("en-AU", "AU", installed, emptyList(), emptyList())
        assertEquals(LanguageSupport(installed = true, pending = false, downloadable = false), resolved.support)
    }

    @Test
    fun anInstalledVariantWinsOverAPendingOrDownloadableExactTag() {
        val resolved = SpeechCodes.resolveLanguage("en-AU", "AU", listOf("en-US"), listOf("en-AU"), listOf("en-AU"))
        assertEquals("en-US", resolved.tag)
        val pending = SpeechCodes.resolveLanguage("en-AU", "AU", emptyList(), listOf("en-GB"), listOf("en-AU", "en-GB"))
        assertEquals(ResolvedLanguage("en-GB", LanguageSupport(installed = false, pending = true, downloadable = true)), pending)
        val downloadable = SpeechCodes.resolveLanguage("en-AU", "AU", emptyList(), emptyList(), listOf("en-US", "en-AU"))
        assertEquals("en-AU", downloadable.tag)
    }

    @Test
    fun neverResolvesAcrossLanguagesNorPortugueseVariants() {
        // pt-PT never replaces pt-BR, and no other language replaces English.
        val portuguese = SpeechCodes.resolveLanguage("pt-BR", "BR", listOf("pt-PT", "en-US"), emptyList(), listOf("pt-PT"))
        assertEquals(ResolvedLanguage("pt-BR", LanguageSupport(installed = false, pending = false, downloadable = false)), portuguese)
        val english = SpeechCodes.resolveLanguage("en-US", "US", listOf("pt-BR", "es-US"), emptyList(), emptyList())
        assertEquals("en-US", english.tag)
        assertFalse(english.support.installed)
        assertEquals(emptyList<String>(), SpeechCodes.candidates("pt-BR", "BR", listOf("pt", "pt-PT")))
        assertEquals(listOf("pt_BR"), SpeechCodes.candidates("pt-BR", "BR", listOf("pt_BR", "pt-PT")))
    }

    @Test
    fun languageSupportReadsTheThreeLists() {
        assertEquals(
            LanguageSupport(installed = true, pending = false, downloadable = false),
            SpeechCodes.languageSupport("pt-BR", listOf("en-US", "pt_BR"), emptyList(), emptyList()),
        )
        assertEquals(
            LanguageSupport(installed = false, pending = true, downloadable = true),
            SpeechCodes.languageSupport("pt-BR", listOf("en-US"), listOf("pt-BR"), listOf("pt-BR", "es-ES")),
        )
        assertEquals(
            LanguageSupport(installed = false, pending = false, downloadable = false),
            SpeechCodes.languageSupport("pt-BR", emptyList(), emptyList(), emptyList()),
        )
    }

    @Test
    fun recognizerErrorsBecomeTheWebAppCodes() {
        // The documented values of android.speech.SpeechRecognizer.ERROR_*.
        assertEquals("network", SpeechCodes.errorCode(1))
        assertEquals("network", SpeechCodes.errorCode(2))
        assertEquals("audio", SpeechCodes.errorCode(3))
        assertEquals("recognizer_error", SpeechCodes.errorCode(4))
        assertEquals("recognizer_error", SpeechCodes.errorCode(5))
        assertEquals("speech_timeout", SpeechCodes.errorCode(6))
        assertEquals("no_match", SpeechCodes.errorCode(7))
        assertEquals("busy", SpeechCodes.errorCode(8))
        assertEquals("denied", SpeechCodes.errorCode(9))
        assertEquals("busy", SpeechCodes.errorCode(10))
        assertEquals("recognizer_error", SpeechCodes.errorCode(11))
        assertEquals("language_unavailable", SpeechCodes.errorCode(12))
        assertEquals("language_unavailable", SpeechCodes.errorCode(13))
        assertEquals("recognizer_error", SpeechCodes.errorCode(99))
    }

    @Test
    fun listenLimitsAreClamped() {
        assertEquals(5, SpeechCodes.maxResults(null))
        assertEquals(1, SpeechCodes.maxResults(0))
        assertEquals(10, SpeechCodes.maxResults(50))
        assertEquals(15_000L, SpeechCodes.timeoutMs(null))
        assertEquals(3_000L, SpeechCodes.timeoutMs(10))
        assertEquals(60_000L, SpeechCodes.timeoutMs(600_000))
    }
}
