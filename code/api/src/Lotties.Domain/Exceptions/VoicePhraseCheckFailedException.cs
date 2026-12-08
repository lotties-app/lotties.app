using Lotties.Domain.VoicePhrases;

namespace Lotties.Domain.Exceptions;

/// <summary>
/// Publish (or publish again) refused: the server's checks found problems in the list (docs/design/53-voice-synonym-catalog.md
/// section 4.2). <c>problems</c> lists each one: the entry (none for the document's size), its language, the code and, for a
/// duplicate, the entry it repeats.
/// </summary>
public sealed class VoicePhraseCheckFailedException : DomainException
{
    public VoicePhraseCheckFailedException(IReadOnlyList<VoicePhraseProblem> problems)
        : base("voice_phrase_check_failed", $"The voice phrases failed the server's checks ({problems?.Count ?? 0} problems); nothing was published.")
    {
        Problems = problems ?? throw new ArgumentNullException(nameof(problems));
    }

    public IReadOnlyList<VoicePhraseProblem> Problems { get; }

    public override IReadOnlyDictionary<string, object?> Details => new Dictionary<string, object?>
    {
        ["problems"] = Problems.Select(problem => new Dictionary<string, object?>
        {
            ["entryId"] = problem.EntryId,
            ["language"] = problem.Language,
            ["problem"] = problem.Code,
            ["conflictsWith"] = problem.ConflictsWith,
        }).ToArray(),
    };
}
