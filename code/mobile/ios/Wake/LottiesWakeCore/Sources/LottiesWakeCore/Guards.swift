import Foundation

// What keeps the phone from hearing itself and from taking its own sound for an answer (docs/design/51-wake-word.md
// sections 3.6, D7 and 17.2): the words of a sentence, the echo guard, the self-wake check of every sentence native
// speaks, the voice tags. Ported from the Android service (Guards.kt) and the prototype (SpeechProbe.swift). Pure.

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

/// The phone hears itself: after a sentence or a tone, audio is discarded for `guardMs` after playback is reported done
/// (400 ms; 1,200 ms on a wireless output, which plays later than "done"). Same values as Android.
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
        let confirm = Set(confirmPhrases.flatMap { SpokenWords.of($0, keepApostrophe: false) })
        return last.contains { confirm.contains($0) }
    }
}

/// The phone must not wake itself (Android's `SelfWake`): a sentence it speaks never says an entry of the core's
/// `wakeData.selfWake` (the spoken wake word, every recognised spelling and every wake phrase). A one-word entry matches
/// a word of the sentence (also with "'s" after it); an entry of several words ("peça ao lotes", "lot ease") matches
/// only as consecutive words, so "a lot" alone is not refused.
public enum SelfWake {
    public static func names(_ sentence: String, forbidden: [String]) -> Bool {
        let heard = SpokenWords.of(sentence, keepApostrophe: true)
        guard !heard.isEmpty else { return false }
        for entry in forbidden {
            let words = SpokenWords.of(entry, keepApostrophe: true)
            guard !words.isEmpty, words.count <= heard.count else { continue }
            if words.count == 1 {
                let word = words[0]
                if heard.contains(where: { $0 == word || ($0.hasSuffix("'s") && String($0.dropLast(2)) == word) }) {
                    return true
                }
                continue
            }
            for start in 0...(heard.count - words.count) where Array(heard[start..<(start + words.count)]) == words {
                return true
            }
        }
        return false
    }
}

/// Which sentences native may speak (D7: native checks again what the core already checked).
public enum SpeechRules {
    /// A sentence may be spoken: not empty, never names the wake word; a question also never ends with a yes or no word.
    public static func allowed(_ sentence: String, asking: Bool, selfWake: [String], confirmWords: [String]) -> Bool {
        guard !sentence.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        if SelfWake.names(sentence, forbidden: selfWake) { return false }
        if asking && EchoGuard.endsWithConfirmWord(sentence, confirmPhrases: confirmWords) { return false }
        return true
    }
}

/// Which voice tags native asks for, in order (D7): pt-BR only pt-BR; English the session's locale, the phone's region,
/// then US, then GB (then any English voice, which the speaker picks itself). Never a voice of another language.
public enum VoiceTags {
    public static func candidates(language: String, locale: String, region: String?) -> [String] {
        guard language == "en" else { return [language] }
        var tags: [String] = []
        let wanted = locale.replacingOccurrences(of: "_", with: "-")
        if belongs(voiceLanguage: wanted, to: "en"), wanted.contains("-") { tags.append(wanted) }
        if let region, region.count == 2, region.allSatisfy({ $0.isLetter }) {
            let tag = "en-\(region.uppercased())"
            if !tags.contains(where: { $0.lowercased() == tag.lowercased() }) { tags.append(tag) }
        }
        for tag in ["en-US", "en-GB"] where !tags.contains(where: { $0.lowercased() == tag.lowercased() }) {
            tags.append(tag)
        }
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

/// The quality of the session's voice (`AVSpeechSynthesisVoiceQuality`): what the status and the report show, never a
/// voice's name or identifier.
public enum VoiceQuality: String, Equatable {
    case premium
    case enhanced
    /// The basic (compact) voice every iPhone has.
    case basic = "default"

    /// From `AVSpeechSynthesisVoiceQuality.rawValue`: 3 premium (iOS 16), 2 enhanced, anything else the default.
    public init(rawQuality: Int) {
        switch rawQuality {
        case 3...: self = .premium
        case 2: self = .enhanced
        default: self = .basic
        }
    }
}

/// A voice the system lists, as the pick needs it (identifiers stay in memory; never saved or reported).
public struct VoiceOption: Equatable {
    public let identifier: String
    public let language: String
    /// `AVSpeechSynthesisVoiceQuality.rawValue`.
    public let quality: Int
    /// A novelty or personal voice by its traits (iOS 17 and later; false before).
    public let noveltyOrPersonal: Bool

    public init(identifier: String, language: String, quality: Int, noveltyOrPersonal: Bool) {
        self.identifier = identifier
        self.language = language
        self.quality = quality
        self.noveltyOrPersonal = noveltyOrPersonal
    }
}

/// Which installed voice speaks (D7, 2026-12-09): the candidate tags in `VoiceTags` order (pt-BR only pt-BR; English the
/// locale, the region, US, GB, then any English voice), and inside the first tag that has a usable voice the best
/// quality installed (premium, then enhanced, then the default); for equal quality the system's own voice for that tag
/// (`AVSpeechSynthesisVoice(language:)`), then the identifier, so the pick is stable. Never a novelty voice (Albert,
/// Bubbles, the old MacinTalk voices), an Eloquence voice (Eddy, Flo, Reed and the others) or a personal voice.
public enum VoicePick {
    /// Identifiers of voices never used, whatever their traits say.
    static let excludedPrefixes = ["com.apple.eloquence.", "com.apple.speech.synthesis.voice."]

    public static func usable(_ voice: VoiceOption) -> Bool {
        guard !voice.noveltyOrPersonal else { return false }
        let id = voice.identifier.lowercased()
        return !excludedPrefixes.contains { id.hasPrefix($0) }
    }

    /// `systemDefault(tag)`: the identifier of the system's voice for that tag, if any.
    public static func choose(
        _ voices: [VoiceOption], language: String, locale: String, region: String?,
        systemDefault: (String) -> String?
    ) -> VoiceOption? {
        let usableVoices = voices.filter(usable)
        for tag in VoiceTags.candidates(language: language, locale: locale, region: region) {
            let wanted = normalized(tag)
            let ofTag = usableVoices.filter {
                normalized($0.language) == wanted && VoiceTags.belongs(voiceLanguage: $0.language, to: language)
            }
            if let best = best(ofTag, preferred: systemDefault(tag)) { return best }
        }
        guard VoiceTags.allowsAnyVariant(language) else { return nil }
        return best(usableVoices.filter { VoiceTags.belongs(voiceLanguage: $0.language, to: language) }, preferred: nil)
    }

    static func best(_ voices: [VoiceOption], preferred: String?) -> VoiceOption? {
        voices.min { a, b in
            let qa = VoiceQuality.rank(a.quality), qb = VoiceQuality.rank(b.quality)
            if qa != qb { return qa > qb }
            let da = a.identifier == preferred, db = b.identifier == preferred
            if da != db { return da }
            return a.identifier < b.identifier
        }
    }

    static func normalized(_ tag: String) -> String {
        tag.replacingOccurrences(of: "_", with: "-").lowercased()
    }
}

extension VoiceQuality {
    /// premium 3, enhanced 2, default 1 (an unknown raw value counts as the default).
    static func rank(_ rawQuality: Int) -> Int {
        switch VoiceQuality(rawQuality: rawQuality) {
        case .premium: return 3
        case .enhanced: return 2
        case .basic: return 1
        }
    }
}
