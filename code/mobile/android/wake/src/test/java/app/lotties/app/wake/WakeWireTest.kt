package app.lotties.app.wake

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The JSON of the plugin contract, against the field lists of code/web/src/platform/wakeWordTypes.ts. */
class WakeWireTest {
    private val languages = Fixtures.languages.keys
    private val ref = SessionRef("s-1", "acct-key-0001", "pt-BR")

    private fun refused(json: String) {
        try {
            WakeWire.startOptions(JSONObject(json), languages)
            fail("accepted $json")
        } catch (expected: IllegalArgumentException) {
            // refused
        }
    }

    @Test
    fun readsTheStartOptions() {
        val options = WakeWire.startOptions(
            JSONObject(
                """{"language":"pt-BR","locale":"pt-BR","accountKey":"acct-key-0001","limitHours":null,"night":true,
                   "listenOnly":false,"commandEngine":"auto","commandGrammar":null}""",
            ),
            languages,
        )
        assertEquals(StartOptions("pt-BR", "pt-BR", "acct-key-0001", null, true, false, "auto", null), options)
        val withGrammar = WakeWire.startOptions(
            JSONObject(
                """{"language":"pt-BR","locale":"pt_br","accountKey":"acct-key-0001","limitHours":8,"commandEngine":"vosk",
                   "commandGrammar":{"version":1,"model":"vosk-model-small-pt-0.3","language":"pt-BR","phrases":["fralda","[unk]"]}}""",
            ),
            languages,
        )
        assertEquals(8, withGrammar.limitHours)
        assertEquals("pt-BR", withGrammar.locale)
        assertEquals(listOf("fralda", UNK), withGrammar.commandGrammar?.phrases)
        // English: the language picks the data, the locale (with a region) the recogniser and the voice.
        val english = WakeWire.startOptions(
            JSONObject("""{"language":"en","locale":"en-gb","accountKey":"acct-key-0001","limitHours":12}"""),
            languages,
        )
        assertEquals("en", english.language)
        assertEquals("en-GB", english.locale)
        refused("""{"language":"en","locale":"en","accountKey":"acct-key-0001","limitHours":12}""")
        refused("""{"language":"en","locale":"pt-BR","accountKey":"acct-key-0001","limitHours":12}""")
        refused("""{"language":"pt-BR","locale":"en-US","accountKey":"acct-key-0001","limitHours":12}""")
        refused("""{"language":"pt-BR","locale":"pt-PT","accountKey":"acct-key-0001","limitHours":12}""")
        refused("""{"language":"es","locale":"es-ES","accountKey":"acct-key-0001","limitHours":12}""")
        refused("""{"locale":"pt-BR","accountKey":"acct-key-0001","limitHours":12}""")
        refused("""{"language":"pt-BR","accountKey":"acct-key-0001","limitHours":12}""")
        refused("""{"language":"pt-BR","locale":"pt-BR","accountKey":"acct-key-0001","limitHours":12,"commandEngine":"cloud"}""")
        refused("""{"language":"pt-BR","locale":"pt-BR","accountKey":"acct-key-0001","limitHours":"twelve"}""")
        refused("""{"language":"pt-BR","locale":"pt-BR","accountKey":"acct-key-0001","limitHours":12,"commandGrammar":{"version":1}}""")
        // The account key is opaque: never missing, an address or a name.
        refused("""{"language":"pt-BR","locale":"pt-BR","limitHours":12}""")
        refused("""{"language":"pt-BR","locale":"pt-BR","accountKey":"mae@example.com","limitHours":12}""")
        refused("""{"language":"pt-BR","locale":"pt-BR","accountKey":"short","limitHours":12}""")
        refused("""{"language":"pt-BR","locale":"pt-BR","accountKey":"Maria Souza","limitHours":12}""")
    }

    @Test
    fun aModelCallNamesAKnownLanguage() {
        assertEquals("en", WakeWire.language(JSONObject("""{"language":"en"}"""), languages, required = true))
        assertNull(WakeWire.language(JSONObject("{}"), languages, required = false))
        assertNull(WakeWire.language(JSONObject("""{"language":null}"""), languages, required = false))
        listOf("""{"language":"es"}""", "{}").forEach { json ->
            try {
                WakeWire.language(JSONObject(json), languages, required = true)
                fail("accepted $json")
            } catch (expected: IllegalArgumentException) {
                // refused
            }
        }
        val progress = WakeWire.modelProgress("en", ModelStatus("downloading", null, 5, 10))
        assertEquals(setOf("language", "state", "problem", "receivedBytes", "totalBytes"), progress.keyNames())
        assertEquals("en", progress.getString("language"))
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
                "id", "sessionId", "accountKey", "language", "spokenAt", "answerBy", "alternatives", "confidences",
                "engine", "audioPath", "wake", "paused", "noisy", "listenOnly",
            ),
            json.keyNames(),
        )
        assertEquals("s-1", json.getString("sessionId"))
        assertEquals("acct-key-0001", json.getString("accountKey"))
        assertEquals("pt-BR", json.getString("language"))
        assertEquals("own_mic", json.getString("audioPath"))
        assertEquals(JSONObject.NULL, json.getJSONArray("confidences").get(1))
        assertEquals(setOf("phrase", "confidence", "partial"), json.getJSONObject("wake").keyNames())
        assertFalse(json.getJSONObject("wake").getBoolean("partial"))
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
            mapOf("pt-BR" to ModelStatus("ready", null, 10, 10), "en" to ModelStatus("absent", null, 0, 20)),
            "tones_only",
            ref,
        )
        assertEquals(
            setOf(
                "available", "sessionId", "accountKey", "language", "phase", "reason", "since", "sessionEndsAt",
                "pausedUntil", "listenOnly", "night", "commandEngine", "noisy", "missingWords", "models", "speech",
                "lastWake", "meters",
            ),
            json.keyNames(),
        )
        assertEquals(JSONObject.NULL, json.get("lastWake"))
        assertEquals(JSONObject.NULL, json.get("meters"))
        assertEquals("pt-BR", json.getString("language"))
        assertEquals(setOf("pt-BR", "en"), json.getJSONObject("models").keyNames())
        assertEquals(
            setOf("state", "problem", "receivedBytes", "totalBytes"),
            json.getJSONObject("models").getJSONObject("en").keyNames(),
        )
        assertEquals(
            setOf("id", "sessionId", "accountKey", "language", "token", "answer", "answerBy"),
            WakeWire.confirmation("u1", "t", ConfirmAnswer.YES, 5, ref).keyNames(),
        )
        // A start that never became a session: its account and language, no session id.
        val start = WakeWire.status(
            Phase.STOPPED, "signed_out", 1, null, null, false, false, null, false, emptyList(), emptyMap(), "unknown",
            SessionRef("", "acct-key-0001", "en"),
        )
        assertEquals(JSONObject.NULL, start.get("sessionId"))
        assertEquals("acct-key-0001", start.getString("accountKey"))
        assertEquals("en", start.getString("language"))
        val off = WakeWire.status(Phase.OFF, null, null, null, null, false, false, null, false, emptyList(), emptyMap(), "unknown")
        assertEquals(JSONObject.NULL, off.get("accountKey"))
        assertEquals(JSONObject.NULL, off.get("language"))
    }

    @Test
    fun aStatusCarriesTheLastWakeAndTheMetersWithoutSpeech() {
        val json = WakeWire.status(
            Phase.LISTENING, null, 1, null, null, true, false, CommandEngine.SYSTEM, false, emptyList(), emptyMap(),
            "unknown", ref,
            lastWake = WakeMoment(WakeHit("lotes", 0.88, 1.2, partial = true), 1_700_000_000_000, null),
            meters = Meters(cpuMs = 12_345, batteryPercent = 81, charging = false, rejectedWakes = 3),
        )
        val wake = json.getJSONObject("lastWake")
        assertEquals(setOf("phrase", "confidence", "partial", "at", "screenLocked"), wake.keyNames())
        assertEquals("lotes", wake.getString("phrase"))
        assertTrue(wake.getBoolean("partial"))
        assertEquals(1_700_000_000_000, wake.getLong("at"))
        assertEquals(JSONObject.NULL, wake.get("screenLocked"))
        val meters = json.getJSONObject("meters")
        assertEquals(setOf("cpuMs", "batteryPercent", "charging", "rejectedWakes"), meters.keyNames())
        assertEquals(12_345, meters.getLong("cpuMs"))
        assertEquals(81, meters.getInt("batteryPercent"))
        assertFalse(meters.getBoolean("charging"))
        assertEquals(3, meters.getInt("rejectedWakes"))
        val unknown = WakeWire.status(
            Phase.LISTENING, null, 1, null, null, true, false, null, false, emptyList(), emptyMap(), "unknown", ref,
            meters = Meters(cpuMs = 1, batteryPercent = null, charging = null, rejectedWakes = null),
        ).getJSONObject("meters")
        assertEquals(JSONObject.NULL, unknown.get("batteryPercent"))
        assertEquals(JSONObject.NULL, unknown.get("charging"))
        assertEquals(JSONObject.NULL, unknown.get("rejectedWakes"))
    }

    @Test
    fun theExtraDroppedCountIsSentOnlyWhenKnown() {
        val none = WakeWire.status(Phase.LISTENING, null, 1, null, null, false, false, null, false, emptyList(), emptyMap(), "unknown", ref)
        assertFalse(none.has("extraDropped"))
        val zero = WakeWire.status(
            Phase.LISTENING, null, 1, null, null, false, false, CommandEngine.VOSK, false, emptyList(), emptyMap(), "unknown", ref,
            extraDropped = 0,
        )
        assertEquals(0, zero.getInt("extraDropped"))
        val two = WakeWire.status(
            Phase.LISTENING, null, 1, null, null, false, false, CommandEngine.VOSK, false, emptyList(), emptyMap(), "unknown", ref,
            extraDropped = 2,
        )
        assertEquals(2, two.getInt("extraDropped"))
    }

    @Test
    fun startOptionsReadTheExtraPhrasesAndIgnoreABadOne() {
        fun start(extra: String) =
            WakeWire.startOptions(
                JSONObject(
                    """{"language":"pt-BR","locale":"pt-BR","accountKey":"acct-key-0001","limitHours":8,"commandEngine":"vosk",
                       "commandGrammar":{"version":1,"model":"vosk-model-small-pt-0.3","language":"pt-BR",
                       "phrases":["fralda","[unk]"]$extra}}""",
                ),
                languages,
            ).commandGrammar
        val good = start(""","extra":{"phrasesVersion":3,"phrases":["trocou a fralda","nanou"]}""")
        assertEquals(GrammarExtra(3, listOf("trocou a fralda", "nanou")), good?.extra)
        // A malformed extra never refuses the start: the base grammar is used without it.
        val bad = start(""","extra":{"phrasesVersion":0,"phrases":["nanou"]}""")
        assertEquals(listOf("fralda", UNK), bad?.phrases)
        assertNull(bad?.extra)
        assertNull(start(""","extra":"nanou"""")?.extra)
        assertNull(start("")?.extra)
    }

    @Test
    fun claimsAndAnswersNameTheirSessionAndAccount() {
        val read = WakeWire.ref(JSONObject("""{"id":"u1","sessionId":"s-1","accountKey":"acct-key-0001"}"""))
        assertTrue(ref.matches(read))
        assertFalse(ref.matches(SessionRef("s-1", "acct-key-0002")))
        assertFalse(ref.matches(SessionRef("s-2", "acct-key-0001")))
        assertFalse(ref.matches(null))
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
