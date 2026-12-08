using System.Text.Json;
using Lotties.Domain.VoicePhrases;

namespace Lotties.Application.VoicePhrases;

/// <summary>The current document as <c>GET /voice-phrases</c> serves it: the exact bytes, its version and its ETag.</summary>
public sealed record VoicePhraseFeedDocument(int Version, byte[] Json, string ETag);

/// <summary>
/// An entry to add (<c>POST /voice-phrases/admin/entries</c>) or the new content of one (<c>PUT .../{id}</c>). On a change the
/// language may be left out (it never changes); <c>trusted</c> defaults to false.
/// </summary>
public sealed record VoicePhraseEntryRequest(string? Language, string? Phrase, string? Intent, IReadOnlyDictionary<string, string?>? Slots, bool? Trusted);

/// <summary>
/// <c>POST /voice-phrases/admin/publish</c>: the draft hash the admin's screen checked (from <c>GET .../entries</c> or
/// <c>POST .../check</c>) and, optionally, the browser's own check report (stored as is, advisory).
/// </summary>
public sealed record VoicePhrasePublishRequest(string? DraftSha256, VoicePhraseBrowserCheckRequest? BrowserCheck);

/// <summary>The admin browser's check report (design 53 section 4.2: P1, P2, S, W); the server cannot verify it.</summary>
public sealed record VoicePhraseBrowserCheckRequest(string? Bundle, bool? Ok, IReadOnlyList<string>? Warnings);

/// <summary><c>GET /voice-phrases/admin/me</c>: the admin's display name and the current version (0 before any publish).</summary>
public sealed record VoicePhraseAdminMeResponse(string Name, int CurrentVersion);

/// <summary>Where a draft entry stands against the current version (<see cref="VoicePhraseEntryResponse.State"/>).</summary>
public static class VoicePhraseEntryStates
{
    /// <summary>Not in the current version.</summary>
    public const string New = "new";

    /// <summary>In the current version, but something differs (phrase, intent, slots or trust).</summary>
    public const string Changed = "changed";

    /// <summary>In the current version exactly as it is.</summary>
    public const string Published = "published";
}

/// <summary>One draft entry; <see cref="Version"/> is its ETag (<c>If-Match</c> of a change or removal).</summary>
public sealed record VoicePhraseEntryResponse(
    Guid Id,
    string Language,
    string Phrase,
    string Intent,
    IReadOnlyDictionary<string, string?> Slots,
    bool Trusted,
    int Version,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string State)
{
    public static VoicePhraseEntryResponse Of(VoicePhraseEntry entry, string state)
    {
        ArgumentNullException.ThrowIfNull(entry);
        return new(entry.Id, entry.Language, entry.Phrase, entry.Intent, entry.Slots, entry.Trusted, entry.Version, entry.CreatedAt, entry.UpdatedAt, state);
    }
}

/// <summary>An entry of the current version that the draft no longer holds (it goes at the next publish).</summary>
public sealed record VoicePhraseRemovedEntryResponse(Guid Id, string Language, string Phrase, string Intent, IReadOnlyDictionary<string, string?> Slots, bool Trusted)
{
    public static explicit operator VoicePhraseRemovedEntryResponse(VoicePhraseItem item)
    {
        ArgumentNullException.ThrowIfNull(item);
        return new(item.Id, item.Content.Language, item.Content.Phrase, item.Content.Intent, item.Content.Slots, item.Content.Trusted);
    }
}

/// <summary>
/// <c>GET /voice-phrases/admin/entries</c>: the draft in document order with each entry's state, the published entries it
/// removes, the current version, and <see cref="DraftSha256"/> (opaque; publish sends it back).
/// </summary>
public sealed record VoicePhraseDraftResponse(
    string DraftSha256,
    int CurrentVersion,
    IReadOnlyList<VoicePhraseEntryResponse> Entries,
    IReadOnlyList<VoicePhraseRemovedEntryResponse> Removed);

/// <summary>One problem the server's checks found (<c>problem</c> is a code of <see cref="VoicePhraseProblems"/>).</summary>
public sealed record VoicePhraseProblemResponse(Guid? EntryId, string? Language, string Problem, Guid? ConflictsWith)
{
    public static explicit operator VoicePhraseProblemResponse(VoicePhraseProblem problem)
    {
        ArgumentNullException.ThrowIfNull(problem);
        return new(problem.EntryId, problem.Language, problem.Code, problem.ConflictsWith);
    }
}

/// <summary>
/// <c>POST /voice-phrases/admin/check</c>: the server's checks (S1-S6) of the draft as it would be published, without
/// publishing: every problem, the counts per language and the document's size in bytes.
/// </summary>
public sealed record VoicePhraseCheckResponse(
    bool Ok,
    string DraftSha256,
    int EntryCount,
    int DocumentBytes,
    IReadOnlyList<VoicePhraseProblemResponse> Problems,
    IReadOnlyList<VoicePhraseLanguageCount> Counts);

/// <summary>A published version without its document (the history list, and the answer of publish and republish).</summary>
public sealed record VoicePhraseVersionResponse(
    int Version,
    int Schema,
    string Sha256,
    string ETag,
    int EntryCount,
    DateTimeOffset PublishedAt,
    string? PublishedBy,
    int? RepublishedFrom)
{
    public static explicit operator VoicePhraseVersionResponse(VoicePhraseVersionSummary version)
    {
        ArgumentNullException.ThrowIfNull(version);
        return new(version.Version, version.Schema, version.Sha256, VoicePhraseVersion.ETagOf(version.Version, version.Sha256), version.EntryCount, version.PublishedAt, version.PublishedByName, version.RepublishedFrom);
    }
}

/// <summary><c>GET /voice-phrases/admin/versions/{version}</c>: a version, its stored gate report and its document as served.</summary>
public sealed record VoicePhraseVersionDetailResponse(
    int Version,
    int Schema,
    string Sha256,
    string ETag,
    int EntryCount,
    DateTimeOffset PublishedAt,
    string? PublishedBy,
    int? RepublishedFrom,
    VoicePhrasePublishChecks Checks,
    JsonElement Document);

/// <summary>One change of the audit list; <see cref="Actor"/> is the admin's display name, <c>null</c> once her account is gone.</summary>
public sealed record VoicePhraseChangeResponse(
    Guid Id,
    DateTimeOffset At,
    string? Actor,
    string Action,
    Guid? EntryId,
    int? Version,
    VoicePhraseSnapshot? Before,
    VoicePhraseSnapshot? After)
{
    public static explicit operator VoicePhraseChangeResponse(VoicePhraseChangeSummary summary)
    {
        ArgumentNullException.ThrowIfNull(summary);
        var change = summary.Change;
        return new(change.Id, change.At, summary.ActorName, VoicePhraseActions.ToCode(change.Action), change.EntryId, change.Version, change.Before, change.After);
    }
}
