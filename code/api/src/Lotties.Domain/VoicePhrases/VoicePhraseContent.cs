namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// What an admin entry says (docs/design/53-voice-synonym-catalog.md section 2.2): a whole phrase in one language mapped to
/// one intent of the registry with fixed slot values, and whether an admin trusts it. Unchecked: <see cref="VoicePhraseChecks"/>
/// decides whether the server accepts it.
/// </summary>
public sealed record VoicePhraseContent(string Language, string Phrase, string Intent, IReadOnlyDictionary<string, string?> Slots, bool Trusted)
{
    /// <summary>Whether the phrase, its intent and its slots are the same (trust aside).</summary>
    public bool SaysTheSameAs(VoicePhraseContent other)
    {
        ArgumentNullException.ThrowIfNull(other);
        return Language == other.Language && Phrase == other.Phrase && Intent == other.Intent && SameSlots(Slots, other.Slots);
    }

    /// <summary>Whether everything is the same, trust included.</summary>
    public bool IsTheSameAs(VoicePhraseContent other) => SaysTheSameAs(other) && Trusted == other.Trusted;

    private static bool SameSlots(IReadOnlyDictionary<string, string?> left, IReadOnlyDictionary<string, string?> right) =>
        left.Count == right.Count && left.All(slot => right.TryGetValue(slot.Key, out var value) && value == slot.Value);
}

/// <summary>An entry with its id, as the draft holds it and as a published document lists it.</summary>
public sealed record VoicePhraseItem(Guid Id, VoicePhraseContent Content);
