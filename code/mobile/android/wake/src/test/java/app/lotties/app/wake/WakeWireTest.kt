package app.lotties.app.wake

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test

/** The JSON of the plugin contract, against the field lists of code/web/src/platform/wakeWordTypes.ts. */
class WakeWireTest {
    private val settings = Fixtures.settings
    private val ref = SessionRef("s-1", "acct-key-0001")

    private fun refused(json: String) {
        try {
            WakeWire.startOptions(JSONObject(json), settings)
            fail("accepted $json")
        } catch (expected: IllegalArgumentException) {
            // refused
        }
    }

    @Test
    fun readsTheStartOptions() {
        val options = WakeWire.startOptions(
            JSONObject(
                """{"locale":"pt-BR","accountKey":"acct-key-0001","limitHours":null,"night":true,"listenOnly":false,
                   "commandEngine":"auto","commandGrammar":null}""",
            ),
            settings,
        )
        assertEquals(StartOptions("pt-BR", "acct-key-0001", null, true, false, "auto", null), options)
        val withGrammar = WakeWire.startOptions(
            JSONObject(
                """{"locale":"pt-BR","accountKey":"acct-key-0001","limitHours":8,"commandEngine":"vosk",
                   "commandGrammar":{"version":1,"model":"vosk-model-small-pt-0.3","language":"pt-BR","phrases":["fralda","[unk]"]}}""",
            ),
            settings,
        )
        assertEquals(8, withGrammar.limitHours)
        assertEquals(listOf("fralda", UNK), withGrammar.commandGrammar?.phrases)
        refused("""{"locale":"en-US","accountKey":"acct-key-0001","limitHours":12}""")
        refused("""{"locale":"pt-BR","accountKey":"acct-key-0001","limitHours":12,"commandEngine":"cloud"}""")
        refused("""{"locale":"pt-BR","accountKey":"acct-key-0001","limitHours":"twelve"}""")
        refused("""{"locale":"pt-BR","accountKey":"acct-key-0001","limitHours":12,"commandGrammar":{"version":1}}""")
        refused("""{"accountKey":"acct-key-0001","limitHours":12}""")
        // The account key is opaque: never missing, an address or a name.
        refused("""{"locale":"pt-BR","limitHours":12}""")
        refused("""{"locale":"pt-BR","accountKey":"mae@example.com","limitHours":12}""")
        refused("""{"locale":"pt-BR","accountKey":"short","limitHours":12}""")
        refused("""{"locale":"pt-BR","accountKey":"Maria Souza","limitHours":12}""")
    }

    @Test
    fun readsEveryAnswerKindAndNothingElse() {
        assertEquals(PageAnswer.Logged("a", "ok"), WakeWire.answer(JSONObject("""{"id":"a","kind":"logged","speech":"ok"}""")))
        assertEquals(PageAnswer.Info("a", "às 3"), WakeWire.answer(JSONObject("""{"id":"a","kind":"info","speech":"às 3"}""")))
        assertEquals(PageAnswer.Refused("a", "não"), WakeWire.answer(JSONObject("""{"id":"a","kind":"refused","speech":"não"}""")))
        assertEquals(PageAnswer.Ignored("a"), WakeWire.answer(JSONObject("""{"id":"a","kind":"ignored"}""")))
        assertEquals(PageAnswer.Ask("a", "Confirma?", "t"), WakeWire.answer(JSONObject("""{"id":"a","kind":"ask","speech":"Confirma?","token":"t"}""")))
        assertEquals(
            PageAnswer.Control("a", ControlKind.STOP, "Parei"),
            WakeWire.answer(JSONObject("""{"id":"a","kind":"control","control":"stop","speech":"Parei"}""")),
        )
        assertNull(WakeWire.answer(JSONObject("""{"id":"a","kind":"ask","speech":"no token"}""")))
        assertNull(WakeWire.answer(JSONObject("""{"id":"a","kind":"control","control":"delete"}""")))
        assertNull(WakeWire.answer(JSONObject("""{"id":"a","kind":"write"}""")))
        assertNull(WakeWire.answer(JSONObject("""{"kind":"logged","speech":"x"}""")))
    }

    @Test
    fun anUtteranceHasExactlyTheContractsFields() {
        val utterance = Utterance(
            id = "u1",
            heard = Heard(listOf("fralda de xixi", "fralda de chichi"), listOf(0.91, null), CommandEngine.SYSTEM, AudioPath.OWN_MIC),
            wake = WakeHit("lotes", 0.93, 1.2),
            paused = true,
            noisy = false,
            listenOnly = false,
        )
        val json = WakeWire.utterance(utterance, spokenAt = 1_700_000_000_000, answerBy = 1_700_000_003_000, session = ref)
        assertEquals(
            setOf(
                "id", "sessionId", "accountKey", "spokenAt", "answerBy", "alternatives", "confidences", "engine",
                "audioPath", "wake", "paused", "noisy", "listenOnly",
            ),
            json.keyNames(),
        )
        assertEquals("s-1", json.getString("sessionId"))
        assertEquals("acct-key-0001", json.getString("accountKey"))
        assertEquals("own_mic", json.getString("audioPath"))
        assertEquals(JSONObject.NULL, json.getJSONArray("confidences").get(1))
        assertEquals(setOf("phrase", "confidence"), json.getJSONObject("wake").keyNames())
    }

    @Test
    fun aStatusHasExactlyTheContractsFields() {
        val json = WakeWire.status(
            Phase.PAUSED,
            PauseReason.CALL.wire,
            1,
            2,
            null,
            false,
            true,
            CommandEngine.VOSK,
            true,
            listOf("lotes"),
            ModelStatus("ready", null, 10, 10),
            "tones_only",
            ref,
        )
        assertEquals(
            setOf(
                "available", "sessionId", "accountKey", "phase", "reason", "since", "sessionEndsAt", "pausedUntil",
                "listenOnly", "night", "commandEngine", "noisy", "missingWords", "model", "speech",
            ),
            json.keyNames(),
        )
        assertEquals(setOf("state", "problem", "receivedBytes", "totalBytes"), json.getJSONObject("model").keyNames())
        assertEquals(
            setOf("id", "sessionId", "accountKey", "token", "answer", "answerBy"),
            WakeWire.confirmation("u1", "t", ConfirmAnswer.YES, 5, ref).keyNames(),
        )
    }

    @Test
    fun claimsAndAnswersNameTheirSessionAndAccount() {
        assertEquals(ref, WakeWire.ref(JSONObject("""{"id":"u1","sessionId":"s-1","accountKey":"acct-key-0001"}""")))
        assertNull(WakeWire.ref(JSONObject("""{"id":"u1","sessionId":"s-1"}""")))
        assertNull(WakeWire.ref(JSONObject("""{"id":"u1","accountKey":"acct-key-0001"}""")))
    }

    @Test
    fun onlyThePagesOwnStopReasonsComeFromThePage() {
        assertEquals(
            setOf("user", "signed_out", "account_switch", "consent_required", "role_cannot_log", "opted_out"),
            StopReason.FROM_PAGE.map(StopReason::wire).toSet(),
        )
        assertNull(StopReason.fromWire("limit")?.takeIf { it in StopReason.FROM_PAGE })
    }
}
