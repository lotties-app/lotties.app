using System.Collections.Frozen;

namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// The structural rules of the admin-editable voice phrases (docs/design/53-voice-synonym-catalog.md section 4.1): the
/// exported file <c>code/api/data/voice-phrase-rules.json</c>, generated from the TypeScript sources
/// (<c>code/web/src/voice/phrases/phraseRules.ts</c>) and never edited by hand. Read by <see cref="VoicePhraseRulesJson"/>,
/// checked by <see cref="VoicePhraseRulesValidator"/>, applied by <see cref="VoicePhraseChecks"/>.
/// </summary>
public sealed record VoicePhraseRules(
    string Format,
    int Schema,
    string DocumentFormat,
    int DocumentSchema,
    string AmountSlot,
    string AmountKey,
    VoicePhraseLimits Limits,
    IReadOnlyList<VoicePhraseIntentRules> Intents,
    IReadOnlyList<VoicePhraseLanguageRules> Languages)
{
    public const string SupportedFormat = "lotties-voice-phrase-rules";
    public const int SupportedSchema = 1;

    private FrozenDictionary<string, VoicePhraseIntentRules>? _intents;
    private FrozenDictionary<string, VoicePhraseLanguageRules>? _languages;

    /// <summary>The intent of a stored text key, or <c>null</c> (never a member of the type, only the file's keys).</summary>
    public VoicePhraseIntentRules? IntentOf(string intent) =>
        (_intents ??= Intents.ToFrozenDictionary(rules => rules.Name, StringComparer.Ordinal)).GetValueOrDefault(intent);

    /// <summary>The rules of a language tag (<c>pt-BR</c>, <c>en</c>), or <c>null</c>.</summary>
    public VoicePhraseLanguageRules? LanguageOf(string language) =>
        (_languages ??= Languages.ToFrozenDictionary(rules => rules.Language, StringComparer.Ordinal)).GetValueOrDefault(language);
}

/// <summary>The limits of design 53 section 3.2, checked by the server and again by each phone.</summary>
public sealed record VoicePhraseLimits(
    int EntriesPerLanguage,
    int AmountPerLanguage,
    int DocumentBytes,
    int PhoneDocumentBytes,
    int PhraseWords,
    int PhraseChars,
    int IdChars,
    int GrammarMaxPhrases,
    int AmountGrammarPhrases);

/// <summary>One slot of an intent and the values an entry may fix it to (<c>null</c> is a value).</summary>
public sealed record VoicePhraseSlotRules(string Name, IReadOnlyList<string?> Choices);

/// <summary>An intent of the registry (design 53 section 2.3): whether it writes, whether it takes the amount slot, its slots.</summary>
public sealed record VoicePhraseIntentRules(string Name, bool Writes, bool Amount, IReadOnlyList<VoicePhraseSlotRules> Slots);

/// <summary>
/// A locked class (design 53 section 2.5 point 6): its words and word sequences of the phrase key, and the sequences inside
/// which its single words do not count (<c>leite da mae</c> is breast milk, not a person).
/// </summary>
public sealed record VoicePhraseLockedClass(
    string Name,
    IReadOnlySet<string> Words,
    IReadOnlyList<IReadOnlyList<string>> Sequences,
    IReadOnlyList<IReadOnlyList<string>> Except,
    bool WritesOnly);

/// <summary>The rules of one language, every word list normalized as a phrase key is (lower case, no accents).</summary>
public sealed record VoicePhraseLanguageRules(
    string Language,
    string Letters,
    IReadOnlySet<string> ContractionParts,
    int BaseGrammarPhrases,
    IReadOnlyList<VoicePhraseLockedClass> Locked,
    IReadOnlySet<string> NumberWords,
    IReadOnlySet<string> UnitWords,
    IReadOnlySet<string> AmountFollowers,
    IReadOnlySet<string> Openers,
    IReadOnlySet<string> QuestionOpeners,
    IReadOnlySet<string> CorpusKeys)
{
    private FrozenSet<char>? _letters;

    /// <summary>Whether <paramref name="character"/> is a letter a phrase word of this language may hold.</summary>
    public bool IsLetter(char character) => (_letters ??= Letters.ToFrozenSet()).Contains(character);
}
