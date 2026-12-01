import Foundation

// The early device probe of T10 (docs/design/51-wake-word.md section 17.4, package P0): after a wake in free listening
// the prototype speaks a fixed sentence (AVSpeechSynthesizer.write into its own engine, or speak() as the control),
// listens 4 s for a yes or a no with the Vosk yes/no grammar, and logs what happened as times and codes. Every rule the
// probe decides with is here, pure and Foundation only, so the Linux job tests it: the echo guard, the confirm window,
// the yes/no reading (ported from the Android service: Guards.kt, VoskResults.kt ConfirmRules), the self-wake check of
// a sentence, the voice tags, how a speech attempt is classified, the JavaScriptCore probe's script and its check, and
// the log details. The probe writes no baby data and keeps no recognised text.

// MARK: - Words of a sentence

/// A sentence as lower-case words, split on anything that is not a letter, a mark or a digit (Android's
/// `[^\p{L}\p{N}]+`). With `keepApostrophe` an inner apostrophe stays ("lottie's"; a typographic one counts as one) and
/// apostrophes at a word's ends are dropped. Swift compares strings by canonical equivalence, so "ó" precomposed or
/// decomposed is the same word without an explicit NFC step.
public enum SpokenWords {
    public static func of(_ text: String, keepApostrophe: Bool) -> [String] {
        let lowered = text.lowercased().replacingOccurrences(of: "\u{2019}", with: "'")
        var words: [String] = []
        var current = ""
        for scalar in lowered.unicodeScalars {
            if CharacterSet.alphanumerics.contains(scalar) || (keepApostrophe && scalar == "'") {
                current.unicodeScalars.append(scalar)
            } else if !current.isEmpty {
                words.append(current)
                current = ""
            }
        }
        if !current.isEmpty { words.append(current) }
        guard keepApostrophe else { return words }
        return words
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "'")) }
            .filter { !$0.isEmpty }
    }
}

// MARK: - Echo guard, self-wake, confirm window, yes/no

/// The phone hears itself: after the question the yes/no stage discards the audio for `guardMs` after playback is
/// reported done (400 ms; 1,200 ms on a wireless output, which plays later than "done"). Same values as Android.
public enum EchoGuard {
    public static let baseMs = 400
    public static let wirelessExtraMs = 800
    public static let maxMs = baseMs + wirelessExtraMs

    public static func guardMs(wirelessOutput: Bool) -> Int {
        baseMs + (wirelessOutput ? wirelessExtraMs : 0)
    }

    /// Whether one of the sentence's last `tail` words is a word the yes/no stage listens for ("... Diga sim."): its own
    /// echo would be the last sound before the window opens. Such a question is never spoken.
    public static func endsWithConfirmWord(_ sentence: String, confirmPhrases: [String], tail: Int = 2) -> Bool {
        let last = SpokenWords.of(sentence, keepApostrophe: false).suffix(tail)
        let confirm = Set(confirmPhrases.flatMap { $0.split(separator: " ").map(String.init) })
        return last.contains { confirm.contains($0) }
    }
}

/// The phone must not wake itself: a sentence it speaks never says a wake phrase (as consecutive words), the spoken wake
/// word or a recognised spelling (Android's `SelfWake`).
public enum SelfWake {
    public static func names(
        _ sentence: String, spellings: [String], spokenWakeWord: String, wakePhrases: [String]
    ) -> Bool {
        let heard = SpokenWords.of(sentence, keepApostrophe: true)
        guard !heard.isEmpty else { return false }
        let single = Set((spellings + [spokenWakeWord]).flatMap { SpokenWords.of($0, keepApostrophe: true) })
        let namesOne = heard.contains { word in
            single.contains(word) || (word.hasSuffix("'s") && single.contains(String(word.dropLast(2))))
        }
        if namesOne { return true }
        for phrase in wakePhrases.map({ SpokenWords.of($0, keepApostrophe: true) })
        where !phrase.isEmpty && phrase.count <= heard.count {
            for start in 0...(heard.count - phrase.count) where Array(heard[start..<(start + phrase.count)]) == phrase {
                return true
            }
        }
        return false
    }
}

/// The yes/no stage's window on the audio clock (ms of audio received): discard until the guard is over, then feed
/// `listenMs`. Speech already going on as the window opens (our own voice or its echo) makes a result whose first word
/// starts within 150 ms of the opening count as nothing (Android's `ConfirmWindow`).
public struct ConfirmWindow: Equatable {
    public enum Step: Equatable {
        case discard, feed, end
    }

    public static let overlapSeconds = 0.15

    public let guardMs: Int
    public let listenMs: Int
    private var startedAt = 0
    private var openedAt = -1
    /// The first fed chunk was loud: speech was going on across the end of the guard.
    public private(set) var loudAtOpen = false

    public init(guardMs: Int, listenMs: Int) {
        self.guardMs = guardMs
        self.listenMs = listenMs
    }

    public var isOpen: Bool { openedAt >= 0 }

    public mutating func begin(nowMs: Int) {
        startedAt = nowMs
        openedAt = -1
        loudAtOpen = false
    }

    public mutating func frame(nowMs: Int, loud: Bool) -> Step {
        if openedAt < 0 {
            if nowMs - startedAt < guardMs { return .discard }
            openedAt = nowMs
            loudAtOpen = loud
            return .feed
        }
        return nowMs - openedAt >= listenMs ? .end : .feed
    }

    /// Whether a result may count: not when speech crossed the opening and the first word starts within
    /// `overlapSeconds` of it (`windowStartSeconds` on the recogniser's clock).
    public func accepts(_ words: [HeardWord], windowStartSeconds: Double) -> Bool {
        guard let first = words.first else { return true }
        return !(loudAtOpen && first.start < windowStartSeconds + Self.overlapSeconds)
    }
}

public enum ConfirmAnswer: String, Equatable {
    case yes, no
    /// Not a clear yes or no (silence, a weak yes, a yes with other words). Not named `none`, which reads as nil.
    case nothing = "none"
}

/// "sim" (and the other yes words) confirms; any no word refuses; anything else, or silence, is none (Android's
/// `ConfirmRules`, the same threshold).
public enum ConfirmRules {
    /// A yes word must be at least this sure (Android's value, UNVERIFIED on a device).
    public static let yesMinConfidence = 0.6

    public static func classify(_ words: [HeardWord], yes: [String], no: [String]) -> ConfirmAnswer {
        let heard = words.map(\.word)
        func tokens(_ phrase: String) -> [String] { phrase.split(separator: " ").map(String.init) }
        func says(_ phrase: String) -> Bool {
            let wanted = tokens(phrase)
            guard !wanted.isEmpty, wanted.count <= heard.count else { return false }
            return (0...(heard.count - wanted.count)).contains { Array(heard[$0..<($0 + wanted.count)]) == wanted }
        }
        // A no word anywhere wins: a doubt never confirms.
        if no.contains(where: says) { return .no }
        let sureYes = yes.contains { phrase in
            let wanted = tokens(phrase)
            guard !wanted.isEmpty, wanted.count <= words.count else { return false }
            return (0...(words.count - wanted.count)).contains { start in
                let slice = words[start..<(start + wanted.count)]
                return slice.map(\.word) == wanted && slice.allSatisfy { $0.conf >= yesMinConfidence }
            }
        }
        // Anything else said with the yes ("sim, mas ...", or speech the grammar maps to [unk]) is not a clear yes.
        let others = heard.filter { word in !yes.contains { tokens($0).contains(word) } }
        return sureYes && others.isEmpty ? .yes : .nothing
    }

    /// The confidence the probe logs: the lowest word confidence of the result (nil with no words).
    public static func lowestConfidence(_ words: [HeardWord]) -> Double? {
        words.map(\.conf).min()
    }
}

/// What one yes/no window gave: the answer (after the overlap rule), the answer before it, why the window ended, and
/// numbers only (never the words).
public struct ConfirmOutcome: Equatable {
    public var answer: ConfirmAnswer
    /// The reading before the overlap rule: differs from `answer` only when speech crossed the opening.
    public var raw: ConfirmAnswer
    /// endpoint (a result with words), window_end (the 4 s ended), or why no window opened: not_spoken, words_missing,
    /// not_held, interrupted.
    public var reason: String
    public var guardMs: Int
    public var listenMs: Int
    public var words: Int
    public var confidence: Double?
    /// The first word's start from the window's opening, ms.
    public var firstWordMs: Int?
    /// The level of the first chunk fed (dBFS), and whether it counted as loud.
    public var openDb: Double?
    public var loudAtOpen: Bool
    /// The words heard, with their times on the yes/no recogniser's clock: kept only by the guided test v2 (the probe
    /// keeps numbers only), and the window's opening on that clock (nil when no window opened).
    public var heard: [HeardWord] = []
    public var windowStartSeconds: Double?

    public init(
        answer: ConfirmAnswer, raw: ConfirmAnswer, reason: String, guardMs: Int, listenMs: Int, words: Int = 0,
        confidence: Double? = nil, firstWordMs: Int? = nil, openDb: Double? = nil, loudAtOpen: Bool = false
    ) {
        self.answer = answer
        self.raw = raw
        self.reason = reason
        self.guardMs = guardMs
        self.listenMs = listenMs
        self.words = words
        self.confidence = confidence
        self.firstWordMs = firstWordMs
        self.openDb = openDb
        self.loudAtOpen = loudAtOpen
    }

    /// No window opened: the answer is none.
    public static func skipped(_ reason: String, guardMs: Int, listenMs: Int) -> ConfirmOutcome {
        ConfirmOutcome(answer: .nothing, raw: .nothing, reason: reason, guardMs: guardMs, listenMs: listenMs)
    }

    /// The outcome of a window from the result's words.
    public static func of(
        _ words: [HeardWord], yes: [String], no: [String], window: ConfirmWindow, windowStartSeconds: Double,
        openDb: Double?, reason: String
    ) -> ConfirmOutcome {
        let raw = ConfirmRules.classify(words, yes: yes, no: no)
        let accepted = window.accepts(words, windowStartSeconds: windowStartSeconds)
        let first = windowStartSeconds >= 0
            ? words.first.map { Int((($0.start - windowStartSeconds) * 1000).rounded()) } : nil
        return ConfirmOutcome(
            answer: accepted ? raw : .nothing, raw: raw, reason: reason, guardMs: window.guardMs,
            listenMs: window.listenMs, words: words.count, confidence: ConfirmRules.lowestConfidence(words),
            firstWordMs: first, openDb: openDb, loudAtOpen: window.loudAtOpen)
    }
}

/// The level of a chunk of 16-bit audio, for the confirm window's "speech crossed the opening". iOS has no energy gate
/// (design 51 D10), so a fixed level stands in for Android's adaptive one: UNVERIFIED, logged with every window
/// (`open` in `probe_confirm`) so it can be tuned.
public enum AudioLevel {
    public static let silenceDb = -120.0
    public static let loudDb = -40.0

    public static func dbfs(_ samples: [Int16]) -> Double {
        guard !samples.isEmpty else { return silenceDb }
        var sum = 0.0
        for sample in samples {
            let value = Double(sample) / 32_768.0
            sum += value * value
        }
        let rms = (sum / Double(samples.count)).squareRoot()
        return rms > 0 ? max(silenceDb, 20 * log10(rms)) : silenceDb
    }
}

// MARK: - The sentence and the voice

/// The fixed sentence of each language: instruction first, no wake word or spelling, not ending with a yes or no word
/// (checked by the tests against the wake data, and again by the app before it speaks).
public enum ProbeSentences {
    public static func text(_ language: String) -> String? {
        switch language {
        case "pt-BR": return "Este é um teste de voz do aplicativo. Diga sim para responder a este teste."
        case "en": return "This is a voice test of the app. Say yes to answer this test."
        default: return nil
        }
    }
}

/// Which voice tags the probe asks for, in order (D7): pt-BR only pt-BR; English the phone's region, then US, then GB
/// (then any English voice, which the app picks itself).
public enum VoiceTags {
    public static func candidates(language: String, region: String?) -> [String] {
        guard language == "en" else { return [language] }
        var tags: [String] = []
        if let region, region.count == 2, region.allSatisfy({ $0.isLetter }) { tags.append("en-\(region.uppercased())") }
        for tag in ["en-US", "en-GB"] where !tags.contains(tag) { tags.append(tag) }
        return tags
    }

    /// Whether a voice's language tag ("pt-BR", "en-AU", "en_GB") serves a session language.
    public static func belongs(voiceLanguage: String, to language: String) -> Bool {
        let tag = voiceLanguage.replacingOccurrences(of: "_", with: "-").lowercased()
        if language == "en" { return tag == "en" || tag.hasPrefix("en-") }
        return tag == language.lowercased()
    }

    /// Only English falls back to another variant; pt-BR never to another Portuguese.
    public static func allowsAnyVariant(_ language: String) -> Bool {
        language == "en"
    }
}

/// The phone's voices of one language by quality (AVSpeechSynthesisVoiceQuality raw values: 1 default, 2 enhanced,
/// 3 premium).
public struct VoiceCount: Equatable {
    public private(set) var standard = 0
    public private(set) var enhanced = 0
    public private(set) var premium = 0
    public private(set) var other = 0

    public init(qualities: [Int]) {
        for quality in qualities {
            switch quality {
            case 1: standard += 1
            case 2: enhanced += 1
            case 3: premium += 1
            default: other += 1
            }
        }
    }

    public var total: Int { standard + enhanced + premium + other }

    public var detail: String {
        "\(total) (default \(standard), enhanced \(enhanced), premium \(premium)"
            + (other > 0 ? ", other \(other))" : ")")
    }
}

// MARK: - Classifying a speech attempt

public enum SpeechProbeMode: String, Equatable {
    /// AVSpeechSynthesizer.write into buffers, converted and played by a player node on the recording engine.
    case write
    /// AVSpeechSynthesizer.speak (the control).
    case speak
}

public enum SpeechProbeOutcome: String, Equatable {
    case full, cut, failed
    case noVoice = "no_voice"
}

public struct SpeechProbeVerdict: Equatable {
    public let outcome: SpeechProbeOutcome
    public let reason: String

    public init(_ outcome: SpeechProbeOutcome, _ reason: String) {
        self.outcome = outcome
        self.reason = reason
    }
}

/// What the app saw during one attempt. Counts and flags only.
public struct SpeechProbeFacts: Equatable {
    public var mode: SpeechProbeMode
    public var voiceFound = true
    public var sentenceRefused = false
    /// Our own cancel and its cause (stopped, interrupted, guided, media_reset, mute_timeout...).
    public var cancelled: String?
    /// A watchdog ended the attempt.
    public var timedOut = false

    // write
    public var buffersReceived = 0
    public var framesReceived = 0
    /// The synthesizer said it was done: the zero-length buffer, or its delegate's didFinish.
    public var synthesisEnded = false
    /// empty_buffer or did_finish.
    public var endedBy: String?
    /// A buffer that was not PCM, a format that changed, or a conversion that failed.
    public var formatError = false
    public var buffersScheduled = 0
    /// Completion callbacks of type dataPlayedBack.
    public var buffersPlayedBack = 0
    /// The recording engine was running when the buffers were scheduled and at the end.
    public var engineRunning = true
    /// The engine was rebuilt meanwhile (a resume, a route change): the player the buffers went to is gone.
    public var engineRestarted = false
    /// Length of the converted audio, and the time from scheduling to the last playback callback.
    public var audioMs: Int?
    public var playMs: Int?

    // speak
    public var started = false
    public var finished = false
    public var paused = false
    public var systemCancelled = false

    public init(mode: SpeechProbeMode) {
        self.mode = mode
    }
}

public enum SpeechProbeRules {
    /// "full" means: write, every buffer delivered, the end reported, every scheduled buffer reported played back
    /// (`.dataPlayedBack`) by a player on an engine that kept running, not much faster than the audio lasts; speak,
    /// didFinish. It is what the phone reports, not proof that anyone heard it.
    public static func classify(_ facts: SpeechProbeFacts) -> SpeechProbeVerdict {
        if !facts.voiceFound { return SpeechProbeVerdict(.noVoice, "no_voice") }
        if facts.sentenceRefused { return SpeechProbeVerdict(.failed, "sentence_refused") }
        let anythingOut = facts.mode == .write ? facts.buffersPlayedBack > 0 : facts.started
        if let cause = facts.cancelled {
            return SpeechProbeVerdict(anythingOut ? .cut : .failed, "cancelled_\(cause)")
        }
        switch facts.mode {
        case .write: return classifyWrite(facts)
        case .speak: return classifySpeak(facts)
        }
    }

    private static func classifyWrite(_ facts: SpeechProbeFacts) -> SpeechProbeVerdict {
        if facts.engineRestarted || !facts.engineRunning {
            return SpeechProbeVerdict(facts.buffersPlayedBack > 0 ? .cut : .failed, "engine_stopped")
        }
        if facts.formatError { return SpeechProbeVerdict(.failed, "format") }
        if facts.buffersReceived == 0 { return SpeechProbeVerdict(.failed, "synth_none") }
        if !facts.synthesisEnded { return SpeechProbeVerdict(.cut, "synth_partial") }
        if facts.buffersScheduled == 0 { return SpeechProbeVerdict(.failed, "nothing_scheduled") }
        if facts.buffersPlayedBack == 0 { return SpeechProbeVerdict(.failed, "player_silent") }
        if facts.buffersPlayedBack < facts.buffersScheduled { return SpeechProbeVerdict(.cut, "player_partial") }
        // Every callback came, but far sooner than the audio lasts: the player was stopped, not played out.
        if let audio = facts.audioMs, let play = facts.playMs, play * 2 < audio {
            return SpeechProbeVerdict(.cut, "ended_early")
        }
        return SpeechProbeVerdict(.full, "played")
    }

    private static func classifySpeak(_ facts: SpeechProbeFacts) -> SpeechProbeVerdict {
        if facts.finished && !facts.systemCancelled {
            return SpeechProbeVerdict(.full, facts.paused ? "finished_after_pause" : "finished")
        }
        if facts.systemCancelled { return SpeechProbeVerdict(facts.started ? .cut : .failed, "system_cancelled") }
        if facts.started { return SpeechProbeVerdict(.cut, facts.paused ? "paused" : "no_finish") }
        return SpeechProbeVerdict(.failed, "never_started")
    }
}

/// The watchdogs, so no attempt hangs and the spotter is never left muted.
public enum ProbeTimings {
    /// write: from the call to the synthesizer's end (the fixed sentence takes well under a second to render).
    public static let synthesisMs = 8_000
    /// write: after scheduling, the audio's length plus this margin for the playback callbacks.
    public static let playbackMarginMs = 2_000
    /// speak(): from the call to didFinish.
    public static let speakMs = 15_000
    /// The engine itself resumes spotting when a probe holds it longer than this (a lost callback in the app).
    public static let muteMaxMs = 30_000
    /// The JavaScriptCore probe's answer.
    public static let jsTimeoutMs = 5_000

    public static func playbackDeadlineMs(audioMs: Int) -> Int {
        max(0, audioMs) + playbackMarginMs
    }
}

// MARK: - The JavaScriptCore probe

/// A fixed script, a loop and a JSON round trip, run in a fresh JSContext at every heartbeat: its time and whether the
/// answer is exactly the one Swift computes. No data goes in or out.
public enum JSProbe {
    public static let iterations = 200_000
    public static let modulus = 1_000_003
    public static let text = "sono às 10:00"

    public static let script = """
        (function () {
          var s = 0;
          for (var i = 0; i < \(iterations); i++) { s = (s + i * 7) % \(modulus); }
          var o = { n: s, list: [1, 2, 3], text: "\(text)" };
          var back = JSON.parse(JSON.stringify(o));
          return JSON.stringify({ n: back.n, count: back.list.length, text: back.text });
        })()
        """

    public static var expected: Int {
        var sum = 0
        for index in 0..<iterations { sum = (sum + index * 7) % modulus }
        return sum
    }

    /// Whether the script's answer is the expected one.
    public static func check(_ answer: String?) -> Bool {
        guard let answer, let data = answer.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { return false }
        return integer(object["n"]) == expected && integer(object["count"]) == 3 && object["text"] as? String == text
    }

    private static func integer(_ value: Any?) -> Int? {
        if let number = value as? NSNumber { return number.intValue }
        if let int = value as? Int { return int }
        if let double = value as? Double, double.rounded() == double { return Int(double) }
        return nil
    }
}

// MARK: - Log details (times and codes only)

public enum ProbeLog {
    /// A system name as one token: ASCII letters, digits, `_` and `-` only, at most 40 characters ("-" when empty).
    public static func token(_ value: String) -> String {
        let kept = value.unicodeScalars.map { scalar -> Character in
            let allowed = scalar.isASCII
                && (CharacterSet.alphanumerics.contains(scalar) || scalar == "_" || scalar == "-")
            return allowed ? Character(scalar) : "_"
        }
        let text = String(kept.prefix(40))
        return text.isEmpty ? "-" : text
    }

    private static func flag(_ value: Bool) -> String { value ? "1" : "0" }

    private static func ms(_ value: Int?) -> String { value.map { "\($0)" } ?? "-" }

    /// `probe_speech`: mode, outcome and reason first, then durations, counts and where it played.
    public static func speech(
        _ facts: SpeechProbeFacts, _ verdict: SpeechProbeVerdict, totalMs: Int, synthMs: Int?, lockedAtStart: Bool,
        appAtStart: String, wireless: Bool, output: String
    ) -> String {
        var parts = ["\(facts.mode.rawValue) \(verdict.outcome.rawValue) \(verdict.reason)", "total \(totalMs) ms"]
        switch facts.mode {
        case .write:
            parts.append("synth \(ms(synthMs)) ms audio \(ms(facts.audioMs)) ms play \(ms(facts.playMs)) ms")
            parts.append(
                "buffers \(facts.buffersReceived)/\(facts.buffersScheduled)/\(facts.buffersPlayedBack)"
                    + " end \(facts.endedBy ?? "-")")
        case .speak:
            parts.append("started \(flag(facts.started)) paused \(flag(facts.paused))")
        }
        parts.append(
            "locked \(flag(lockedAtStart)) app \(token(appAtStart)) wireless \(flag(wireless)) out \(token(output))")
        return parts.joined(separator: " ")
    }

    /// `probe_confirm`: the answer first; the confidence goes in the entry's own field.
    public static func confirm(_ outcome: ConfirmOutcome, locked: Bool) -> String {
        let open = outcome.openDb.map { String(Int($0.rounded())) } ?? "-"
        return "\(outcome.answer.rawValue) raw \(outcome.raw.rawValue) \(outcome.reason)"
            + " guard \(outcome.guardMs) ms listen \(outcome.listenMs) ms words \(outcome.words)"
            + " first \(ms(outcome.firstWordMs)) ms open \(open) dB loud \(flag(outcome.loudAtOpen))"
            + " locked \(flag(locked))"
    }

    /// `probe_js`.
    public static func js(ms: Int, reason: String) -> String {
        "\(ms) ms \(token(reason))"
    }

    /// `probe_voices`, one entry per language: the count by quality and the voice the probe would use.
    public static func voices(_ count: VoiceCount, chosenLanguage: String?, chosenQuality: Int?) -> String {
        let chosen = chosenLanguage.map { "\(token($0)) q\(chosenQuality ?? 0)" } ?? "none"
        return "\(count.detail) chosen \(chosen)"
    }
}

/// The report's summary of the probe, from the log's entries.
public enum ProbeSummary {
    public struct Entry {
        public let code: String
        public let lang: String?
        public let ok: Bool?
        public let detail: String?

        public init(code: String, lang: String?, ok: Bool?, detail: String?) {
            self.code = code
            self.lang = lang
            self.ok = ok
            self.detail = detail
        }
    }

    public static func lines(_ entries: [Entry]) -> [String] {
        var lines: [String] = []
        let speech = entries.filter { $0.code == "probe_speech" }
        if !speech.isEmpty {
            lines.append("probe speech \(speech.count): " + counted(speech.map { firstTokens($0.detail, 3) }))
        }
        let confirm = entries.filter { $0.code == "probe_confirm" }
        if !confirm.isEmpty {
            lines.append("probe answers \(confirm.count): " + counted(confirm.map { firstTokens($0.detail, 1) }))
            let opened = confirm.filter { entry in
                let reason = (entry.detail ?? "").split(separator: " ").dropFirst(3).first.map(String.init) ?? ""
                return reason == "endpoint" || reason == "window_end"
            }
            lines.append("probe answers after a window: " + counted(opened.map { firstTokens($0.detail, 1) }))
        }
        let js = entries.filter { $0.code == "probe_js" }
        if !js.isEmpty {
            let slowest = js.compactMap { Int(($0.detail ?? "").split(separator: " ").first ?? "") }.max()
            lines.append(
                "probe js \(js.count): ok \(js.filter { $0.ok == true }.count), failed \(js.filter { $0.ok != true }.count)"
                    + ", slowest \(slowest.map(String.init) ?? "?") ms")
        }
        var lastVoices: [String: String] = [:]
        for entry in entries where entry.code == "probe_voices" {
            lastVoices[entry.lang ?? "?"] = entry.detail ?? ""
        }
        for (lang, detail) in lastVoices.sorted(by: { $0.key < $1.key }) {
            lines.append("probe voices \(lang): \(detail)")
        }
        return lines
    }

    private static func firstTokens(_ detail: String?, _ count: Int) -> String {
        let tokens = (detail ?? "").split(separator: " ").prefix(count)
        return tokens.isEmpty ? "?" : tokens.joined(separator: " ")
    }

    private static func counted(_ keys: [String]) -> String {
        guard !keys.isEmpty else { return "none" }
        var counts: [String: Int] = [:]
        for key in keys { counts[key, default: 0] += 1 }
        return counts.sorted { $0.key < $1.key }.map { "\($0.key) \($0.value)" }.joined(separator: ", ")
    }
}
