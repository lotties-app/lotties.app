namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// The server's structural checks of the voice phrases (docs/design/53-voice-synonym-catalog.md sections 4.1 and 4.2), a
/// line-by-line port of <c>code/web/src/voice/phrases/phraseRules.ts</c> (<c>serverEntryProblem</c>, <c>serverDuplicate</c>,
/// <c>serverKey</c>) over the exported rules only, pinned by the shared vectors (<c>voicePhraseVectors.json</c>):
/// <list type="bullet">
/// <item>S1: the language and the intent are the rules', the slots are exactly the intent's with one of their choices;</item>
/// <item>S2: lower-case letters of the language in NFC, single spaces, at most 8 words and 60 characters, one <c>{amount}</c>
/// exactly when the intent takes it and another word with it, no English contraction part;</item>
/// <item>S3: no word (outside the class's <c>except</c> sequences) or word sequence of a locked class (question words only for
/// an intent that writes), no number word, a unit word only right after the slot, right after the slot only a unit word or
/// an allowed follower (<c>locked_measure</c>), and (writes only) no question opener first;</item>
/// <item>S4 (<see cref="IsDuplicate"/>): no two entries of a language with the same key, or two <c>{amount}</c> phrases that
/// read the same amount unless both fix different units;</item>
/// <item>S5: the phrase's <see cref="ServerKey"/> is not the key of a sentence of the adversarial corpus;</item>
/// <item>S6 (<see cref="CheckList"/>): the entries, <c>{amount}</c> phrases and grammar phrases per language stay under the limits.</item>
/// </list>
/// The phone re-checks every entry with its own parser and decides (rule T and the full corpus run only there). Pure.
/// </summary>
public static class VoicePhraseChecks
{
    /// <summary>S1, S2, S3 and S5 of one entry, in the order the phone checks them: the first problem's code, or <c>null</c>.</summary>
    public static string? EntryProblem(VoicePhraseContent entry, VoicePhraseRules rules)
    {
        ArgumentNullException.ThrowIfNull(entry);
        ArgumentNullException.ThrowIfNull(rules);
        if (rules.LanguageOf(entry.Language) is not { } language)
        {
            return VoicePhraseProblems.Language;
        }

        if (rules.IntentOf(entry.Intent) is not { } intent)
        {
            return VoicePhraseProblems.Intent;
        }

        return SlotsMatch(intent, entry.Slots)
            ? FormProblem(entry.Phrase, intent, language, rules) ?? LockedProblem(entry.Phrase, intent, language) ?? CorpusProblem(entry.Phrase, language)
            : VoicePhraseProblems.Slots;
    }

    /// <summary>The key the server compares phrases with (S4, S5): <see cref="VoicePhraseText.Key"/>, a unit right after <c>#</c> dropped.</summary>
    public static string ServerKey(string phrase, VoicePhraseLanguageRules language)
    {
        ArgumentNullException.ThrowIfNull(phrase);
        ArgumentNullException.ThrowIfNull(language);
        var words = VoicePhraseText.KeyWords(phrase);
        return string.Join(' ', words.Where((word, index) => !IsUnitAfterSlot(words, index, language)));
    }

    /// <summary>
    /// S4 between two phrases of one language that each passed <see cref="EntryProblem"/>: the same key, or two <c>{amount}</c>
    /// phrases with the same <see cref="ServerKey"/> unless both fix different units.
    /// </summary>
    public static bool IsDuplicate(string first, string second, VoicePhraseLanguageRules language)
    {
        ArgumentNullException.ThrowIfNull(first);
        ArgumentNullException.ThrowIfNull(second);
        ArgumentNullException.ThrowIfNull(language);
        if (VoicePhraseText.Key(first) == VoicePhraseText.Key(second))
        {
            return true;
        }

        if (ServerKey(first, language) != ServerKey(second, language) || !HasSlot(first) || !HasSlot(second))
        {
            return false;
        }

        var (unitOfFirst, unitOfSecond) = (FixedUnit(first, language), FixedUnit(second, language));
        return unitOfFirst is null || unitOfSecond is null || unitOfFirst == unitOfSecond;
    }

    /// <summary>
    /// Every check of a whole list (a draft, or a document to publish again), language by language in the given order, the
    /// first problem of each entry: S6 entries (by position), S1-S3 and S5, S4 against the entries kept before it, S6
    /// <c>{amount}</c> phrases and grammar phrases. An entry with a problem does not count for the later ones, as on the phone.
    /// The document's size is the caller's (it needs the serialized document).
    /// </summary>
    public static VoicePhraseListCheck CheckList(IReadOnlyList<VoicePhraseItem> entries, VoicePhraseRules rules)
    {
        ArgumentNullException.ThrowIfNull(entries);
        ArgumentNullException.ThrowIfNull(rules);
        var problems = entries
            .Where(entry => rules.LanguageOf(entry.Content.Language) is null)
            .Select(entry => new VoicePhraseProblem(entry.Id, entry.Content.Language, VoicePhraseProblems.Language, null))
            .ToList();
        var counts = rules.Languages.Select(language => CheckLanguage(entries, language, rules, problems)).ToArray();
        return new VoicePhraseListCheck(problems, counts);
    }

    private static VoicePhraseLanguageCount CheckLanguage(IReadOnlyList<VoicePhraseItem> entries, VoicePhraseLanguageRules language, VoicePhraseRules rules, List<VoicePhraseProblem> problems)
    {
        var tally = new LanguageTally(language, rules);
        var ofLanguage = entries.Where(entry => entry.Content.Language == language.Language).ToArray();
        for (var index = 0; index < ofLanguage.Length; index++)
        {
            tally.Admit(ofLanguage[index], index, problems);
        }

        return tally.Count;
    }

    private static bool SlotsMatch(VoicePhraseIntentRules intent, IReadOnlyDictionary<string, string?> slots) =>
        slots.Count == intent.Slots.Count && intent.Slots.All(slot => slots.TryGetValue(slot.Name, out var value) && slot.Choices.Contains(value));

    private static string? FormProblem(string phrase, VoicePhraseIntentRules intent, VoicePhraseLanguageRules language, VoicePhraseRules rules)
    {
        if (!VoicePhraseText.IsNfc(phrase) || phrase != VoicePhraseText.Lower(phrase))
        {
            return VoicePhraseProblems.PhraseForm;
        }

        var words = phrase.Split(' ');
        if (words.Any(word => word != rules.AmountSlot && !IsWord(word, language)) || words.Any(language.ContractionParts.Contains))
        {
            return VoicePhraseProblems.PhraseForm;
        }

        if (words.Length > rules.Limits.PhraseWords || phrase.Length > rules.Limits.PhraseChars)
        {
            return VoicePhraseProblems.PhraseLength;
        }

        var slots = words.Count(word => word == rules.AmountSlot);
        return slots != (intent.Amount ? 1 : 0) || (intent.Amount && words.Length < 2) ? VoicePhraseProblems.AmountSlot : null;
    }

    private static string? LockedProblem(string phrase, VoicePhraseIntentRules intent, VoicePhraseLanguageRules language)
    {
        var keys = VoicePhraseText.KeyWords(phrase);
        var locked = language.Locked.FirstOrDefault(candidate => (intent.Writes || !candidate.WritesOnly) && Holds(keys, candidate));
        if (locked is not null)
        {
            return VoicePhraseProblems.Locked(locked.Name);
        }

        if (keys.Any(key => key != VoicePhraseText.AmountKey && language.NumberWords.Contains(key)))
        {
            return VoicePhraseProblems.LockedNumber;
        }

        if (keys.Where((key, index) => language.UnitWords.Contains(key) && (index == 0 || keys[index - 1] != VoicePhraseText.AmountKey)).Any())
        {
            return VoicePhraseProblems.LockedUnit;
        }

        if (keys.Where((key, index) => key == VoicePhraseText.AmountKey && index + 1 < keys.Count && !IsAllowedAfterSlot(keys[index + 1], language)).Any())
        {
            return VoicePhraseProblems.LockedMeasure;
        }

        return intent.Writes && keys.FirstOrDefault(key => !language.Openers.Contains(key)) is { } first && language.QuestionOpeners.Contains(first)
            ? VoicePhraseProblems.LockedQuestion
            : null;
    }

    private static string? CorpusProblem(string phrase, VoicePhraseLanguageRules language) =>
        language.CorpusKeys.Contains(ServerKey(phrase, language)) ? VoicePhraseProblems.Corpus : null;

    private static bool Holds(IReadOnlyList<string> keys, VoicePhraseLockedClass locked)
    {
        var excepted = ExceptedPositions(keys, locked.Except);
        return keys.Where((key, index) => !excepted.Contains(index) && locked.Words.Contains(key)).Any()
            || locked.Sequences.Any(sequence => HoldsSequence(keys, sequence));
    }

    /// <summary>The positions of <paramref name="keys"/> inside an occurrence of one of <paramref name="sequences"/>.</summary>
    private static HashSet<int> ExceptedPositions(IReadOnlyList<string> keys, IReadOnlyList<IReadOnlyList<string>> sequences) =>
        [.. sequences.SelectMany(sequence => StartsOf(keys, sequence).SelectMany(start => Enumerable.Range(start, sequence.Count)))];

    private static bool HoldsSequence(IReadOnlyList<string> keys, IReadOnlyList<string> sequence) => StartsOf(keys, sequence).Any();

    private static IEnumerable<int> StartsOf(IReadOnlyList<string> keys, IReadOnlyList<string> sequence) =>
        sequence.Count == 0
            ? []
            : Enumerable.Range(0, Math.Max(0, keys.Count - sequence.Count + 1)).Where(start => sequence.Select((word, offset) => keys[start + offset] == word).All(same => same));

    private static bool IsAllowedAfterSlot(string key, VoicePhraseLanguageRules language) =>
        language.UnitWords.Contains(key) || language.AmountFollowers.Contains(key);

    private static bool IsWord(string word, VoicePhraseLanguageRules language) => word.Length > 0 && word.All(language.IsLetter);

    private static bool IsUnitAfterSlot(IReadOnlyList<string> words, int index, VoicePhraseLanguageRules language) =>
        index > 0 && words[index - 1] == VoicePhraseText.AmountKey && language.UnitWords.Contains(words[index]);

    private static bool HasSlot(string phrase) => VoicePhraseText.KeyWords(phrase).Contains(VoicePhraseText.AmountKey);

    /// <summary>The unit an <c>{amount}</c> phrase fixes right after its slot, or <c>null</c>.</summary>
    private static string? FixedUnit(string phrase, VoicePhraseLanguageRules language)
    {
        var keys = VoicePhraseText.KeyWords(phrase);
        var at = keys.ToList().IndexOf(VoicePhraseText.AmountKey);
        var next = at < 0 || at + 1 >= keys.Count ? null : keys[at + 1];
        return next is not null && language.UnitWords.Contains(next) ? next : null;
    }

    /// <summary>The running S4 and S6 state of one language while a list is checked.</summary>
    private sealed class LanguageTally(VoicePhraseLanguageRules language, VoicePhraseRules rules)
    {
        private readonly List<VoicePhraseItem> _kept = [];
        private int _amountEntries;
        private int _grammarPhrases = language.BaseGrammarPhrases;

        public VoicePhraseLanguageCount Count => new(language.Language, _kept.Count, _amountEntries, _grammarPhrases);

        public void Admit(VoicePhraseItem entry, int index, List<VoicePhraseProblem> problems)
        {
            var (code, conflictsWith) = ProblemOf(entry, index);
            if (code is not null)
            {
                problems.Add(new VoicePhraseProblem(entry.Id, language.Language, code, conflictsWith));
                return;
            }

            _kept.Add(entry);
            _amountEntries += HasSlot(entry.Content.Phrase) ? 1 : 0;
            _grammarPhrases += GrammarPhrasesOf(entry);
        }

        private (string? Code, Guid? ConflictsWith) ProblemOf(VoicePhraseItem entry, int index)
        {
            if (index >= rules.Limits.EntriesPerLanguage)
            {
                return (VoicePhraseProblems.LimitEntries, null);
            }

            if (EntryProblem(entry.Content, rules) is { } problem)
            {
                return (problem, null);
            }

            if (_kept.FirstOrDefault(kept => IsDuplicate(kept.Content.Phrase, entry.Content.Phrase, language)) is { } duplicate)
            {
                return (VoicePhraseProblems.Duplicate, duplicate.Id);
            }

            return (LimitProblem(entry), null);
        }

        private string? LimitProblem(VoicePhraseItem entry)
        {
            if (HasSlot(entry.Content.Phrase) && _amountEntries >= rules.Limits.AmountPerLanguage)
            {
                return VoicePhraseProblems.LimitAmount;
            }

            return _grammarPhrases + GrammarPhrasesOf(entry) > rules.Limits.GrammarMaxPhrases ? VoicePhraseProblems.LimitGrammar : null;
        }

        private int GrammarPhrasesOf(VoicePhraseItem entry) => HasSlot(entry.Content.Phrase) ? rules.Limits.AmountGrammarPhrases : 1;
    }
}

/// <summary>
/// One problem of a checked list: the entry and its language (both none for the whole document, such as its size), the code,
/// and for a duplicate the entry it repeats.
/// </summary>
public sealed record VoicePhraseProblem(Guid? EntryId, string? Language, string Code, Guid? ConflictsWith)
{
    /// <summary>A problem of the whole document (no entry, no language).</summary>
    public static VoicePhraseProblem OfDocument(string code) => new(null, null, code, null);
}

/// <summary>What a language's kept entries add up to (S6).</summary>
public sealed record VoicePhraseLanguageCount(string Language, int Entries, int AmountEntries, int GrammarPhrases);

/// <summary>The result of <see cref="VoicePhraseChecks.CheckList"/>.</summary>
public sealed record VoicePhraseListCheck(IReadOnlyList<VoicePhraseProblem> Problems, IReadOnlyList<VoicePhraseLanguageCount> Counts)
{
    public bool Ok => Problems.Count == 0;

    /// <summary>The first problem of <paramref name="entryId"/>, or <c>null</c>.</summary>
    public VoicePhraseProblem? ProblemOf(Guid entryId) => Problems.FirstOrDefault(problem => problem.EntryId == entryId);
}
