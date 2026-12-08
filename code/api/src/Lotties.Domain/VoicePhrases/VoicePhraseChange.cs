using Lotties.Domain.Common;

namespace Lotties.Domain.VoicePhrases;

/// <summary>What an admin did to the voice phrases (the <c>action</c> column, stored as its snake_case code).</summary>
public enum VoicePhraseAction
{
    Add,
    Edit,
    Remove,
    Trust,
    Untrust,
    Publish,
    Republish,
    ResetDraft,
}

/// <summary>
/// One entry of the voice phrases change log (docs/design/53-voice-synonym-catalog.md section 3.1, table
/// <c>voice_phrase_changes</c>, the pattern of <c>board_item_events</c>): when, who (the admin's user id, cleared when her
/// account is deleted), what, on which entry or version, and the entry or version before and after. Append only.
/// </summary>
public sealed class VoicePhraseChange
{
    private VoicePhraseChange()
    {
    }

    private VoicePhraseChange(VoicePhraseAction action, Guid? actorUserId, Guid? entryId, int? version, VoicePhraseSnapshot? before, VoicePhraseSnapshot? after, DateTimeOffset at)
    {
        Id = Guid.NewGuid();
        Action = action;
        ActorUserId = actorUserId;
        EntryId = entryId;
        Version = version;
        Before = before;
        After = after;
        At = UtcTime.Normalize(at);
    }

    public Guid Id { get; private set; }

    public DateTimeOffset At { get; private set; }

    public Guid? ActorUserId { get; private set; }

    public VoicePhraseAction Action { get; private set; }

    public Guid? EntryId { get; private set; }

    public int? Version { get; private set; }

    public VoicePhraseSnapshot? Before { get; private set; }

    public VoicePhraseSnapshot? After { get; private set; }

    /// <summary>An entry added, edited, trusted, untrusted or removed (<paramref name="before"/> / <paramref name="after"/> null when it did not exist).</summary>
    public static VoicePhraseChange OfEntry(VoicePhraseAction action, Guid actorUserId, Guid entryId, VoicePhraseContent? before, VoicePhraseContent? after, DateTimeOffset at) =>
        new(action, actorUserId, entryId, null, VoicePhraseSnapshot.Of(before), VoicePhraseSnapshot.Of(after), at);

    /// <summary>A version published (or published again).</summary>
    public static VoicePhraseChange OfVersion(Guid actorUserId, VoicePhraseVersion version, DateTimeOffset at)
    {
        ArgumentNullException.ThrowIfNull(version);
        var action = version.RepublishedFrom is null ? VoicePhraseAction.Publish : VoicePhraseAction.Republish;
        return new(action, actorUserId, null, version.Version, null, VoicePhraseSnapshot.Of(version), at);
    }

    /// <summary>The draft reset to <paramref name="version"/>: how many entries it held and holds now.</summary>
    public static VoicePhraseChange OfReset(Guid actorUserId, int version, int entriesBefore, int entriesAfter, DateTimeOffset at) =>
        new(VoicePhraseAction.ResetDraft, actorUserId, null, version, VoicePhraseSnapshot.OfDraft(entriesBefore, null), VoicePhraseSnapshot.OfDraft(entriesAfter, version), at);
}

/// <summary>
/// The before or after of a change: an entry's content, or a version's facts, or a draft's size. Unset members are
/// <c>null</c> (stored as jsonb without them).
/// </summary>
public sealed record VoicePhraseSnapshot(
    string? Language = null,
    string? Phrase = null,
    string? Intent = null,
    IReadOnlyDictionary<string, string?>? Slots = null,
    bool? Trusted = null,
    int? Version = null,
    int? EntryCount = null,
    string? Sha256 = null,
    int? RepublishedFrom = null)
{
    public static VoicePhraseSnapshot? Of(VoicePhraseContent? content) =>
        content is null ? null : new(content.Language, content.Phrase, content.Intent, content.Slots, content.Trusted);

    public static VoicePhraseSnapshot Of(VoicePhraseVersion version)
    {
        ArgumentNullException.ThrowIfNull(version);
        return new(Version: version.Version, EntryCount: version.EntryCount, Sha256: version.Sha256, RepublishedFrom: version.RepublishedFrom);
    }

    public static VoicePhraseSnapshot OfDraft(int entryCount, int? version) => new(Version: version, EntryCount: entryCount);
}

/// <summary>The snake_case codes of <see cref="VoicePhraseAction"/> (storage and the API).</summary>
public static class VoicePhraseActions
{
    private static readonly IReadOnlyDictionary<VoicePhraseAction, string> Codes = new Dictionary<VoicePhraseAction, string>
    {
        [VoicePhraseAction.Add] = "add",
        [VoicePhraseAction.Edit] = "edit",
        [VoicePhraseAction.Remove] = "remove",
        [VoicePhraseAction.Trust] = "trust",
        [VoicePhraseAction.Untrust] = "untrust",
        [VoicePhraseAction.Publish] = "publish",
        [VoicePhraseAction.Republish] = "republish",
        [VoicePhraseAction.ResetDraft] = "reset_draft",
    };

    public const int MaxLength = 16;

    public static string ToCode(VoicePhraseAction action) => Codes[action];

    public static VoicePhraseAction Parse(string code) =>
        Codes.FirstOrDefault(pair => pair.Value == code) is { Value: not null } match
            ? match.Key
            : throw new FormatException($"Unknown voice phrase action '{code}'.");
}
