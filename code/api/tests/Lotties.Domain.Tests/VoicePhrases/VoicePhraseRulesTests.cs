using System.Text.Json.Nodes;
using Lotties.Domain.VoicePhrases;

namespace Lotties.Domain.Tests.VoicePhrases;

/// <summary>The shipped rules file (code/api/data/voice-phrase-rules.json, linked into the test output), read once.</summary>
internal static class ShippedVoicePhraseRules
{
    private static readonly Lazy<string> Text = new(() => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "VoicePhrases", "voice-phrase-rules.json")));

    private static readonly Lazy<VoicePhraseRules> Parsed = new(() => VoicePhraseRulesValidator.EnsureValid(VoicePhraseRulesJson.Parse(Json)));

    public static string Json => Text.Value;

    public static VoicePhraseRules Rules => Parsed.Value;

    /// <summary>The shipped file with one change applied to its JSON tree, parsed.</summary>
    public static VoicePhraseRules With(Action<JsonNode> change)
    {
        var root = JsonNode.Parse(Json)!;
        change(root);
        return VoicePhraseRulesJson.Parse(root.ToJsonString());
    }
}

/// <summary>
/// The rules file the API embeds and checks at startup (docs/design/53-voice-synonym-catalog.md section 4.1): the shipped
/// file is valid, and the validator refuses a file that would weaken the checks.
/// </summary>
public sealed class VoicePhraseRulesTests
{
    [Fact]
    public void ShippedFile_IsValidAndCoversBothLanguagesAndTheRegistry()
    {
        var rules = ShippedVoicePhraseRules.Rules;

        Assert.Empty(VoicePhraseRulesValidator.Validate(rules));
        Assert.Equal(["pt-BR", "en"], rules.Languages.Select(language => language.Language));
        Assert.Equal(12, rules.Intents.Count);
        Assert.Equal((200, 4, 65536, 8, 60), (rules.Limits.EntriesPerLanguage, rules.Limits.AmountPerLanguage, rules.Limits.DocumentBytes, rules.Limits.PhraseWords, rules.Limits.PhraseChars));
        Assert.True(rules.IntentOf("bottle") is { Writes: true, Amount: true });
        Assert.Null(rules.IntentOf("undo"));
        Assert.Null(rules.IntentOf("constructor"));
        Assert.All(rules.Languages, language => Assert.True(language.CorpusKeys.Count > 300));
    }

    [Theory]
    [InlineData("format must be lotties-voice-phrase-rules")]
    [InlineData("schema must be 1")]
    [InlineData("document.format must be lotties-voice-phrases")]
    [InlineData("amountSlot must be {amount}")]
    public void Validator_RefusesAnotherFormatOrSlot(string expected)
    {
        var rules = ShippedVoicePhraseRules.With(root =>
        {
            root["format"] = "other";
            root["schema"] = 2;
            root["document"]!["format"] = "other";
            root["amountSlot"] = "{n}";
        });

        Assert.Contains(VoicePhraseRulesValidator.Validate(rules), error => error.StartsWith(expected, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("undo")]
    [InlineData("log_medication")]
    [InlineData("ask_medication_reminder")]
    public void Validator_RefusesALockedIntent(string intent)
    {
        var rules = ShippedVoicePhraseRules.With(root => root["intents"]![intent] = JsonNode.Parse("""{ "writes": true, "amount": false, "slots": {} }"""));

        var error = Assert.Throws<InvalidOperationException>(() => VoicePhraseRulesValidator.EnsureValid(rules));

        Assert.Contains($"intent {intent} is locked", error.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("medicine")]
    [InlineData("negation")]
    [InlineData("delete")]
    [InlineData("undo")]
    [InlineData("person")]
    [InlineData("measure")]
    public void Validator_RefusesALanguageWithoutARequiredClass(string lockedClass)
    {
        var rules = ShippedVoicePhraseRules.With(root =>
        {
            var locked = root["languages"]!["en"]!["locked"]!.AsArray();
            locked.Remove(locked.Single(node => node!["name"]!.GetValue<string>() == lockedClass));
        });

        Assert.Contains(VoicePhraseRulesValidator.Validate(rules), error => error.StartsWith("language en: the locked classes must include", StringComparison.Ordinal));
    }

    [Fact]
    public void Validator_RefusesWordsNotInKeyForm()
    {
        var rules = ShippedVoicePhraseRules.With(root => root["languages"]!["pt-BR"]!["numberWords"]!.AsArray().Add("Dois"));

        Assert.Contains("language pt-BR: every word must be in key form (lower case, no accents).", VoicePhraseRulesValidator.Validate(rules));
    }

    [Theory]
    [InlineData("ml")]
    [InlineData("cups")]
    public void Validator_RefusesAnAmountFollowerThatIsAUnitOrALockedWord(string follower)
    {
        var rules = ShippedVoicePhraseRules.With(root => root["languages"]!["en"]!["amountFollowers"]!.AsArray().Add(follower));

        Assert.Contains("language en: amountFollowers must hold no unit word and no locked word.", VoicePhraseRulesValidator.Validate(rules));
    }

    [Theory]
    [InlineData("pt-BR", "mamá de {amount} colheres", "bottle", "content", null, "locked_measure")]
    [InlineData("pt-BR", "mamá de {amount} bem cheia", "bottle", "content", null, "locked_measure")]
    [InlineData("en", "baba of {amount} cups", "bottle", "content", null, "locked_measure")]
    [InlineData("en", "formula {amount} scoops", "bottle", "content", "formula", "locked_measure")]
    [InlineData("pt-BR", "mamá de {amount} de fórmula", "bottle", "content", "formula", null)]
    [InlineData("pt-BR", "mamá de {amount} de leite da mãe", "bottle", "content", "breast_milk", null)]
    [InlineData("en", "baba {amount} of formula", "bottle", "content", "formula", null)]
    [InlineData("pt-BR", "esquece isso", "nursing_stop", null, null, "locked_undo")]
    [InlineData("pt-BR", "deixa pra lá", "sleep_end", null, null, "locked_undo")]
    [InlineData("en", "wrong one", "nursing_stop", null, null, "locked_undo")]
    [InlineData("pt-BR", "a mãe dormiu", "sleep_start", null, null, "locked_person")]
    [InlineData("en", "grandma fell asleep", "sleep_start", null, null, "locked_person")]
    public void Checks_RefuseMeasuresUndoAndAnotherPerson(string language, string phrase, string intent, string? slot, string? value, string? expected)
    {
        var slots = slot is null ? new Dictionary<string, string?>() : new Dictionary<string, string?> { [slot] = value };

        var problem = VoicePhraseChecks.EntryProblem(new VoicePhraseContent(language, phrase, intent, slots, false), ShippedVoicePhraseRules.Rules);

        Assert.Equal(expected, problem);
    }

    [Fact]
    public void Parser_RefusesAMissingMemberNamingItsPath()
    {
        var root = JsonNode.Parse(ShippedVoicePhraseRules.Json)!;
        root["languages"]!["en"]!.AsObject().Remove("corpusKeys");

        var error = Assert.Throws<FormatException>(() => VoicePhraseRulesJson.Parse(root.ToJsonString()));

        Assert.Equal("$.languages.en.corpusKeys is missing.", error.Message);
    }

    [Fact]
    public void Parser_RefusesMalformedJson()
    {
        Assert.Throws<FormatException>(() => VoicePhraseRulesJson.Parse("{ not json"));
    }
}
