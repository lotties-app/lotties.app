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
