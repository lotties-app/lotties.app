namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// The published voice phrases document (docs/design/53-voice-synonym-catalog.md section 3.2): format, the schema this
/// server renders, and version 0, the built-in empty document served before any publish and while the feature is off.
/// </summary>
public static class VoicePhraseDocumentFormat
{
    public const string Format = "lotties-voice-phrases";

    /// <summary>The only schema this server renders (<c>?schema=1</c>).</summary>
    public const int Schema = 1;

    /// <summary>The built-in empty document's version: never stored.</summary>
    public const int EmptyVersion = 0;

    /// <summary>An entry id as the document writes it: a GUID in its 36-character form.</summary>
    public const int IdLength = 36;
}
