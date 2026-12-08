using System.Text;
using Lotties.Domain.Exceptions;
using Lotties.Domain.VoicePhrases;
using Microsoft.Extensions.Options;

namespace Lotties.Application.VoicePhrases;

/// <summary>
/// What every phone app reads (<c>GET /voice-phrases?schema=1</c>, docs/design/53-voice-synonym-catalog.md sections 3.2 and
/// 5.1): the current published document, or the built-in empty version 0 before any publish and whenever
/// <see cref="VoicePhraseOptions.Enabled"/> is false (the emergency off switch: no admin action needed). Only schema 1 is served.
/// </summary>
public interface IVoicePhraseFeed
{
    Task<VoicePhraseFeedDocument> CurrentAsync(int schema, CancellationToken cancellationToken = default);
}

internal sealed class VoicePhraseFeed(IVoicePhraseRepository repository, IOptionsMonitor<VoicePhraseOptions> options) : IVoicePhraseFeed
{
    /// <summary>Version 0: the same bytes and ETag for every caller.</summary>
    public static VoicePhraseFeedDocument EmptyDocument { get; } = new(
        VoicePhraseDocumentFormat.EmptyVersion,
        VoicePhraseDocument.Empty,
        VoicePhraseVersion.ETagOf(VoicePhraseDocumentFormat.EmptyVersion, VoicePhraseDocument.Sha256Of(VoicePhraseDocument.Empty)));

    public async Task<VoicePhraseFeedDocument> CurrentAsync(int schema, CancellationToken cancellationToken = default)
    {
        if (schema != VoicePhraseDocumentFormat.Schema)
        {
            throw new VoicePhraseSchemaUnsupportedException(schema);
        }

        if (!options.CurrentValue.Enabled)
        {
            return EmptyDocument;
        }

        var current = await repository.FindCurrentVersionAsync(cancellationToken);
        return current is null ? EmptyDocument : new(current.Version, Encoding.UTF8.GetBytes(current.Document), current.ETag);
    }
}
