using System.Globalization;
using Lotties.Domain.Common;
using Lotties.Domain.Exceptions;

namespace Lotties.Domain.VoicePhrases;

/// <summary>
/// A published version of the voice phrases (docs/design/53-voice-synonym-catalog.md sections 3.1 and 3.5, table
/// <c>voice_phrase_versions</c>): the exact bytes served (<see cref="Document"/>, one immutable JSON document), their SHA-256,
/// the gate report and who published it. Append only: never updated (account deletion only clears
/// <see cref="PublishedByUserId"/>). Version 0, the built-in empty document, is never stored; a rollback is a new version
/// (<see cref="RepublishedFrom"/>), so ETags and caches only move forward.
/// </summary>
public sealed class VoicePhraseVersion
{
    public const int Sha256Length = 64;

    private VoicePhraseVersion()
    {
    }

    private VoicePhraseVersion(int version, string document, string sha256, int entryCount, VoicePhrasePublishChecks checks, Guid? publishedByUserId, int? republishedFrom, DateTimeOffset now)
    {
        Version = version;
        Schema = VoicePhraseDocumentFormat.Schema;
        Document = document;
        Sha256 = sha256;
        EntryCount = entryCount;
        Checks = checks;
        PublishedByUserId = publishedByUserId;
        RepublishedFrom = republishedFrom;
        PublishedAt = UtcTime.Normalize(now);
    }

    /// <summary>1, 2, 3 ... (the primary key: two publishes racing for the same number cannot both be saved).</summary>
    public int Version { get; private set; }

    public int Schema { get; private set; }

    /// <summary>The document exactly as served by <c>GET /voice-phrases</c>.</summary>
    public string Document { get; private set; } = string.Empty;

    /// <summary>Lower-case hex SHA-256 of the document's UTF-8 bytes.</summary>
    public string Sha256 { get; private set; } = string.Empty;

    public int EntryCount { get; private set; }

    public DateTimeOffset PublishedAt { get; private set; }

    public Guid? PublishedByUserId { get; private set; }

    /// <summary>The version whose document this one published again (a rollback; 0 is "every phrase off").</summary>
    public int? RepublishedFrom { get; private set; }

    public VoicePhrasePublishChecks Checks { get; private set; } = VoicePhrasePublishChecks.None;

    public string ETag => ETagOf(Version, Sha256);

    /// <summary>The entity tag of a version: <c>"voicephrases-{version}-{first 8 hex digits of the SHA-256}"</c>.</summary>
    public static string ETagOf(int version, string sha256)
    {
        ArgumentNullException.ThrowIfNull(sha256);
        return string.Create(CultureInfo.InvariantCulture, $"\"voicephrases-{version}-{sha256[..Math.Min(8, sha256.Length)]}\"");
    }

    /// <summary>A new version; <paramref name="republishedFrom"/> when it publishes an older document again.</summary>
    public static VoicePhraseVersion Publish(int version, string document, string sha256, int entryCount, VoicePhrasePublishChecks checks, Guid? publishedByUserId, int? republishedFrom, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(document);
        ArgumentNullException.ThrowIfNull(sha256);
        ArgumentNullException.ThrowIfNull(checks);
        if (version <= VoicePhraseDocumentFormat.EmptyVersion || sha256.Length != Sha256Length || entryCount < 0 || republishedFrom >= version)
        {
            throw new DomainValidationException("version", "A published voice phrase version needs a number above 0, the document's SHA-256 and an older source.");
        }

        return new VoicePhraseVersion(version, document, sha256, entryCount, checks, publishedByUserId, republishedFrom, now);
    }
}

/// <summary>
/// The gate report stored with a version (design 53 section 3.5): what the server checked (the rules file's hash, the API
/// build, the counts and the document's size) and the admin browser's report, which is advisory (the server cannot verify it).
/// </summary>
public sealed record VoicePhrasePublishChecks(VoicePhraseServerCheck? Server, VoicePhraseBrowserCheck? Browser)
{
    public static VoicePhrasePublishChecks None { get; } = new(null, null);
}

/// <summary>The server's side of the gate report.</summary>
public sealed record VoicePhraseServerCheck(string RulesSha256, string ApiBuild, IReadOnlyList<VoicePhraseLanguageCount> Counts, int DocumentBytes);

/// <summary>The admin browser's report as it sent it: the core bundle id, whether its checks passed, its warnings.</summary>
public sealed record VoicePhraseBrowserCheck(string Bundle, bool Ok, IReadOnlyList<string> Warnings)
{
    public const int BundleMaxLength = 128;
    public const int MaxWarnings = 200;
    public const int WarningMaxLength = 500;
}
