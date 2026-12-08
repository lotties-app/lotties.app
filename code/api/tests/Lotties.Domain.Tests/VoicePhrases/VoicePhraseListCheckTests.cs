using System.Text.Json.Nodes;
using Lotties.Domain.VoicePhrases;

namespace Lotties.Domain.Tests.VoicePhrases;

/// <summary>
/// The checks of a whole list (docs/design/53-voice-synonym-catalog.md sections 3.2 and 4.1, S4 and S6): duplicates and
/// the limits per language, attributed to the later entry as the phone does, and the counts the publish report stores.
/// </summary>
public sealed class VoicePhraseListCheckTests
{
    private static readonly IReadOnlyDictionary<string, string?> NoSlots = new Dictionary<string, string?>();
    private static readonly IReadOnlyDictionary<string, string?> AnyContent = new Dictionary<string, string?> { ["content"] = null };

    [Fact]
    public void ValidEntries_PassAndAreCounted()
    {
        var entries = new[]
        {
            Entry("pt-BR", "fralda de caca", "diaper", new Dictionary<string, string?> { ["diaper"] = "dirty" }),
            Entry("pt-BR", "mamá de {amount}", "bottle", AnyContent),
            Entry("en", "stinky diaper", "diaper", new Dictionary<string, string?> { ["diaper"] = "dirty" }),
        };

        var check = VoicePhraseChecks.CheckList(entries, ShippedVoicePhraseRules.Rules);

        Assert.True(check.Ok, string.Join(", ", check.Problems.Select(problem => problem.Code)));
        var portuguese = check.Counts.Single(count => count.Language == "pt-BR");
        Assert.Equal((2, 1, ShippedVoicePhraseRules.Rules.LanguageOf("pt-BR")!.BaseGrammarPhrases + 1 + 1550), (portuguese.Entries, portuguese.AmountEntries, portuguese.GrammarPhrases));
        Assert.Equal((1, 0), (check.Counts.Single(count => count.Language == "en").Entries, check.Counts.Single(count => count.Language == "en").AmountEntries));
    }

    [Fact]
    public void Duplicate_IsTheLaterEntryAndNamesTheFirst()
    {
        var first = Entry("pt-BR", "nanou", "sleep_start", NoSlots);
        var second = Entry("pt-BR", "nanôu", "sleep_start", NoSlots);

        var check = VoicePhraseChecks.CheckList([first, second], ShippedVoicePhraseRules.Rules);

        var problem = Assert.Single(check.Problems);
        Assert.Equal((second.Id, "duplicate", first.Id), (problem.EntryId!.Value, problem.Code, problem.ConflictsWith!.Value));
    }

    [Fact]
    public void SamePhraseInTheOtherLanguage_IsNoDuplicate()
    {
        var check = VoicePhraseChecks.CheckList([Entry("pt-BR", "zqab", "sleep_start", NoSlots), Entry("en", "zqab", "sleep_start", NoSlots)], ShippedVoicePhraseRules.Rules);

        Assert.True(check.Ok);
    }

    [Fact]
    public void FifthAmountPhrase_IsOverTheLimit()
    {
        var entries = new[] { "zuzu", "zaza", "zeze", "zizi", "zozo" }.Select(word => Entry("pt-BR", $"{word} {{amount}}", "bottle", AnyContent)).ToArray();

        var check = VoicePhraseChecks.CheckList(entries, ShippedVoicePhraseRules.Rules);

        var problem = Assert.Single(check.Problems);
        Assert.Equal((entries[4].Id, "limit_amount"), (problem.EntryId!.Value, problem.Code));
    }

    [Fact]
    public void EntryAfterTheTwoHundredth_IsOverTheLimit()
    {
        var entries = Words(201).Select(word => Entry("en", word, "sleep_start", NoSlots)).ToArray();

        var check = VoicePhraseChecks.CheckList(entries, ShippedVoicePhraseRules.Rules);

        var problem = Assert.Single(check.Problems);
        Assert.Equal((entries[200].Id, "limit_entries"), (problem.EntryId!.Value, problem.Code));
        Assert.Equal(200, check.Counts.Single(count => count.Language == "en").Entries);
    }

    [Fact]
    public void GrammarOverTheCap_IsRefusedFromTheEntryThatCrossesIt()
    {
        var rules = ShippedVoicePhraseRules.With(root => root["limits"]!["grammarMaxPhrases"] = ShippedVoicePhraseRules.Rules.LanguageOf("pt-BR")!.BaseGrammarPhrases + 2);
        var entries = Words(3).Select(word => Entry("pt-BR", word, "sleep_start", NoSlots)).ToArray();

        var check = VoicePhraseChecks.CheckList(entries, rules);

        var problem = Assert.Single(check.Problems);
        Assert.Equal((entries[2].Id, "limit_grammar"), (problem.EntryId!.Value, problem.Code));
    }

    [Fact]
    public void EntryWithAProblem_DoesNotCountForTheLaterOnes()
    {
        var refused = Entry("pt-BR", "zuzu dois", "sleep_start", NoSlots);
        var kept = Entry("pt-BR", "zuzu", "sleep_start", NoSlots);

        var check = VoicePhraseChecks.CheckList([refused, kept], ShippedVoicePhraseRules.Rules);

        Assert.Equal(("locked_number", refused.Id), (Assert.Single(check.Problems).Code, check.Problems[0].EntryId!.Value));
        Assert.Equal(1, check.Counts.Single(count => count.Language == "pt-BR").Entries);
    }

    [Fact]
    public void UnknownLanguage_IsAProblemOfItsOwn()
    {
        var entry = Entry("es", "zuzu", "sleep_start", NoSlots);

        var check = VoicePhraseChecks.CheckList([entry], ShippedVoicePhraseRules.Rules);

        Assert.Equal(("language", "es"), (Assert.Single(check.Problems).Code, check.Problems[0].Language));
        Assert.Equal("language", VoicePhraseChecks.EntryProblem(entry.Content, ShippedVoicePhraseRules.Rules));
    }

    private static VoicePhraseItem Entry(string language, string phrase, string intent, IReadOnlyDictionary<string, string?> slots) =>
        new(Guid.NewGuid(), new VoicePhraseContent(language, phrase, intent, slots, false));

    /// <summary>Distinct made-up words no list locks ("zqaa", "zqab", ...).</summary>
    private static IEnumerable<string> Words(int count) =>
        Enumerable.Range(0, count).Select(index => $"zq{(char)('a' + (index / 26))}{(char)('a' + (index % 26))}");
}
