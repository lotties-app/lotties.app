using System.Reflection;
using System.Text;
using System.Text.Json;
using Lotties.Application.Users;
using Lotties.Domain.Exceptions;
using Lotties.Domain.Users;
using Lotties.Domain.VoicePhrases;
using Microsoft.Extensions.Logging;

namespace Lotties.Application.VoicePhrases;

/// <summary>
/// The voice phrases administration (docs/design/53-voice-synonym-catalog.md sections 3.3 and 3.5): the draft (add, change,
/// remove, reset to the current version), the server's checks, publish, publish an older version again (rollback; version 0
/// turns every phrase off) and the change log. The route policy already admitted the caller (realm role
/// <c>lotties-voice-admin</c>); every write records the change with her user id.
/// </summary>
public interface IVoicePhraseAdminService
{
    Task<VoicePhraseAdminMeResponse> MeAsync(CancellationToken cancellationToken = default);

    Task<VoicePhraseDraftResponse> GetDraftAsync(CancellationToken cancellationToken = default);

    /// <summary>Adds an entry after the server's checks (422 <c>voice_phrase_invalid</c> with the problem otherwise).</summary>
    Task<VoicePhraseEntryResponse> AddAsync(VoicePhraseEntryRequest request, CancellationToken cancellationToken = default);

    /// <summary>Changes an entry; <paramref name="ifMatch"/>, when given, must be its version.</summary>
    Task<VoicePhraseEntryResponse> ChangeAsync(Guid id, VoicePhraseEntryRequest request, int? ifMatch, CancellationToken cancellationToken = default);

    /// <summary>Removes an entry from the draft (published versions keep it); <paramref name="ifMatch"/>, when given, must be its version.</summary>
    Task RemoveAsync(Guid id, int? ifMatch, CancellationToken cancellationToken = default);

    Task<VoicePhraseCheckResponse> CheckAsync(CancellationToken cancellationToken = default);

    Task<VoicePhraseVersionResponse> PublishAsync(VoicePhrasePublishRequest request, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<VoicePhraseVersionResponse>> ListVersionsAsync(CancellationToken cancellationToken = default);

    Task<VoicePhraseVersionDetailResponse> GetVersionAsync(int version, CancellationToken cancellationToken = default);

    /// <summary>The document of <paramref name="version"/> (0: the empty one), checked again today, becomes the next version.</summary>
    Task<VoicePhraseVersionResponse> RepublishAsync(int version, CancellationToken cancellationToken = default);

    Task<VoicePhraseDraftResponse> ResetDraftAsync(CancellationToken cancellationToken = default);

    Task<IReadOnlyList<VoicePhraseChangeResponse>> ListChangesAsync(int? limit, DateTimeOffset? before, CancellationToken cancellationToken = default);
}

internal sealed class VoicePhraseAdminService(
    IVoicePhraseRepository repository,
    IVoicePhraseRulesProvider rulesProvider,
    ICurrentUser currentUser,
    TimeProvider timeProvider,
    ILogger<VoicePhraseAdminService> logger) : IVoicePhraseAdminService
{
    public const int DefaultChangesLimit = 50;
    public const int MaxChangesLimit = 200;

    /// <summary>The API build recorded with every version (the gate report).</summary>
    private static readonly string ApiBuild = ApiBuildOf(typeof(VoicePhraseAdminService).Assembly);

    private VoicePhraseRules Rules => rulesProvider.Rules;

    public async Task<VoicePhraseAdminMeResponse> MeAsync(CancellationToken cancellationToken = default)
    {
        var user = await currentUser.GetUserAsync(cancellationToken);
        var current = await repository.FindCurrentVersionAsync(cancellationToken);
        return new VoicePhraseAdminMeResponse(user.DisplayName, current?.Version ?? VoicePhraseDocumentFormat.EmptyVersion);
    }

    public async Task<VoicePhraseDraftResponse> GetDraftAsync(CancellationToken cancellationToken = default)
    {
        var draft = await repository.ListEntriesAsync(cancellationToken);
        var current = await repository.FindCurrentVersionAsync(cancellationToken);
        return DraftOf(draft, current);
    }

    public async Task<VoicePhraseEntryResponse> AddAsync(VoicePhraseEntryRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var content = ContentOf(request, request.Language);
        var actor = await currentUser.GetUserAsync(cancellationToken);
        var now = timeProvider.GetUtcNow();
        var entry = VoicePhraseEntry.Create(Guid.CreateVersion7(), content, now);
        EnsureAccepted(entry, await repository.ListEntriesAsync(cancellationToken));
        repository.AddEntry(entry);
        repository.AddChange(VoicePhraseChange.OfEntry(VoicePhraseAction.Add, actor.Id, entry.Id, null, entry.Content, now));
        await repository.SaveChangesAsync(cancellationToken);
        logger.LogInformation("Voice phrase entry {EntryId} added to the draft", entry.Id);
        return VoicePhraseEntryResponse.Of(entry, VoicePhraseEntryStates.New);
    }

    public async Task<VoicePhraseEntryResponse> ChangeAsync(Guid id, VoicePhraseEntryRequest request, int? ifMatch, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var entry = await FindEntryAsync(id, ifMatch, cancellationToken);
        var content = ContentOf(request, request.Language ?? entry.Language);
        var actor = await currentUser.GetUserAsync(cancellationToken);
        var published = PublishedCopyOf(id, await repository.FindCurrentVersionAsync(cancellationToken));
        var before = entry.Content;
        var now = timeProvider.GetUtcNow();
        if (!entry.Change(content, published, now))
        {
            return VoicePhraseEntryResponse.Of(entry, StateOf(entry.Content, published));
        }

        EnsureAccepted(entry, await repository.ListEntriesAsync(cancellationToken));
        repository.AddChange(VoicePhraseChange.OfEntry(ActionOf(before, entry.Content), actor.Id, id, before, entry.Content, now));
        await repository.SaveChangesAsync(cancellationToken);
        logger.LogInformation("Voice phrase entry {EntryId} changed (version {Version})", id, entry.Version);
        return VoicePhraseEntryResponse.Of(entry, StateOf(entry.Content, published));
    }

    public async Task RemoveAsync(Guid id, int? ifMatch, CancellationToken cancellationToken = default)
    {
        var entry = await FindEntryAsync(id, ifMatch, cancellationToken);
        var actor = await currentUser.GetUserAsync(cancellationToken);
        repository.RemoveEntry(entry);
        repository.AddChange(VoicePhraseChange.OfEntry(VoicePhraseAction.Remove, actor.Id, id, entry.Content, null, timeProvider.GetUtcNow()));
        await repository.SaveChangesAsync(cancellationToken);
        logger.LogInformation("Voice phrase entry {EntryId} removed from the draft", id);
    }

    public async Task<VoicePhraseCheckResponse> CheckAsync(CancellationToken cancellationToken = default)
    {
        var items = ItemsOf(await repository.ListEntriesAsync(cancellationToken));
        var current = await repository.FindCurrentVersionAsync(cancellationToken);
        var gate = Gate(items, PublishedItemsOf(current), NextVersion(current), timeProvider.GetUtcNow());
        return new VoicePhraseCheckResponse(
            gate.Problems.Count == 0,
            DraftSha256Of(items),
            items.Count,
            gate.Document.Length,
            gate.Problems.Select(problem => (VoicePhraseProblemResponse)problem).ToArray(),
            gate.Counts);
    }

    public async Task<VoicePhraseVersionResponse> PublishAsync(VoicePhrasePublishRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var expectedDraft = string.IsNullOrWhiteSpace(request.DraftSha256)
            ? throw new DomainValidationException("draftSha256", "draftSha256 is required: the draftSha256 of the draft that was checked.")
            : request.DraftSha256;
        var browser = BrowserCheckOf(request.BrowserCheck);
        var actor = await currentUser.GetUserAsync(cancellationToken);
        var items = ItemsOf(await repository.ListEntriesAsync(cancellationToken));
        var current = await repository.FindCurrentVersionAsync(cancellationToken);
        var draftSha256 = DraftSha256Of(items);
        if (!string.Equals(expectedDraft, draftSha256, StringComparison.Ordinal))
        {
            throw new VoicePhraseDraftChangedException(draftSha256);
        }

        var now = timeProvider.GetUtcNow();
        var gate = Gate(items, PublishedItemsOf(current), NextVersion(current), now);
        return await StoreAsync(gate, browser, actor, republishedFrom: null, now, cancellationToken);
    }

    public async Task<IReadOnlyList<VoicePhraseVersionResponse>> ListVersionsAsync(CancellationToken cancellationToken = default) =>
        (await repository.ListVersionsAsync(cancellationToken)).Select(version => (VoicePhraseVersionResponse)version).ToArray();

    public async Task<VoicePhraseVersionDetailResponse> GetVersionAsync(int version, CancellationToken cancellationToken = default)
    {
        var stored = await repository.FindVersionAsync(version, cancellationToken) ?? throw new VoicePhraseVersionNotFoundException(version);
        var publisher = (await repository.ListVersionsAsync(cancellationToken)).FirstOrDefault(summary => summary.Version == version)?.PublishedByName;
        using var document = JsonDocument.Parse(stored.Document);
        return new VoicePhraseVersionDetailResponse(
            stored.Version,
            stored.Schema,
            stored.Sha256,
            stored.ETag,
            stored.EntryCount,
            stored.PublishedAt,
            publisher,
            stored.RepublishedFrom,
            stored.Checks,
            document.RootElement.Clone());
    }

    public async Task<VoicePhraseVersionResponse> RepublishAsync(int version, CancellationToken cancellationToken = default)
    {
        var items = await ItemsOfVersionAsync(version, cancellationToken);
        var actor = await currentUser.GetUserAsync(cancellationToken);
        var current = await repository.FindCurrentVersionAsync(cancellationToken);
        var now = timeProvider.GetUtcNow();
        var gate = Gate(items, published: null, NextVersion(current), now);
        return await StoreAsync(gate, browser: null, actor, republishedFrom: version, now, cancellationToken);
    }

    public async Task<VoicePhraseDraftResponse> ResetDraftAsync(CancellationToken cancellationToken = default)
    {
        var actor = await currentUser.GetUserAsync(cancellationToken);
        var draft = await repository.ListEntriesAsync(cancellationToken);
        var current = await repository.FindCurrentVersionAsync(cancellationToken);
        var now = timeProvider.GetUtcNow();
        var restored = PublishedItemsOf(current).Select(item => VoicePhraseEntry.Restore(item, now)).ToArray();
        var change = VoicePhraseChange.OfReset(actor.Id, current?.Version ?? VoicePhraseDocumentFormat.EmptyVersion, draft.Count, restored.Length, now);
        await repository.ReplaceEntriesAsync(restored, change, cancellationToken);
        logger.LogInformation("Voice phrases draft reset to version {Version} ({EntryCount} entries)", change.Version, restored.Length);
        return DraftOf(restored, current);
    }

    public async Task<IReadOnlyList<VoicePhraseChangeResponse>> ListChangesAsync(int? limit, DateTimeOffset? before, CancellationToken cancellationToken = default)
    {
        var count = limit ?? DefaultChangesLimit;
        if (count is < 1 or > MaxChangesLimit)
        {
            throw new DomainValidationException("limit", $"limit must be 1-{MaxChangesLimit}.");
        }

        return (await repository.ListChangesAsync(count, before, cancellationToken)).Select(change => (VoicePhraseChangeResponse)change).ToArray();
    }

    /// <summary>
    /// The new version: its document, the gate report (the server's side, plus the browser's when given) and a
    /// <c>publish</c> or <c>republish</c> change, saved together; the version number is the primary key, so a racing publish fails.
    /// </summary>
    private async Task<VoicePhraseVersionResponse> StoreAsync(PublishGate gate, VoicePhraseBrowserCheck? browser, User actor, int? republishedFrom, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (gate.Problems.Count > 0)
        {
            throw new VoicePhraseCheckFailedException(gate.Problems);
        }

        var checks = new VoicePhrasePublishChecks(new VoicePhraseServerCheck(rulesProvider.Sha256, ApiBuild, gate.Counts, gate.Document.Length), browser);
        var version = VoicePhraseVersion.Publish(
            gate.Version,
            Encoding.UTF8.GetString(gate.Document),
            VoicePhraseDocument.Sha256Of(gate.Document),
            gate.EntryCount,
            checks,
            actor.Id,
            republishedFrom,
            now);
        repository.AddVersion(version);
        repository.AddChange(VoicePhraseChange.OfVersion(actor.Id, version, now));
        await repository.SaveChangesAsync(cancellationToken);
        logger.LogInformation("Voice phrases version {Version} published ({EntryCount} entries, republished from {RepublishedFrom})", version.Version, version.EntryCount, republishedFrom);
        return new VoicePhraseVersionResponse(version.Version, version.Schema, version.Sha256, version.ETag, version.EntryCount, version.PublishedAt, actor.DisplayName, version.RepublishedFrom);
    }

    /// <summary>
    /// Every server check of <paramref name="items"/> as version <paramref name="version"/>: S1-S6 (<see cref="VoicePhraseChecks.CheckList"/>),
    /// trust (with <paramref name="published"/>: a trusted entry must be in the current version as it is) and the document's size.
    /// </summary>
    private PublishGate Gate(IReadOnlyList<VoicePhraseItem> items, IReadOnlyList<VoicePhraseItem>? published, int version, DateTimeOffset now)
    {
        var list = VoicePhraseChecks.CheckList(items, Rules);
        var document = VoicePhraseDocument.Write(version, now, items, Rules);
        var problems = list.Problems
            .Concat(published is null ? [] : TrustProblems(items, published, list))
            .Concat(document.Length > Rules.Limits.DocumentBytes ? [VoicePhraseProblem.OfDocument(VoicePhraseProblems.LimitDocument)] : [])
            .ToArray();
        return new PublishGate(version, items.Count, problems, list.Counts, document);
    }

    private static IEnumerable<VoicePhraseProblem> TrustProblems(IReadOnlyList<VoicePhraseItem> items, IReadOnlyList<VoicePhraseItem> published, VoicePhraseListCheck list) =>
        items
            .Where(item => item.Content.Trusted && list.ProblemOf(item.Id) is null && !IsPublishedAsIs(item, published))
            .Select(item => new VoicePhraseProblem(item.Id, item.Content.Language, VoicePhraseProblems.NotPublished, null));

    private static bool IsPublishedAsIs(VoicePhraseItem item, IReadOnlyList<VoicePhraseItem> published) =>
        published.Any(copy => copy.Id == item.Id && copy.Content.SaysTheSameAs(item.Content));

    /// <summary>
    /// The server's checks of one entry against the rest of the draft (it is checked last, so the limits count it): the first
    /// problem refuses it, and a phrase key another entry of its language already has is a duplicate of that entry.
    /// </summary>
    private void EnsureAccepted(VoicePhraseEntry entry, IReadOnlyList<VoicePhraseEntry> draft)
    {
        var others = draft.Where(other => other.Id != entry.Id).ToArray();
        if (others.FirstOrDefault(other => other.Language == entry.Language && other.PhraseKey == entry.PhraseKey) is { } sameKey)
        {
            throw new VoicePhraseInvalidException(VoicePhraseProblems.Duplicate, sameKey.Id);
        }

        var check = VoicePhraseChecks.CheckList([.. ItemsOf(others), entry.Item], Rules);
        if (check.ProblemOf(entry.Id) is { } problem)
        {
            throw new VoicePhraseInvalidException(problem.Code, problem.ConflictsWith);
        }
    }

    private async Task<VoicePhraseEntry> FindEntryAsync(Guid id, int? ifMatch, CancellationToken cancellationToken)
    {
        var entry = await repository.FindEntryAsync(id, cancellationToken) ?? throw new VoicePhraseEntryNotFoundException(id);
        return ifMatch is { } expected && expected != entry.Version
            ? throw new VoicePhraseEntryVersionMismatchException(id, expected, entry.Version)
            : entry;
    }

    private async Task<IReadOnlyList<VoicePhraseItem>> ItemsOfVersionAsync(int version, CancellationToken cancellationToken)
    {
        if (version == VoicePhraseDocumentFormat.EmptyVersion)
        {
            return [];
        }

        var stored = version > VoicePhraseDocumentFormat.EmptyVersion ? await repository.FindVersionAsync(version, cancellationToken) : null;
        return stored is null ? throw new VoicePhraseVersionNotFoundException(version) : VoicePhraseDocument.ReadEntries(stored.Document);
    }

    private VoicePhraseDraftResponse DraftOf(IReadOnlyList<VoicePhraseEntry> draft, VoicePhraseVersion? current)
    {
        var ordered = VoicePhraseDocument.Ordered(draft, Rules);
        var published = PublishedItemsOf(current);
        var inDraft = ordered.Select(entry => entry.Id).ToHashSet();
        return new VoicePhraseDraftResponse(
            DraftSha256Of(ordered.Select(entry => entry.Item).ToArray()),
            current?.Version ?? VoicePhraseDocumentFormat.EmptyVersion,
            ordered.Select(entry => VoicePhraseEntryResponse.Of(entry, StateOf(entry.Content, PublishedCopyOf(entry.Id, published)))).ToArray(),
            published.Where(item => !inDraft.Contains(item.Id)).Select(item => (VoicePhraseRemovedEntryResponse)item).ToArray());
    }

    private IReadOnlyList<VoicePhraseItem> ItemsOf(IEnumerable<VoicePhraseEntry> entries) =>
        VoicePhraseDocument.Ordered(entries, Rules).Select(entry => entry.Item).ToArray();

    /// <summary>The hash of the draft as a document (version 0, no publish time): the same draft always gives the same hash.</summary>
    private string DraftSha256Of(IReadOnlyList<VoicePhraseItem> items) =>
        VoicePhraseDocument.Sha256Of(VoicePhraseDocument.Write(VoicePhraseDocumentFormat.EmptyVersion, null, items, Rules));

    private static IReadOnlyList<VoicePhraseItem> PublishedItemsOf(VoicePhraseVersion? current) =>
        current is null ? [] : VoicePhraseDocument.ReadEntries(current.Document);

    private static VoicePhraseContent? PublishedCopyOf(Guid id, VoicePhraseVersion? current) =>
        PublishedCopyOf(id, PublishedItemsOf(current));

    private static VoicePhraseContent? PublishedCopyOf(Guid id, IReadOnlyList<VoicePhraseItem> published) =>
        published.FirstOrDefault(item => item.Id == id)?.Content;

    private static int NextVersion(VoicePhraseVersion? current) => (current?.Version ?? VoicePhraseDocumentFormat.EmptyVersion) + 1;

    private static string StateOf(VoicePhraseContent content, VoicePhraseContent? published) =>
        published is null ? VoicePhraseEntryStates.New
        : published.IsTheSameAs(content) ? VoicePhraseEntryStates.Published
        : VoicePhraseEntryStates.Changed;

    /// <summary>Only the trust changed: <c>trust</c> or <c>untrust</c>; anything else said differently: <c>edit</c>.</summary>
    private static VoicePhraseAction ActionOf(VoicePhraseContent before, VoicePhraseContent after) =>
        !before.SaysTheSameAs(after) ? VoicePhraseAction.Edit
        : after.Trusted ? VoicePhraseAction.Trust
        : VoicePhraseAction.Untrust;

    private static VoicePhraseContent ContentOf(VoicePhraseEntryRequest request, string? language) =>
        new(
            Required(language, "language"),
            Required(request.Phrase, "phrase"),
            Required(request.Intent, "intent"),
            request.Slots ?? new Dictionary<string, string?>(),
            request.Trusted ?? false);

    private static string Required(string? value, string field) =>
        value ?? throw new DomainValidationException(field, $"{field} is required.");

    /// <summary>The browser's report as sent, within the storage bounds (400 otherwise); none when it sent none.</summary>
    private static VoicePhraseBrowserCheck? BrowserCheckOf(VoicePhraseBrowserCheckRequest? request)
    {
        if (request is null)
        {
            return null;
        }

        var bundle = request.Bundle is { Length: > 0 and <= VoicePhraseBrowserCheck.BundleMaxLength } value
            ? value
            : throw new DomainValidationException("browserCheck.bundle", $"browserCheck.bundle is required, at most {VoicePhraseBrowserCheck.BundleMaxLength} characters.");
        var warnings = request.Warnings ?? [];
        return warnings.Count > VoicePhraseBrowserCheck.MaxWarnings || warnings.Any(warning => warning is null || warning.Length > VoicePhraseBrowserCheck.WarningMaxLength)
            ? throw new DomainValidationException("browserCheck.warnings", $"browserCheck.warnings holds at most {VoicePhraseBrowserCheck.MaxWarnings} texts of at most {VoicePhraseBrowserCheck.WarningMaxLength} characters.")
            : new VoicePhraseBrowserCheck(bundle, request.Ok ?? false, warnings.ToArray());
    }

    private static string ApiBuildOf(Assembly assembly) =>
        assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion is { Length: > 0 } version
            ? version[..Math.Min(version.Length, 128)]
            : "unknown";

    /// <summary>What a publish would write: the version number, the entries, every problem, the counts and the document.</summary>
    private sealed record PublishGate(int Version, int EntryCount, IReadOnlyList<VoicePhraseProblem> Problems, IReadOnlyList<VoicePhraseLanguageCount> Counts, byte[] Document);
}
