package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The session's locale and the on-device recogniser language (design 51 sections 3.6 and 16.9), the rule of the app's
 * speech plugin (SpeechCodes.resolveLanguage): English regions stand in for each other, pt-BR is exact, never bare
 * `en`, never another primary language.
 */
class LanguageTagsTest {
    @Test
    fun aSessionLocaleMustBeATagOfItsLanguage() {
        assertEquals("pt-BR", LanguageTags.sessionLocale("pt-BR", "pt_br"))
        assertNull(LanguageTags.sessionLocale("pt-BR", "pt-PT"))
        assertNull(LanguageTags.sessionLocale("pt-BR", "pt"))
        assertNull(LanguageTags.sessionLocale("pt-BR", "en-US"))
        assertEquals("en-GB", LanguageTags.sessionLocale("en", "en-gb"))
        assertEquals("en-001", LanguageTags.sessionLocale("en", "en_001"))
        assertNull(LanguageTags.sessionLocale("en", "en"))
        assertNull(LanguageTags.sessionLocale("en", "pt-BR"))
        assertNull(LanguageTags.sessionLocale("en", "fr-CA"))
        assertNull(LanguageTags.sessionLocale("es", "es-ES"))
    }

    @Test
    fun theRecogniserFallsBackWithinEnglishOnly() {
        val installed = listOf("pt-BR", "en-US", "en-IN", "en")
        assertEquals("en-US", LanguageTags.resolveInstalled("en-GB", deviceRegion = "BR", installed = installed))
        assertEquals("en-IN", LanguageTags.resolveInstalled("en-GB", deviceRegion = "IN", installed = installed))
        assertEquals("en-IN", LanguageTags.resolveInstalled("en-AU", deviceRegion = null, installed = listOf("pt-BR", "en-IN", "en")))
        assertEquals("en-US", LanguageTags.resolveInstalled("en-us", deviceRegion = null, installed = installed))
        // Never bare "en" (Android 13+ matching refuses it), never Portuguese for English.
        assertNull(LanguageTags.resolveInstalled("en-US", deviceRegion = "US", installed = listOf("en", "pt-BR")))
        // pt-BR is exact: pt-PT never stands in.
        assertEquals("pt_BR", LanguageTags.resolveInstalled("pt-BR", deviceRegion = "BR", installed = listOf("pt_PT", "pt_BR")))
        assertNull(LanguageTags.resolveInstalled("pt-BR", deviceRegion = "BR", installed = listOf("pt-PT", "en-US")))
        assertEquals(listOf("en-GB", "en-US"), LanguageTags.candidates("en-GB", null, listOf("en-US", "en-GB")))
    }
}
