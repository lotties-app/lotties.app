package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The service's own strings (res/values: English sessions; res/values-pt-rBR: pt-BR sessions; design 51 sections 4.2
 * and 15.9): the sentences the phone speaks never name the wake word, a wake phrase or a spelling of it (the phone would
 * wake itself), in either language; the notification names the wake word the person says in that language.
 */
class SpokenStringsTest {
    private fun strings(folder: String): Map<String, String> {
        val text = Fixtures.module("src/main/res/$folder/wake_strings.xml").readText()
        return Regex("""<string name="([a-z_]+)">(.*?)</string>""").findAll(text).associate { match ->
            match.groupValues[1] to match.groupValues[2].replace("\\'", "'").replace("\\\"", "\u0000").replace("\"", "").replace('\u0000', '"')
        }
    }

    private val english = strings("values")
    private val portuguese = strings("values-pt-rBR")

    @Test
    fun bothLanguagesHaveTheSameStrings() {
        assertEquals(english.keys, portuguese.keys)
        assertTrue(english.keys.containsAll(setOf("wake_say_page_timeout", "wake_say_not_confirmed", "wake_say_check_in_app")))
    }

    @Test
    fun theSpokenSentencesNeverNameTheWakeWord() {
        val spoken = { all: Map<String, String> -> all.filterKeys { it.startsWith("wake_say_") } }
        for ((name, sentence) in spoken(english) + spoken(portuguese).mapKeys { "pt:${it.key}" }) {
            // Checked against both languages' wake data: neither spotter may hear itself.
            assertFalse("$name: $sentence", SelfWake.names(sentence, Fixtures.settingsEn))
            assertFalse("$name: $sentence", SelfWake.names(sentence, Fixtures.settings))
            assertFalse("$name names the app: $sentence", sentence.contains("lotties", ignoreCase = true))
        }
    }

    @Test
    fun theNotificationNamesTheWakeWordOfItsLanguage() {
        assertTrue(english.getValue("wake_state_listening").contains("\"Lotties\""))
        assertFalse(english.values.any { it.contains("lótis") })
        assertTrue(portuguese.getValue("wake_state_listening").contains("lótis"))
    }
}
