namespace Lotties.Domain.Exceptions;

/// <summary>No voice phrases version with the number was published (version 0, the empty document, always exists).</summary>
public sealed class VoicePhraseVersionNotFoundException : DomainException
{
    public VoicePhraseVersionNotFoundException(int version)
        : base("voice_phrase_version_not_found", $"Voice phrases version {version} was not found.")
    {
        Version = version;
    }

    public int Version { get; }
}
