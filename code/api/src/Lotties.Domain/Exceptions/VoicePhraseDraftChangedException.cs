namespace Lotties.Domain.Exceptions;

/// <summary>
/// Publish refused: the draft is not the one the admin checked (its hash differs from <c>draftSha256</c>). The answer
/// carries the current hash; reload the draft, check it again and publish.
/// </summary>
public sealed class VoicePhraseDraftChangedException : DomainException
{
    public VoicePhraseDraftChangedException(string currentDraftSha256)
        : base("voice_phrase_draft_changed", "The voice phrases draft changed since it was checked; reload it, check it again and publish.")
    {
        CurrentDraftSha256 = currentDraftSha256;
    }

    public string CurrentDraftSha256 { get; }

    public override IReadOnlyDictionary<string, object?> Details => new Dictionary<string, object?> { ["draftSha256"] = CurrentDraftSha256 };
}
