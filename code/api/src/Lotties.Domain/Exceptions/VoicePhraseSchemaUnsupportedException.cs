using Lotties.Domain.VoicePhrases;

namespace Lotties.Domain.Exceptions;

/// <summary>The app asked for a voice phrases document schema this server does not render (<c>?schema=</c>; it renders 1).</summary>
public sealed class VoicePhraseSchemaUnsupportedException : DomainException
{
    public VoicePhraseSchemaUnsupportedException(int requested)
        : base("voice_phrase_schema_unsupported", $"Voice phrases schema {requested} is not served; this server renders schema {VoicePhraseDocumentFormat.Schema}.")
    {
        Requested = requested;
    }

    public int Requested { get; }

    public override IReadOnlyDictionary<string, object?> Details => new Dictionary<string, object?> { ["supportedSchemas"] = new[] { VoicePhraseDocumentFormat.Schema } };
}
