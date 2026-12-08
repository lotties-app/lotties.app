using System.Globalization;
using System.Security.Cryptography;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Unicode;
using Lotties.Domain.VoicePhrases;

namespace Lotties.Application.VoicePhrases;

/// <summary>
/// Writes and reads the voice phrases document, schema 1 (docs/design/53-voice-synonym-catalog.md section 3.2, read on the
/// phone by <c>voice/phrases/phraseFormat.ts</c>): <c>format</c>, <c>schema</c>, <c>version</c>, <c>publishedAt</c> (UTC, whole
/// seconds; <c>null</c> for version 0) and per language the entries <c>{ id, phrase, intent, slots, trusted }</c>. The bytes
/// written are the bytes served and hashed, so the output is deterministic: languages in the rules' order (any other after
/// them, ordinal), entries in the given order, slot names ordinal. Latin letters (the pt-BR accents included) are written as
/// themselves, not as <c>\uXXXX</c> escapes, so an accented phrase costs its UTF-8 bytes against the document size limit; the
/// encoder still escapes the HTML-sensitive characters (phrases are letters only, so none ever appears in one).
/// </summary>
internal static class VoicePhraseDocument
{
    private static readonly JsonWriterOptions WriterOptions = new()
    {
        Indented = false,
        Encoder = JavaScriptEncoder.Create(UnicodeRanges.BasicLatin, UnicodeRanges.Latin1Supplement),
    };

    /// <summary>The document of <paramref name="version"/> holding <paramref name="entries"/> (each under its language).</summary>
    public static byte[] Write(int version, DateTimeOffset? publishedAt, IReadOnlyList<VoicePhraseItem> entries, VoicePhraseRules rules)
    {
        ArgumentNullException.ThrowIfNull(entries);
        ArgumentNullException.ThrowIfNull(rules);
        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer, WriterOptions))
        {
            writer.WriteStartObject();
            writer.WriteString("format", VoicePhraseDocumentFormat.Format);
            writer.WriteNumber("schema", VoicePhraseDocumentFormat.Schema);
            writer.WriteNumber("version", version);
            WritePublishedAt(writer, publishedAt);
            writer.WriteStartObject("languages");
            foreach (var language in LanguagesOf(entries, rules))
            {
                WriteLanguage(writer, language, entries.Where(entry => entry.Content.Language == language));
            }

            writer.WriteEndObject();
            writer.WriteEndObject();
        }

        return buffer.ToArray();
    }

    /// <summary>The built-in empty document, version 0 (the feature off, or nothing published): no language at all.</summary>
    public static byte[] Empty { get; } = WriteEmpty();

    /// <summary>Lower-case hex SHA-256 of <paramref name="bytes"/>.</summary>
    public static string Sha256Of(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    /// <summary>
    /// The entries of a stored document, in document order. A stored document was written by <see cref="Write"/>; anything
    /// else is a corrupt row (<see cref="InvalidOperationException"/>).
    /// </summary>
    public static IReadOnlyList<VoicePhraseItem> ReadEntries(string document)
    {
        ArgumentNullException.ThrowIfNull(document);
        try
        {
            using var json = JsonDocument.Parse(document);
            return json.RootElement.GetProperty("languages").EnumerateObject().SelectMany(ReadLanguage).ToArray();
        }
        catch (Exception exception) when (exception is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            throw new InvalidOperationException("A stored voice phrases document is not a readable schema 1 document.", exception);
        }
    }

    /// <summary>
    /// The draft in the order it is written and hashed: language (the rules' order), intent (the rules' order), phrase key,
    /// id. Independent of when entries were added, so the same draft always gives the same document.
    /// </summary>
    public static IReadOnlyList<VoicePhraseEntry> Ordered(IEnumerable<VoicePhraseEntry> entries, VoicePhraseRules rules)
    {
        ArgumentNullException.ThrowIfNull(entries);
        ArgumentNullException.ThrowIfNull(rules);
        var languages = rules.Languages.Select(language => language.Language).ToList();
        var intents = rules.Intents.Select(intent => intent.Name).ToList();
        return entries
            .OrderBy(entry => IndexOf(languages, entry.Language))
            .ThenBy(entry => entry.Language, StringComparer.Ordinal)
            .ThenBy(entry => IndexOf(intents, entry.Intent))
            .ThenBy(entry => entry.Intent, StringComparer.Ordinal)
            .ThenBy(entry => entry.PhraseKey, StringComparer.Ordinal)
            .ThenBy(entry => entry.Id)
            .ToArray();
    }

    private static byte[] WriteEmpty()
    {
        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer, WriterOptions))
        {
            writer.WriteStartObject();
            writer.WriteString("format", VoicePhraseDocumentFormat.Format);
            writer.WriteNumber("schema", VoicePhraseDocumentFormat.Schema);
            writer.WriteNumber("version", VoicePhraseDocumentFormat.EmptyVersion);
            writer.WriteNull("publishedAt");
            writer.WriteStartObject("languages");
            writer.WriteEndObject();
            writer.WriteEndObject();
        }

        return buffer.ToArray();
    }

    private static void WritePublishedAt(Utf8JsonWriter writer, DateTimeOffset? publishedAt)
    {
        if (publishedAt is { } at)
        {
            writer.WriteString("publishedAt", at.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture));
            return;
        }

        writer.WriteNull("publishedAt");
    }

    private static void WriteLanguage(Utf8JsonWriter writer, string language, IEnumerable<VoicePhraseItem> entries)
    {
        writer.WriteStartArray(language);
        foreach (var entry in entries)
        {
            WriteEntry(writer, entry);
        }

        writer.WriteEndArray();
    }

    private static void WriteEntry(Utf8JsonWriter writer, VoicePhraseItem entry)
    {
        writer.WriteStartObject();
        writer.WriteString("id", entry.Id.ToString("D"));
        writer.WriteString("phrase", entry.Content.Phrase);
        writer.WriteString("intent", entry.Content.Intent);
        writer.WriteStartObject("slots");
        foreach (var (name, value) in entry.Content.Slots.OrderBy(slot => slot.Key, StringComparer.Ordinal))
        {
            writer.WriteString(name, value);
        }

        writer.WriteEndObject();
        writer.WriteBoolean("trusted", entry.Content.Trusted);
        writer.WriteEndObject();
    }

    private static IEnumerable<string> LanguagesOf(IReadOnlyList<VoicePhraseItem> entries, VoicePhraseRules rules) =>
        rules.Languages.Select(language => language.Language)
            .Concat(entries.Select(entry => entry.Content.Language).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal))
            .Distinct(StringComparer.Ordinal);

    private static IEnumerable<VoicePhraseItem> ReadLanguage(JsonProperty language) =>
        language.Value.EnumerateArray().Select(entry => ReadEntry(language.Name, entry));

    private static VoicePhraseItem ReadEntry(string language, JsonElement entry)
    {
        var slots = entry.GetProperty("slots").EnumerateObject().ToDictionary(slot => slot.Name, slot => slot.Value.GetString(), StringComparer.Ordinal);
        var content = new VoicePhraseContent(
            language,
            entry.GetProperty("phrase").GetString()!,
            entry.GetProperty("intent").GetString()!,
            slots,
            entry.GetProperty("trusted").GetBoolean());
        return new VoicePhraseItem(Guid.ParseExact(entry.GetProperty("id").GetString()!, "D"), content);
    }

    private static int IndexOf(List<string> names, string name)
    {
        var index = names.IndexOf(name);
        return index < 0 ? int.MaxValue : index;
    }
}
