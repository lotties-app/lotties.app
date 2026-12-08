namespace Lotties.Application.VoicePhrases;

/// <summary>
/// The admin-editable voice phrases (section <c>VoicePhrases</c>, env <c>VoicePhrases__Enabled</c>;
/// docs/design/53-voice-synonym-catalog.md section 3.3). Off by default: <c>GET /voice-phrases</c> serves the empty version 0
/// (every phone falls back to its built-in parser, the emergency off switch) and every admin route answers 404.
/// </summary>
public sealed class VoicePhraseOptions
{
    public const string SectionName = "VoicePhrases";

    public bool Enabled { get; set; }
}
