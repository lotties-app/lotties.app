namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// The voice phrases tables of the Lotties database (docs/design/53-voice-synonym-catalog.md section 3.1; control plane,
/// never in a family's own database or a backup): the draft entries, the append-only versions and the change log.
/// </summary>
public interface IVoicePhraseRepository
{
    /// <summary>The whole draft, read only (at most a few hundred rows).</summary>
    Task<IReadOnlyList<VoicePhraseEntry>> ListEntriesAsync(CancellationToken cancellationToken = default);

    /// <summary>One draft entry, tracked for a change or a removal.</summary>
    Task<VoicePhraseEntry?> FindEntryAsync(Guid id, CancellationToken cancellationToken = default);

    void AddEntry(VoicePhraseEntry entry);

    void RemoveEntry(VoicePhraseEntry entry);

    /// <summary>The highest stored version, or <c>null</c> before the first publish (version 0, the empty document).</summary>
    Task<VoicePhraseVersion?> FindCurrentVersionAsync(CancellationToken cancellationToken = default);

    Task<VoicePhraseVersion?> FindVersionAsync(int version, CancellationToken cancellationToken = default);

    /// <summary>Every stored version without its document, newest first, with the publisher's display name when known.</summary>
    Task<IReadOnlyList<VoicePhraseVersionSummary>> ListVersionsAsync(CancellationToken cancellationToken = default);

    void AddVersion(VoicePhraseVersion version);

    void AddChange(VoicePhraseChange change);

    /// <summary>The change log, newest first: at most <paramref name="limit"/> changes, older than <paramref name="before"/> when given.</summary>
    Task<IReadOnlyList<VoicePhraseChangeSummary>> ListChangesAsync(int limit, DateTimeOffset? before, CancellationToken cancellationToken = default);

    /// <summary>Replaces the whole draft with <paramref name="entries"/> and records <paramref name="change"/>, in one transaction.</summary>
    Task ReplaceEntriesAsync(IReadOnlyList<VoicePhraseEntry> entries, VoicePhraseChange change, CancellationToken cancellationToken = default);

    /// <summary>
    /// Saves; a lost race (an entry changed meanwhile, the same phrase key added twice, two publishes for one version
    /// number) is <see cref="Exceptions.ConcurrentModificationException"/>: nothing was saved.
    /// </summary>
    Task SaveChangesAsync(CancellationToken cancellationToken = default);
}

/// <summary>A version without its document (the history list).</summary>
public sealed record VoicePhraseVersionSummary(
    int Version,
    int Schema,
    string Sha256,
    int EntryCount,
    DateTimeOffset PublishedAt,
    Guid? PublishedByUserId,
    string? PublishedByName,
    int? RepublishedFrom);

/// <summary>A change with its actor's display name when known (her account still exists).</summary>
public sealed record VoicePhraseChangeSummary(VoicePhraseChange Change, string? ActorName);
