using Lotties.Domain.Common;
using Lotties.Domain.Exceptions;

namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// One entry of the voice phrases draft (docs/design/53-voice-synonym-catalog.md sections 2.2 and 3.1, table
/// <c>voice_phrase_entries</c>): a phrase of one language mapped to one intent with fixed slots. Global (one catalog for
/// every family), never baby data, and no user id: who did what is in the change log. <see cref="Version"/> is the
/// optimistic concurrency token and the entry's ETag. The server's checks (<see cref="VoicePhraseChecks"/>) run before an
/// entry is created or changed; the entry itself keeps the rules of trust: a new entry is never trusted, and an entry is
/// trusted only while the current published version holds it as it is.
/// </summary>
public sealed class VoicePhraseEntry
{
    public const int LanguageMaxLength = 16;
    public const int IntentMaxLength = 64;

    /// <summary>Storage bound of the phrase and its key; the checks allow far less (60 characters).</summary>
    public const int PhraseMaxLength = 240;

    private VoicePhraseEntry()
    {
    }

    private VoicePhraseEntry(Guid id, VoicePhraseContent content, DateTimeOffset now)
    {
        Id = id;
        Language = content.Language;
        CreatedAt = UtcTime.Normalize(now);
        Write(content, now);
        Version = 1;
    }

    public Guid Id { get; private set; }

    public string Language { get; private set; } = string.Empty;

    public string Phrase { get; private set; } = string.Empty;

    /// <summary><see cref="VoicePhraseText.Key"/> of <see cref="Phrase"/>: unique per language.</summary>
    public string PhraseKey { get; private set; } = string.Empty;

    public string Intent { get; private set; } = string.Empty;

    public IReadOnlyDictionary<string, string?> Slots { get; private set; } = new Dictionary<string, string?>();

    public bool Trusted { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public int Version { get; private set; }

    public VoicePhraseContent Content => new(Language, Phrase, Intent, Slots, Trusted);

    public VoicePhraseItem Item => new(Id, Content);

    /// <summary>A new entry of the draft: never trusted (it is not published yet).</summary>
    public static VoicePhraseEntry Create(Guid id, VoicePhraseContent content, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(content);
        EnsureStorable(id, content);
        return content.Trusted ? throw new VoicePhraseInvalidException(VoicePhraseProblems.NotPublished) : new VoicePhraseEntry(id, content, now);
    }

    /// <summary>An entry of a published document copied back into the draft (reset): its id and its trust as published.</summary>
    public static VoicePhraseEntry Restore(VoicePhraseItem item, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(item);
        EnsureStorable(item.Id, item.Content);
        return new VoicePhraseEntry(item.Id, item.Content, now);
    }

    /// <summary>
    /// Changes the phrase, the intent, the slots or the trust (the language never changes: remove the entry and add one).
    /// Trust needs <paramref name="published"/>, the current version's copy of this entry, to say the same. Returns whether
    /// anything changed (only then the version goes up).
    /// </summary>
    public bool Change(VoicePhraseContent content, VoicePhraseContent? published, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(content);
        if (content.Language != Language)
        {
            throw new DomainValidationException("language", "The language of a voice phrase never changes: remove the entry and add a new one.");
        }

        EnsureStorable(Id, content);
        if (content.Trusted && (published is null || !published.SaysTheSameAs(content)))
        {
            throw new VoicePhraseInvalidException(VoicePhraseProblems.NotPublished);
        }

        if (Content.IsTheSameAs(content))
        {
            return false;
        }

        Write(content, now);
        Version++;
        return true;
    }

    private void Write(VoicePhraseContent content, DateTimeOffset now)
    {
        Phrase = content.Phrase;
        PhraseKey = VoicePhraseText.Key(content.Phrase);
        Intent = content.Intent;
        Slots = new Dictionary<string, string?>(content.Slots, StringComparer.Ordinal);
        Trusted = content.Trusted;
        UpdatedAt = UtcTime.Normalize(now);
    }

    /// <summary>Storage bounds only: whether the server accepts the content is <see cref="VoicePhraseChecks"/>'.</summary>
    private static void EnsureStorable(Guid id, VoicePhraseContent content)
    {
        if (id == Guid.Empty)
        {
            throw new DomainValidationException("id", "A voice phrase needs an id.");
        }

        if (StorageProblem(content) is { } problem)
        {
            throw new VoicePhraseInvalidException(problem);
        }
    }

    private static string? StorageProblem(VoicePhraseContent content) =>
        content.Language.Length > LanguageMaxLength ? VoicePhraseProblems.Language
        : content.Intent.Length > IntentMaxLength ? VoicePhraseProblems.Intent
        : content.Phrase.Length > PhraseMaxLength ? VoicePhraseProblems.PhraseLength
        : null;
}
