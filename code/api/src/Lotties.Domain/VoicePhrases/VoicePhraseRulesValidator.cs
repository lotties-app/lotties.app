using System.Text.RegularExpressions;

namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// The rules the voice phrase rules file must follow before the API checks entries with it (at startup and in tests;
/// docs/design/53-voice-synonym-catalog.md section 4.1): the supported format and schema, the document format it checks
/// for, the <c>{amount}</c> slot and its key <c>#</c>, positive limits, an intent registry without the locked intents
/// (undo and the medicine commands never take a phrase), and per language its letters, a base grammar under the cap, the
/// hard-refusal classes (medicine, negation, delete, undo), words in key form and the corpus keys.
/// </summary>
public static partial class VoicePhraseRulesValidator
{
    /// <summary>The commands no phrase may ever give (design 53 section 2.3: never delete; medicine by voice stays in code).</summary>
    public static readonly IReadOnlyList<string> LockedIntents = ["undo", "log_medication", "ask_medication_reminder"];

    /// <summary>
    /// The classes the file must lock: those that refuse before any phrase is tried (medicine, negation, delete, undo; design 53
    /// section 2.5), another person (section 2.1) and the measures the bottle does not read (section 2.4).
    /// </summary>
    public static readonly IReadOnlyList<string> RequiredClasses = ["medicine", "negation", "delete", "undo", "person", "measure"];

    /// <summary>Every rule broken, as readable messages; empty when the rules are valid.</summary>
    public static IReadOnlyList<string> Validate(VoicePhraseRules rules)
    {
        ArgumentNullException.ThrowIfNull(rules);
        var errors = new List<string>();
        CheckHeader(rules, errors);
        CheckLimits(rules.Limits, errors);
        CheckIntents(rules.Intents, errors);
        Check(rules.Languages.Count > 0, "languages must list at least one language.", errors);
        foreach (var language in rules.Languages)
        {
            CheckLanguage(language, rules.Limits, errors);
        }

        return errors;
    }

    /// <summary>Throws <see cref="InvalidOperationException"/> listing every broken rule.</summary>
    public static VoicePhraseRules EnsureValid(VoicePhraseRules rules)
    {
        var errors = Validate(rules);
        return errors.Count == 0
            ? rules
            : throw new InvalidOperationException($"The voice phrase rules are invalid:{Environment.NewLine}- {string.Join($"{Environment.NewLine}- ", errors)}");
    }

    private static void CheckHeader(VoicePhraseRules rules, List<string> errors)
    {
        Check(rules.Format == VoicePhraseRules.SupportedFormat, $"format must be {VoicePhraseRules.SupportedFormat}.", errors);
        Check(rules.Schema == VoicePhraseRules.SupportedSchema, $"schema must be {VoicePhraseRules.SupportedSchema}.", errors);
        Check(rules.DocumentFormat == VoicePhraseDocumentFormat.Format, $"document.format must be {VoicePhraseDocumentFormat.Format}.", errors);
        Check(rules.DocumentSchema == VoicePhraseDocumentFormat.Schema, $"document.schema must be {VoicePhraseDocumentFormat.Schema}.", errors);
        Check(rules.AmountSlot == VoicePhraseText.AmountSlot, $"amountSlot must be {VoicePhraseText.AmountSlot}.", errors);
        Check(rules.AmountKey == VoicePhraseText.AmountKey, $"amountKey must be {VoicePhraseText.AmountKey}.", errors);
    }

    private static void CheckLimits(VoicePhraseLimits limits, List<string> errors)
    {
        int[] all = [limits.EntriesPerLanguage, limits.AmountPerLanguage, limits.DocumentBytes, limits.PhoneDocumentBytes, limits.PhraseWords, limits.PhraseChars, limits.IdChars, limits.GrammarMaxPhrases, limits.AmountGrammarPhrases];
        Check(all.All(limit => limit > 0), "every limit must be positive.", errors);
        Check(limits.AmountPerLanguage <= limits.EntriesPerLanguage, "limits.amountPerLanguage must not exceed limits.entriesPerLanguage.", errors);
        Check(limits.DocumentBytes <= limits.PhoneDocumentBytes, "limits.documentBytes must not exceed limits.phoneDocumentBytes.", errors);
        Check(limits.IdChars >= VoicePhraseDocumentFormat.IdLength, $"limits.idChars must allow an entry id ({VoicePhraseDocumentFormat.IdLength} characters).", errors);
    }

    private static void CheckIntents(IReadOnlyList<VoicePhraseIntentRules> intents, List<string> errors)
    {
        Check(intents.Count > 0, "intents must list at least one intent.", errors);
        Check(intents.Select(intent => intent.Name).Distinct(StringComparer.Ordinal).Count() == intents.Count, "intent names must be unique.", errors);
        foreach (var intent in intents)
        {
            CheckIntent(intent, errors);
        }
    }

    private static void CheckIntent(VoicePhraseIntentRules intent, List<string> errors)
    {
        Check(SnakeCase().IsMatch(intent.Name), $"intent {intent.Name}: the name must be snake_case.", errors);
        Check(!LockedIntents.Contains(intent.Name), $"intent {intent.Name} is locked: no phrase may ever give it.", errors);
        Check(!intent.Amount || intent.Writes, $"intent {intent.Name}: only an intent that writes takes the amount slot.", errors);
        Check(intent.Slots.Select(slot => slot.Name).Distinct(StringComparer.Ordinal).Count() == intent.Slots.Count, $"intent {intent.Name}: slot names must be unique.", errors);
        foreach (var slot in intent.Slots)
        {
            Check(SnakeCase().IsMatch(slot.Name), $"intent {intent.Name}: slot {slot.Name} must be snake_case.", errors);
            Check(slot.Choices.Count > 0 && slot.Choices.Distinct().Count() == slot.Choices.Count, $"intent {intent.Name}: slot {slot.Name} needs distinct choices.", errors);
        }
    }

    private static void CheckLanguage(VoicePhraseLanguageRules language, VoicePhraseLimits limits, List<string> errors)
    {
        var at = $"language {language.Language}";
        Check(LanguageTag().IsMatch(language.Language), $"{at}: the tag must look like en or pt-BR.", errors);
        Check(language.Letters.Length > 0 && language.Letters.All(char.IsLower) && VoicePhraseText.IsNfc(language.Letters), $"{at}: letters must be lower-case letters in NFC.", errors);
        Check(language.BaseGrammarPhrases > 0 && language.BaseGrammarPhrases < limits.GrammarMaxPhrases, $"{at}: baseGrammarPhrases must be positive and under limits.grammarMaxPhrases.", errors);
        CheckLocked(language, at, errors);
        Check(language.NumberWords.Count > 0, $"{at}: numberWords must not be empty.", errors);
        Check(language.UnitWords.Count > 0, $"{at}: unitWords must not be empty.", errors);
        Check(!language.AmountFollowers.Overlaps(language.UnitWords) && !language.Locked.Any(locked => language.AmountFollowers.Overlaps(locked.Words)), $"{at}: amountFollowers must hold no unit word and no locked word.", errors);
        Check(language.CorpusKeys.Count > 0, $"{at}: corpusKeys must not be empty.", errors);
        string[][] lists = [[.. language.ContractionParts], [.. language.NumberWords], [.. language.UnitWords], [.. language.AmountFollowers], [.. language.Openers], [.. language.QuestionOpeners]];
        Check(lists.All(list => list.All(IsKeyWord)), $"{at}: every word must be in key form (lower case, no accents).", errors);
        Check(language.CorpusKeys.All(key => key.Length > 0), $"{at}: corpus keys must not be empty.", errors);
    }

    private static void CheckLocked(VoicePhraseLanguageRules language, string at, List<string> errors)
    {
        var names = language.Locked.Select(locked => locked.Name).ToArray();
        Check(names.Distinct(StringComparer.Ordinal).Count() == names.Length, $"{at}: locked class names must be unique.", errors);
        Check(RequiredClasses.All(names.Contains), $"{at}: the locked classes must include {string.Join(", ", RequiredClasses)}.", errors);
        foreach (var locked in language.Locked)
        {
            Check(ClassName().IsMatch(locked.Name), $"{at}: locked class {locked.Name} must be lower-case letters.", errors);
            Check(locked.Words.Count + locked.Sequences.Count > 0, $"{at}: locked class {locked.Name} must hold a word or a sequence.", errors);
            Check(locked.Words.All(IsKeyWord) && locked.Sequences.Concat(locked.Except).All(sequence => sequence.Count > 0 && sequence.All(IsKeyWord)), $"{at}: locked class {locked.Name} must hold words in key form.", errors);
        }
    }

    private static bool IsKeyWord(string word) => KeyWord().IsMatch(word);

    private static void Check(bool condition, string message, List<string> errors)
    {
        if (!condition)
        {
            errors.Add(message);
        }
    }

    [GeneratedRegex("^[a-z][a-z_]*$")]
    private static partial Regex SnakeCase();

    [GeneratedRegex("^[a-z]+$")]
    private static partial Regex ClassName();

    [GeneratedRegex("^[a-z]{2}(-[A-Z]{2})?$")]
    private static partial Regex LanguageTag();

    /// <summary>The form of a normalized word (phraseRules.test.ts "holds normalized words only"): <c>§</c> marks a joined token.</summary>
    [GeneratedRegex("^[a-z0-9§ ]+$")]
    private static partial Regex KeyWord();
}
