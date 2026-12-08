namespace Lotties.Domain.Exceptions;

/// <summary>
/// The server refuses one voice phrase entry (docs/design/53-voice-synonym-catalog.md section 4): <see cref="Problem"/> is
/// the check's code (<c>intent</c>, <c>slots</c>, <c>phrase_form</c>, <c>locked_medicine</c>, <c>corpus</c>,
/// <c>duplicate</c>, <c>limit_entries</c>, <c>not_published</c>, ...), the same word the phone's checks use;
/// <see cref="ConflictsWith"/> is the entry a duplicate repeats.
/// </summary>
public sealed class VoicePhraseInvalidException : DomainException
{
    public VoicePhraseInvalidException(string problem, Guid? conflictsWith = null)
        : base("voice_phrase_invalid", $"The voice phrase was refused: {problem}.")
    {
        Problem = problem;
        ConflictsWith = conflictsWith;
    }

    public string Problem { get; }

    public Guid? ConflictsWith { get; }

    public override IReadOnlyDictionary<string, object?> Details => new Dictionary<string, object?> { ["problem"] = Problem, ["conflictsWith"] = ConflictsWith };
}
