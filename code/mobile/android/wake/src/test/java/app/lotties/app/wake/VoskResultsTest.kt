package app.lotties.app.wake

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Vosk's JSON (shapes of vosk-api recognizer.cc) to wakes, yes/no and n-best texts (design 51 sections 2.2, 4.1). */
class VoskResultsTest {
    private val phrases = listOf("lotes", "lótus", "peça ao lotes", "pede pro lotes", "pede ao lotes")
    private val matcher = WakeMatcher(phrases)

    private fun word(text: String, start: Double, end: Double, conf: Double) =
        """{"conf": $conf, "end": $end, "start": $start, "word": "$text"}"""

    @Test
    fun readsPartialAndFinalWords() {
        val partial = """{"partial": "lotes marque", "partial_result": [${word("lotes", 0.3, 0.72, 0.95)}, ${word("marque", 0.8, 1.1, 0.6)}]}"""
        assertEquals(
            listOf(HeardWord("lotes", 0.3, 0.72, 0.95), HeardWord("marque", 0.8, 1.1, 0.6)),
            VoskResults.words(partial),
        )
        val final = """{"result": [${word("sim", 0.1, 0.4, 0.88)}], "text": "sim"}"""
        assertEquals(listOf(HeardWord("sim", 0.1, 0.4, 0.88)), VoskResults.words(final))
        assertEquals(emptyList<HeardWord>(), VoskResults.words("""{"partial": ""}"""))
        assertEquals(emptyList<HeardWord>(), VoskResults.words("not json"))
        assertEquals("sim", VoskResults.text(final))
    }

    @Test
    fun aWakeNeedsEveryWordAboveTheThreshold() {
        val words = listOf(HeardWord("lotes", 0.3, 0.7, 0.79))
        assertNull(matcher.find(words, 0.8))
        assertEquals(WakeHit("lotes", 0.79, 0.7), matcher.find(words, 0.7))
        val unsure = listOf(HeardWord("peça", 0.0, 0.3, 0.95), HeardWord("ao", 0.3, 0.4, 0.5), HeardWord("lotes", 0.4, 0.8, 0.95))
        // The long form fails on "ao"; the bare "lotes" still wakes.
        assertEquals(WakeHit("lotes", 0.95, 0.8), matcher.find(unsure, 0.8))
    }

    @Test
    fun aWakePhraseBelowTheThresholdIsARejectedCandidate() {
        val low = listOf(HeardWord("marque", 0.0, 0.3, 0.9), HeardWord("lotes", 0.3, 0.7, 0.62))
        assertTrue(matcher.rejected(low, 0.8))
        assertFalse(matcher.rejected(low, 0.6))
        assertFalse(matcher.rejected(listOf(HeardWord("lote", 0.0, 0.4, 0.99)), 0.8))
        assertFalse(matcher.rejected(emptyList(), 0.8))
    }

    @Test
    fun theLongestPhraseAndTheLatestEndWin() {
        val words = listOf(
            HeardWord("lótus", 0.0, 0.4, 0.9),
            HeardWord("[unk]", 0.4, 1.0, 0.5),
            HeardWord("peça", 1.0, 1.3, 0.92),
            HeardWord("ao", 1.3, 1.4, 0.9),
            HeardWord("lotes", 1.4, 1.8, 0.97),
        )
        assertEquals(WakeHit("peça ao lotes", 0.9, 1.8), matcher.find(words, 0.8))
        assertNull(matcher.find(listOf(HeardWord("lote", 0.0, 0.4, 0.99)), 0.5))
    }

    @Test
    fun aPartialWakeCountsWhenItHoldsTwiceInARow() {
        val debounce = WakeDebounce()
        val hit = WakeHit("lotes", 0.9, 0.72)
        assertNull(debounce.partial(hit))
        assertEquals(hit.copy(endSeconds = 0.75), debounce.partial(hit.copy(endSeconds = 0.75)))
        assertNull(debounce.partial(null))
        assertNull(debounce.partial(hit))
        assertNull(debounce.partial(hit.copy(endSeconds = 1.5)))
    }

    @Test
    fun theNBestTextsDropUnkAndRepeats() {
        val json = """{"alternatives": [
            {"text": "marque uma mamadeira de cento e vinte", "confidence": 312.5},
            {"text": "[unk] marque uma mamadeira de cento e vinte", "confidence": 300.1},
            {"text": "[unk]", "confidence": 12.0},
            {"text": "marque uma mamadeira de vinte", "confidence": 280.0}
        ]}"""
        assertEquals(
            listOf("marque uma mamadeira de cento e vinte", "marque uma mamadeira de vinte"),
            VoskResults.alternatives(json),
        )
        assertEquals(listOf("fralda de xixi"), VoskResults.alternatives("""{"text": "fralda de xixi"}"""))
        assertEquals(emptyList<String>(), VoskResults.alternatives("""{"alternatives": [{"text": "", "confidence": 1.0}]}"""))
    }

    @Test
    fun onlyAClearSureYesConfirms() {
        val yes = listOf("sim", "pode", "confirmo")
        val no = listOf("não")
        fun heard(vararg words: Pair<String, Double>) = words.map { (w, c) -> HeardWord(w, 0.0, 0.1, c) }
        assertEquals(ConfirmAnswer.YES, ConfirmRules.classify(heard("sim" to 0.9), yes, no))
        assertEquals(ConfirmAnswer.YES, ConfirmRules.classify(heard("sim" to 0.9, "pode" to 0.7), yes, no))
        assertEquals(ConfirmAnswer.NONE, ConfirmRules.classify(heard("sim" to 0.4), yes, no))
        assertEquals(ConfirmAnswer.NO, ConfirmRules.classify(heard("sim" to 0.9, "não" to 0.5), yes, no))
        assertEquals(ConfirmAnswer.NONE, ConfirmRules.classify(heard("sim" to 0.9, UNK to 0.8), yes, no))
        assertEquals(ConfirmAnswer.NONE, ConfirmRules.classify(emptyList(), yes, no))
        assertEquals(ConfirmAnswer.NO, ConfirmRules.classify(heard("não" to 0.9), yes, no))
    }
}
