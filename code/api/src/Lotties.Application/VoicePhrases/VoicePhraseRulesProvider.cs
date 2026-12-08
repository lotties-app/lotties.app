using System.Security.Cryptography;
using System.Text;
using Lotties.Domain.VoicePhrases;

namespace Lotties.Application.VoicePhrases;

/// <summary>
/// The voice phrase rules the server checks entries with: <c>code/api/data/voice-phrase-rules.json</c>, generated from the
/// TypeScript sources and embedded in this assembly (docs/design/53-voice-synonym-catalog.md section 4.1). Read, parsed and
/// validated once (<see cref="VoicePhraseRulesValidator"/>); an invalid file stops the API at startup. Served by no route.
/// </summary>
public interface IVoicePhraseRulesProvider
{
    VoicePhraseRules Rules { get; }

    /// <summary>Lower-case hex SHA-256 of the file as shipped (recorded with every published version).</summary>
    string Sha256 { get; }
}

/// <remarks>Registered as a singleton; the resource is read in the constructor so a broken file fails at first resolve.</remarks>
internal sealed class EmbeddedVoicePhraseRulesProvider : IVoicePhraseRulesProvider
{
    public const string ResourceName = "Lotties.Application.VoicePhrases.voice-phrase-rules.json";

    public EmbeddedVoicePhraseRulesProvider()
        : this(ReadResource())
    {
    }

    internal EmbeddedVoicePhraseRulesProvider(byte[] json)
    {
        ArgumentNullException.ThrowIfNull(json);
        Rules = VoicePhraseRulesValidator.EnsureValid(VoicePhraseRulesJson.Parse(Encoding.UTF8.GetString(json)));
        Sha256 = Convert.ToHexString(SHA256.HashData(json)).ToLowerInvariant();
    }

    public VoicePhraseRules Rules { get; }

    public string Sha256 { get; }

    private static byte[] ReadResource()
    {
        using var stream = typeof(EmbeddedVoicePhraseRulesProvider).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"The embedded voice phrase rules {ResourceName} are missing from the build.");
        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        return buffer.ToArray();
    }
}
