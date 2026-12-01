import Foundation
import XCTest
@testable import LottiesWakeSpikeCore

/// What the guided test v2 keeps of an attempt: stage 2 with its words and alternatives, the yes/no reading and why,
/// the person's review, the verdict, the files' round trip, and the report.
final class GuidedV2RecordTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func at(_ seconds: Double) -> Date { t0.addingTimeInterval(seconds) }

    private func prompt(_ id: String, _ language: String = "pt-BR") throws -> V2Prompt {
        try XCTUnwrap(V2Script.prompts(language).first { $0.id == id })
    }

    private func words(_ pairs: (String, Double)..., start: Double) -> [HeardWord] {
        pairs.enumerated().map { item in
            let begin = start + Double(item.offset) * 0.4
            return HeardWord(word: item.element.0, start: begin, end: begin + 0.3, conf: item.element.1)
        }
    }

    /// Stage 2 of "fralda de xixi" as the engine builds it (recogniser clock at 10 s when stage 2 started).
    private func diaperCommand() -> V2Command {
        var recorder = CommandRecorder(
            diagnostics: CommandDiagnostics(
                endpointMode: .patient, replayMs: 120, wakeEndMs: 4_200, wakeFedMs: 4_300, recogniserClockStartMs: 10_000),
            keepText: true)
        recorder.partial(#"{"partial":"fralda"}"#, offsetMs: 400, source: .live)
        recorder.partial(#"{"partial":"fralda de"}"#, offsetMs: 600, source: .live)
        recorder.segment(#"{"text":""}"#, offsetMs: 300, source: .replay, end: .endpoint)
        recorder.segment(
            #"{"result":[{"conf":0.91,"end":10.55,"start":10.2,"word":"fralda"},{"conf":0.7,"end":10.7,"start":10.55,"word":"de"},{"conf":0.5,"end":11.0,"start":10.75,"word":"[unk]"},{"conf":0.88,"end":11.3,"start":11.0,"word":"xixi"}],"text":"fralda de [unk] xixi"}"#,
            offsetMs: 1_900, source: .live, end: .endpoint)
        let alternatives = VoskResults.alternatives(
            #"{"alternatives":[{"confidence":251.5,"text":"fralda de [unk] xixi"},{"confidence":240.5,"text":"fralda de xixi e cocô"},{"confidence":0,"text":""},{"confidence":201,"text":"fralda suja"},{"confidence":199,"text":"fralda molhada"}]}"#)
        return V2Command.make(
            reason: "final", durationMs: 2_400, text: "fralda de xixi", diagnostics: recorder.finish(audioMs: 2_000),
            alternatives: alternatives)
    }

    func testStageTwoKeepsTheDecidingWordsAndUpToThreeAlternatives() {
        let command = diaperCommand()
        XCTAssertEqual(command.text, "fralda de xixi")
        XCTAssertEqual(command.raw, "fralda de [unk] xixi")
        XCTAssertEqual(command.words.map(\.word), ["fralda", "de", "[unk]", "xixi"])
        XCTAssertEqual(command.words.first, V2Word(word: "fralda", startMs: 200, endMs: 550, conf: 0.91))
        XCTAssertEqual(command.conf, 0.7, "the lowest confidence, [unk] left out")
        XCTAssertEqual(command.alternatives.map(\.raw), ["fralda de [unk] xixi", "fralda de xixi e cocô", "fralda suja"])
        XCTAssertEqual(command.alternatives.first?.text, "fralda de xixi")
        XCTAssertEqual(command.alternatives.first?.score, 251.5)
        XCTAssertEqual(command.partials.map(\.text), ["fralda", "fralda de"])
        XCTAssertEqual(command.partials.first?.ms, 400)
        XCTAssertEqual(command.segments.count, 2)
        XCTAssertEqual(command.segments.first?.raw, "")
        XCTAssertEqual(command.segmentCount, 2)
        XCTAssertEqual(command.endpointMode, "patient")
        XCTAssertEqual(command.replayMs, 120)
        XCTAssertEqual(command.audioMs, 2_000)
        let empty = V2Command.make(reason: "interrupted", durationMs: 10, text: "", diagnostics: nil, alternatives: [])
        XCTAssertEqual(empty.words, [])
        XCTAssertNil(empty.conf)
        XCTAssertNil(empty.raw)
    }

    func testVoskAlternatives() {
        XCTAssertEqual(VoskResults.alternatives("not json"), [])
        XCTAssertEqual(VoskResults.alternatives(#"{"text":"sim"}"#), [])
        let list = VoskResults.alternatives(#"{"alternatives":[{"confidence":12.5,"text":"[unk] sim"}]}"#)
        XCTAssertEqual(list, [VoskAlternative(raw: "[unk] sim", score: 12.5)])
        XCTAssertEqual(list.first?.text, "sim")
    }

    func testTheYesNoReadingAndWhy() {
        let yes = ["sim", "pode", "confirmo"]
        let no = ["não"]
        func read(_ heard: [HeardWord], start: Double? = 10) -> V2ConfirmCheck.Reading {
            V2ConfirmCheck.read(heard, yes: yes, no: no, windowStartSeconds: start)
        }
        XCTAssertEqual(read([]), .init(answer: .nothing, raw: .nothing, why: "no_words"))
        XCTAssertEqual(read(words(("sim", 0.9), start: 10.5)), .init(answer: .yes, raw: .yes, why: "yes"))
        XCTAssertEqual(read(words(("sim", 0.9), start: 10.1)), .init(answer: .nothing, raw: .yes, why: "overlap"))
        XCTAssertEqual(read(words(("sim", 0.9), start: 10.1), start: nil).answer, .yes, "no opening known: no overlap rule")
        XCTAssertEqual(read(words(("não", 0.4), start: 10.5)), .init(answer: .no, raw: .no, why: "no_word"))
        XCTAssertEqual(read(words(("[unk]", 0.9), start: 10.5)).why, "unk_only")
        XCTAssertEqual(read(words(("sim", 0.5), start: 10.5)).why, "yes_low_confidence")
        XCTAssertEqual(read(words(("sim", 0.9), ("[unk]", 0.8), start: 10.5)).why, "yes_with_unk")
        XCTAssertEqual(read(words(("sim", 0.9), ("lotes", 0.8), start: 10.5)).why, "yes_with_other_words")
        XCTAssertEqual(read(words(("lotes", 0.9), start: 10.5)).why, "other_words")
        // The level of the opening plays no part (the T10 rule): a loud opening with a late word is a yes.
        XCTAssertEqual(read(words(("sim", 0.9), start: 10.16)).answer, .yes)
    }

    func testTheRoundKeepsTheWordsWithTimesFromTheOpening() {
        var outcome = ConfirmOutcome(
            answer: .nothing, raw: .yes, reason: "endpoint", guardMs: 150, listenMs: 4_000, words: 1, confidence: 0.92,
            firstWordMs: 650, openDb: -38.2, loudAtOpen: true)
        outcome.heard = [HeardWord(word: "sim", start: 20.65, end: 20.9, conf: 0.92)]
        outcome.windowStartSeconds = 20.0
        let spoken = V2Spoken(outcome: "full", reason: "played", totalMs: 2_300)
        let confirm = V2Confirm.make(
            outcome, expected: .yes, question: spoken, beepPlayed: true, yes: ["sim"], no: ["não"])
        XCTAssertEqual(confirm.answer, "yes")
        XCTAssertTrue(confirm.accepted)
        XCTAssertTrue(confirm.matchesExpected)
        XCTAssertEqual(confirm.why, "yes")
        XCTAssertEqual(confirm.levelRuleAnswer, "none", "the probe's level rule refused it; the T10 rule takes it")
        XCTAssertEqual(confirm.words, [V2Word(word: "sim", startMs: 650, endMs: 900, conf: 0.92)])
        XCTAssertEqual(confirm.question, spoken)
        let skipped = V2Confirm.skipped(
            "not_spoken", expected: .no, question: V2Spoken(outcome: "cut", reason: "player_partial", totalMs: 900),
            beepPlayed: nil, guardMs: 400, listenMs: 4_000)
        XCTAssertEqual(skipped.answer, "none")
        XCTAssertFalse(skipped.accepted)
        XCTAssertEqual(skipped.why, "not_spoken")
        XCTAssertFalse(skipped.matchesExpected)
    }

    func testTheReview() {
        XCTAssertEqual(V2Review(mark: .asked, text: "x", at: t0), V2Review(mark: .asked, text: nil, at: t0))
        XCTAssertEqual(V2Review(mark: .other, text: "fralda de cocô", at: t0).text, "fralda de cocô")
        XCTAssertNil(V2Review(mark: .other, text: "", at: t0).text)
        XCTAssertEqual(V2Review(mark: .other, text: String(repeating: "a", count: 900)).text?.count, V2Review.maxTextLength)
        XCTAssertNil(V2Review(mark: .unreviewed, text: "x", at: t0).at)
        XCTAssertEqual(V2Review.notReviewed.mark, .unreviewed)
    }

    func testTheVerdict() throws {
        var miss = try V2Attempt(seq: 1, prompt: prompt("a1"), number: 1, attempt: 1, startedAt: t0)
        miss.listenEnd = "timeout"
        XCTAssertEqual(V2Verdict.of(miss), "miss")
        miss.listenEnd = "interrupted"
        XCTAssertEqual(V2Verdict.of(miss), "interrupted")

        var diaper = try V2Attempt(seq: 4, prompt: prompt("a4"), number: 4, attempt: 1, startedAt: t0)
        diaper.listenEnd = "wake"
        diaper.wake = V2Wake(spelling: "lotes", conf: 0.93, partial: false, msFromBeep: 820, locked: false, app: "active")
        diaper.command = diaperCommand()
        XCTAssertEqual(V2Verdict.of(diaper), "hit; command exact")
        diaper.confirm = V2Confirm.skipped(
            "not_spoken", expected: .yes, question: nil, beepPlayed: nil, guardMs: 400, listenMs: 4_000)
        XCTAssertEqual(V2Verdict.of(diaper), "hit; command exact; no answer taken")
        diaper.review = V2Review(mark: .other, text: "fralda de cocô", at: t0)
        XCTAssertEqual(V2Verdict.of(diaper), "hit; command differs; no answer taken", "compared with what she said")
        diaper.review = V2Review(mark: .notSaid, at: t0)
        XCTAssertEqual(V2Verdict.of(diaper), "not said, woke; no answer taken")

        var negative = try V2Attempt(seq: 20, prompt: prompt("c2"), number: 17, attempt: 1, startedAt: t0)
        negative.listenEnd = "timeout"
        XCTAssertEqual(V2Verdict.of(negative), "quiet")
        negative.wake = V2Wake(spelling: "lotes", conf: 0.85, partial: true, msFromBeep: 900, locked: nil, app: nil)
        XCTAssertEqual(V2Verdict.of(negative), "false wake")

        XCTAssertEqual(V2Verdict.commandMatch(understood: "ela acordou", target: "acordou"), "contains")
        XCTAssertEqual(V2Verdict.commandMatch(understood: "acordou", target: "lótis, acordou"), "differs")
        XCTAssertEqual(V2Verdict.commandMatch(understood: "", target: "acordou"), "nothing")
        XCTAssertEqual(V2Verdict.commandMatch(understood: "Acordou!", target: "acordou"), "exact")
    }

    func testTheFilesRoundTrip() throws {
        var attempt = try V2Attempt(seq: 13, prompt: prompt("b3"), number: 12, attempt: 2, startedAt: at(1.5))
        attempt.endedAt = at(14.5)
        attempt.cueText = "Mais uma vez. Frase 12."
        attempt.cue = V2Spoken(outcome: "full", reason: "played", totalMs: 3_100)
        attempt.beepPlayed = true
        attempt.lockedAtCue = true
        attempt.appAtCue = "background"
        attempt.output = "Speaker"
        attempt.wireless = false
        attempt.listenEnd = "wake"
        attempt.wake = V2Wake(spelling: "lotes", conf: 0.9, partial: false, msFromBeep: 700, locked: true, app: "background")
        attempt.command = diaperCommand()
        var outcome = ConfirmOutcome(answer: .yes, raw: .yes, reason: "endpoint", guardMs: 150, listenMs: 4_000)
        outcome.heard = [HeardWord(word: "sim", start: 3.6, end: 3.9, conf: 0.8)]
        outcome.windowStartSeconds = 3.0
        attempt.confirm = V2Confirm.make(outcome, expected: .yes, question: nil, beepPlayed: true, yes: ["sim"], no: ["não"])
        attempt.clip = V2Clip(file: V2Files.wav(attempt.fileBase), ms: 9_000, listenMs: 6_000, droppedMs: 0)
        attempt.review = V2Review(mark: .asked, at: at(100))
        let data = try GuidedV2Codec.encode(attempt)
        XCTAssertEqual(GuidedV2Codec.decode(V2Attempt.self, from: data), attempt)
        XCTAssertEqual(attempt.fileBase, "a013-B-b3-2")
        XCTAssertNil(GuidedV2Codec.decode(V2Attempt.self, from: Data("{}".utf8)))

        var test = V2Test(language: "pt-BR", startedAt: at(0.5), endpointMode: "patient")
        var pause = V2PauseRecord(pause: .lock, startedAt: at(60))
        pause.spoken = V2Spoken(outcome: "full", reason: "played", totalMs: 2_800)
        pause.endedAt = at(183)
        pause.lockedAtEnd = true
        test.pauses = [pause]
        test.shares = [V2Share(at: at(500), clips: 20, completed: false)]
        XCTAssertFalse(test.audioShared)
        test.shares.append(V2Share(at: at(600), clips: 20, completed: true))
        XCTAssertTrue(test.audioShared)
        let encoded = try GuidedV2Codec.encode(test)
        let back = try XCTUnwrap(GuidedV2Codec.decode(V2Test.self, from: encoded))
        XCTAssertEqual(back, test)
        XCTAssertEqual(back.format, "lotties-wake-guided-v2")
        XCTAssertEqual(back.scriptVersion, V2Script.version)
    }

    func testTheReportTableAndJson() throws {
        XCTAssertEqual(GuidedV2Report.lines(nil, [], time: { _ in "t" }), ["guided test v2: not run"])
        var test = V2Test(language: "pt-BR", startedAt: t0, endpointMode: "patient")
        var wake = try V2Attempt(seq: 1, prompt: prompt("a1"), number: 1, attempt: 1, startedAt: t0)
        wake.listenEnd = "timeout"
        wake.lockedAtCue = false
        wake.clip = V2Clip(file: "a001-A-a1-1.wav", ms: 7_100, listenMs: 7_100, droppedMs: 0)
        var diaper = try V2Attempt(seq: 2, prompt: prompt("a4"), number: 4, attempt: 1, startedAt: t0)
        diaper.listenEnd = "wake"
        diaper.wake = V2Wake(spelling: "lotes", conf: 0.93, partial: false, msFromBeep: 820, locked: false, app: "active")
        diaper.command = diaperCommand()
        var outcome = ConfirmOutcome(answer: .yes, raw: .yes, reason: "endpoint", guardMs: 150, listenMs: 4_000)
        outcome.heard = [HeardWord(word: "não", start: 3.6, end: 3.9, conf: 0.8)]
        outcome.windowStartSeconds = 3.0
        diaper.confirm = V2Confirm.make(outcome, expected: .yes, question: nil, beepPlayed: true, yes: ["sim"], no: ["não"])
        diaper.clip = V2Clip(file: "a002-A-a4-1.wav", ms: 9_000, listenMs: 5_000, droppedMs: 0)
        diaper.review = V2Review(mark: .other, text: "fralda de xixi", at: t0)
        var negative = try V2Attempt(seq: 3, prompt: prompt("c1"), number: 15, attempt: 1, startedAt: t0)
        negative.listenEnd = "timeout"
        negative.clipNote = "cap_reached"
        let attempts = [wake, diaper, negative]

        var lines = GuidedV2Report.lines(test, attempts, time: { _ in "t" })
        XCTAssertTrue(lines[0].hasPrefix("guided test v2 pt-BR: started t, not ended"))
        XCTAssertEqual(lines[1], "  audio: 2 clips on this iPhone (not in this report); not shared")
        let summary = try XCTUnwrap(lines.first { $0.hasPrefix("  summary:") })
        XCTAssertTrue(summary.contains("3 attempts (retries 0); should wake 2: woke 1, missed 1"), summary)
        XCTAssertTrue(summary.contains("commands that woke 1: exact 1, contains 0, differs 0, nothing 0"), summary)
        XCTAssertTrue(summary.contains("must not wake 1: woke on 0"), summary)
        XCTAssertTrue(summary.contains("yes/no rounds 1: right 0, wrong 1, none 0"), summary)
        XCTAssertTrue(summary.contains("reviewed 1 of 3 (as asked 0, other 1, not said 0)"), summary)
        XCTAssertTrue(lines.contains(
            "  1 | A | unlocked | a1#1 \"lótis\" | not reviewed | no wake (timeout) | - | - | a001-A-a1-1.wav 7.1 s | miss"))
        let row = try XCTUnwrap(lines.first { $0.hasPrefix("  2 | A |") })
        XCTAssertTrue(row.contains("said \"fralda de xixi\""), row)
        XCTAssertTrue(row.contains("lotes 0.93 final 820 ms"), row)
        XCTAssertTrue(row.contains("final 2400 ms \"fralda de xixi\" 0.70 (+3 alt)"), row)
        XCTAssertTrue(row.contains("\"não\" accepted no (no_word), expected yes"), row)
        XCTAssertTrue(row.hasSuffix("hit; command exact; answer wrong"), row)
        XCTAssertTrue(lines.contains { $0.contains("words: fralda 200-550 ms 0.91, de 550-700 ms 0.70") })
        XCTAssertTrue(lines.contains { $0.contains("alternatives: \"fralda de [unk] xixi\" 251.5") })
        XCTAssertTrue(lines.contains { $0.contains("yes/no words: não 600-900 ms 0.80") })
        XCTAssertTrue(lines.contains { $0.contains("clip: a002-A-a4-1.wav, 9000 ms (listening 5000 ms, answer from 5000 ms)") })
        XCTAssertTrue(lines.contains { $0.contains("no clip (cap_reached) | quiet") })

        test.shares = [V2Share(at: t0, clips: 2, completed: false)]
        lines = GuidedV2Report.lines(test, attempts, time: { _ in "t" })
        XCTAssertEqual(lines[1], "  audio: 2 clips on this iPhone (not in this report); share sheet opened 1 time, never reported done")
        test.shares.append(V2Share(at: t0, clips: 2, completed: true))
        test.endedAt = t0
        test.end = "completed"
        lines = GuidedV2Report.lines(test, attempts, time: { _ in "t" })
        XCTAssertTrue(lines[0].contains("ended t (completed)"))
        XCTAssertEqual(lines[1], "  audio: 2 clips on this iPhone (not in this report); shared with \"Share the audio\" 1 time, last t")

        let json = GuidedV2Report.json(test, attempts, meta: ["device": "iPhone13,4"])
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual(object["format"] as? String, "lotties-wake-guided-v2")
        XCTAssertEqual((object["meta"] as? [String: String])?["device"], "iPhone13,4")
        let list = try XCTUnwrap(object["attempts"] as? [[String: Any]])
        XCTAssertEqual(list.count, 3)
        XCTAssertEqual(list[1]["verdict"] as? String, "hit; command exact; answer wrong")
        XCTAssertEqual(list[1]["said"] as? String, "said \"fralda de xixi\"")
        let inner = try XCTUnwrap(list[1]["attempt"] as? [String: Any])
        XCTAssertEqual((inner["command"] as? [String: Any])?["text"] as? String, "fralda de xixi")
        XCTAssertEqual((object["test"] as? [String: Any])?["language"] as? String, "pt-BR")
    }
}
