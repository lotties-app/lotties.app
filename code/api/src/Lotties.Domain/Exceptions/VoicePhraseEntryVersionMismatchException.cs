namespace Lotties.Domain.Exceptions;

/// <summary>
/// The entry's version the caller expected (<c>If-Match</c>) is not the stored one: someone changed the entry in between.
/// The answer carries <see cref="CurrentVersion"/>; reload the draft and apply the change again.
/// </summary>
public sealed class VoicePhraseEntryVersionMismatchException : DomainException
{
    public VoicePhraseEntryVersionMismatchException(Guid entryId, int expectedVersion, int currentVersion)
        : base("voice_phrase_entry_version_mismatch", $"Voice phrase entry {entryId} is at version {currentVersion}, not {expectedVersion}; reload the draft and try again.")
    {
        EntryId = entryId;
        ExpectedVersion = expectedVersion;
        CurrentVersion = currentVersion;
    }

    public Guid EntryId { get; }

    public int ExpectedVersion { get; }

    public int CurrentVersion { get; }

    public override IReadOnlyDictionary<string, object?> Details => new Dictionary<string, object?> { ["currentVersion"] = CurrentVersion };
}
