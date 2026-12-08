namespace Lotties.Domain.Exceptions;

/// <summary>The voice phrases draft holds no entry with the id (docs/design/53-voice-synonym-catalog.md section 3.3).</summary>
public sealed class VoicePhraseEntryNotFoundException : DomainException
{
    public VoicePhraseEntryNotFoundException(Guid entryId)
        : base("voice_phrase_entry_not_found", $"Voice phrase entry {entryId} was not found in the draft.")
    {
        EntryId = entryId;
    }

    public Guid EntryId { get; }
}
