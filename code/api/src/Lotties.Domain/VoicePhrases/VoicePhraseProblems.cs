namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// The problem codes of the voice phrase checks (docs/design/53-voice-synonym-catalog.md section 4.1), the same words the
/// phone's checks use (<c>phraseGate.ts</c> <c>PhraseDropCode</c>) so the admin screen shows one text per code.
/// </summary>
public static class VoicePhraseProblems
{
    /// <summary>The language is not one of the rules' (<c>pt-BR</c>, <c>en</c>).</summary>
    public const string Language = "language";

    public const string Intent = "intent";
    public const string Slots = "slots";
    public const string PhraseForm = "phrase_form";
    public const string PhraseLength = "phrase_length";
    public const string AmountSlot = "amount_slot";
    public const string LockedNumber = "locked_number";
    public const string LockedUnit = "locked_unit";
    public const string LockedQuestion = "locked_question";

    /// <summary>A measure the bottle does not read (a scoop, a cup), or a word right after the slot that is not a unit or an allowed follower.</summary>
    public const string LockedMeasure = "locked_measure";
    public const string Corpus = "corpus";
    public const string Duplicate = "duplicate";
    public const string LimitEntries = "limit_entries";
    public const string LimitAmount = "limit_amount";
    public const string LimitGrammar = "limit_grammar";

    /// <summary>The published document would be larger than the limit (a problem of the whole list, no entry).</summary>
    public const string LimitDocument = "limit_document";

    /// <summary>Trust is set only on an entry the current version already holds as it is.</summary>
    public const string NotPublished = "not_published";

    /// <summary>The code of a locked class (<c>locked_medicine</c>, <c>locked_wake</c>, ...).</summary>
    public static string Locked(string lockedClass) => $"locked_{lockedClass}";
}
