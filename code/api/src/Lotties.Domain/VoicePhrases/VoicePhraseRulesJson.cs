using System.Collections.Frozen;
using System.Text.Json;

namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// Reads <c>voice-phrase-rules.json</c> (schema 1, docs/design/53-voice-synonym-catalog.md section 4.1). Strict on the
/// shape: every member the server checks with must be present with its JSON type; anything else is a
/// <see cref="FormatException"/> naming the JSON path. Members it does not read (<c>_doc</c>) are ignored. The rules across
/// members are <see cref="VoicePhraseRulesValidator"/>'s.
/// </summary>
public static class VoicePhraseRulesJson
{
    public static VoicePhraseRules Parse(string json)
    {
        ArgumentNullException.ThrowIfNull(json);
        try
        {
            using var document = JsonDocument.Parse(json);
            return Read(document.RootElement);
        }
        catch (JsonException exception)
        {
            throw new FormatException($"The voice phrase rules are not valid JSON: {exception.Message}", exception);
        }
    }

    private static VoicePhraseRules Read(JsonElement root)
    {
        const string At = "$";
        var document = Member(root, "document", JsonValueKind.Object, At);
        return new VoicePhraseRules(
            String(root, "format", At),
            Int(root, "schema", At),
            String(document, "format", $"{At}.document"),
            Int(document, "schema", $"{At}.document"),
            String(root, "amountSlot", At),
            String(root, "amountKey", At),
            Limits(Member(root, "limits", JsonValueKind.Object, At), $"{At}.limits"),
            Member(root, "intents", JsonValueKind.Object, At).EnumerateObject().Select(intent => Intent(intent, $"{At}.intents.{intent.Name}")).ToArray(),
            Member(root, "languages", JsonValueKind.Object, At).EnumerateObject().Select(language => Language(language, $"{At}.languages.{language.Name}")).ToArray());
    }

    private static VoicePhraseLimits Limits(JsonElement limits, string at) =>
        new(
            Int(limits, "entriesPerLanguage", at),
            Int(limits, "amountPerLanguage", at),
            Int(limits, "documentBytes", at),
            Int(limits, "phoneDocumentBytes", at),
            Int(limits, "phraseWords", at),
            Int(limits, "phraseChars", at),
            Int(limits, "idChars", at),
            Int(limits, "grammarMaxPhrases", at),
            Int(limits, "amountGrammarPhrases", at));

    private static VoicePhraseIntentRules Intent(JsonProperty intent, string at)
    {
        Expect(intent.Value, JsonValueKind.Object, at);
        var slots = Member(intent.Value, "slots", JsonValueKind.Object, at)
            .EnumerateObject()
            .Select(slot => new VoicePhraseSlotRules(slot.Name, Choices(slot.Value, $"{at}.slots.{slot.Name}")))
            .ToArray();
        return new VoicePhraseIntentRules(intent.Name, Bool(intent.Value, "writes", at), Bool(intent.Value, "amount", at), slots);
    }

    private static string?[] Choices(JsonElement choices, string at)
    {
        Expect(choices, JsonValueKind.Array, at);
        return choices.EnumerateArray().Select((choice, index) => Choice(choice, $"{at}[{index}]")).ToArray();
    }

    private static string? Choice(JsonElement choice, string at) =>
        choice.ValueKind switch
        {
            JsonValueKind.Null => null,
            JsonValueKind.String => choice.GetString()!,
            _ => throw new FormatException($"{at} must be a string or null."),
        };

    private static VoicePhraseLanguageRules Language(JsonProperty language, string at)
    {
        var rules = language.Value;
        Expect(rules, JsonValueKind.Object, at);
        var locked = Member(rules, "locked", JsonValueKind.Array, at)
            .EnumerateArray()
            .Select((entry, index) => Locked(entry, $"{at}.locked[{index}]"))
            .ToArray();
        return new VoicePhraseLanguageRules(
            language.Name,
            String(rules, "letters", at),
            Words(rules, "contractionParts", at),
            Int(rules, "baseGrammarPhrases", at),
            locked,
            Words(rules, "numberWords", at),
            Words(rules, "unitWords", at),
            Words(rules, "amountFollowers", at),
            Words(rules, "openers", at),
            Words(rules, "questionOpeners", at),
            Words(rules, "corpusKeys", at));
    }

    private static VoicePhraseLockedClass Locked(JsonElement locked, string at)
    {
        Expect(locked, JsonValueKind.Object, at);
        return new VoicePhraseLockedClass(
            String(locked, "name", at),
            Words(locked, "words", at),
            Sequences(locked, "sequences", at),
            Sequences(locked, "except", at),
            Bool(locked, "writesOnly", at));
    }

    private static IReadOnlyList<string>[] Sequences(JsonElement locked, string name, string at) =>
        Member(locked, name, JsonValueKind.Array, at)
            .EnumerateArray()
            .Select((sequence, index) => (IReadOnlyList<string>)StringArray(sequence, $"{at}.{name}[{index}]"))
            .ToArray();

    private static FrozenSet<string> Words(JsonElement element, string name, string at) =>
        StringArray(Member(element, name, JsonValueKind.Array, at), $"{at}.{name}").ToFrozenSet(StringComparer.Ordinal);

    private static string[] StringArray(JsonElement array, string at)
    {
        Expect(array, JsonValueKind.Array, at);
        return array.EnumerateArray().Select((word, index) => word.ValueKind == JsonValueKind.String ? word.GetString()! : throw new FormatException($"{at}[{index}] must be a string.")).ToArray();
    }

    private static JsonElement Member(JsonElement element, string name, JsonValueKind kind, string at)
    {
        Expect(element, JsonValueKind.Object, at);
        if (!element.TryGetProperty(name, out var value))
        {
            throw new FormatException($"{at}.{name} is missing.");
        }

        Expect(value, kind, $"{at}.{name}");
        return value;
    }

    private static string String(JsonElement element, string name, string at) => Member(element, name, JsonValueKind.String, at).GetString()!;

    private static bool Bool(JsonElement element, string name, string at)
    {
        Expect(element, JsonValueKind.Object, at);
        return element.TryGetProperty(name, out var value) && value.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? value.GetBoolean()
            : throw new FormatException($"{at}.{name} must be true or false.");
    }

    private static int Int(JsonElement element, string name, string at) =>
        Member(element, name, JsonValueKind.Number, at).TryGetInt32(out var value) ? value : throw new FormatException($"{at}.{name} must be a whole number.");

    private static void Expect(JsonElement element, JsonValueKind kind, string at)
    {
        if (element.ValueKind != kind)
        {
            throw new FormatException($"{at} must be a JSON {kind.ToString().ToLowerInvariant()}.");
        }
    }
}
