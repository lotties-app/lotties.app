using Lotties.Domain.Exceptions;
using Lotties.Domain.VoicePhrases;

namespace Lotties.Domain.Tests.VoicePhrases;

/// <summary>
/// The draft entry, a version and the change log (docs/design/53-voice-synonym-catalog.md sections 2.2, 3.1 and 3.5): trust
/// only for what the current version holds as it is, a version bump only on a real change, the language fixed, versions
/// above 0 with their ETag.
/// </summary>
public sealed class VoicePhraseEntryTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 8, 10, 0, 0, TimeSpan.Zero);
    private static readonly IReadOnlyDictionary<string, string?> Dirty = new Dictionary<string, string?> { ["diaper"] = "dirty" };

    [Fact]
    public void Create_KeysThePhraseAndStartsAtVersionOne()
    {
        var entry = VoicePhraseEntry.Create(Guid.NewGuid(), Content("Fralda de Cocô"), Now);

        Assert.Equal(("fralda de coco", 1, false), (entry.PhraseKey, entry.Version, entry.Trusted));
    }

    [Fact]
    public void Create_Trusted_IsRefused()
    {
        var error = Assert.Throws<VoicePhraseInvalidException>(() => VoicePhraseEntry.Create(Guid.NewGuid(), Content("fralda de caca") with { Trusted = true }, Now));

        Assert.Equal("not_published", error.Problem);
    }

    [Fact]
    public void Change_SameContent_ChangesNothing()
    {
        var entry = VoicePhraseEntry.Create(Guid.NewGuid(), Content("fralda de caca"), Now);

        Assert.False(entry.Change(Content("fralda de caca"), null, Now.AddMinutes(1)));
        Assert.Equal((1, Now), (entry.Version, entry.UpdatedAt));
    }

    [Fact]
    public void Change_NewPhrase_RaisesTheVersionAndTheKey()
    {
        var entry = VoicePhraseEntry.Create(Guid.NewGuid(), Content("fralda de caca"), Now);

        Assert.True(entry.Change(Content("fralda com caca"), null, Now.AddMinutes(1)));
        Assert.Equal(("fralda com caca", 2, Now.AddMinutes(1)), (entry.PhraseKey, entry.Version, entry.UpdatedAt));
    }

    [Fact]
    public void Change_Trust_NeedsThePublishedCopyToSayTheSame()
    {
        var entry = VoicePhraseEntry.Create(Guid.NewGuid(), Content("fralda de caca"), Now);
        var trusted = Content("fralda de caca") with { Trusted = true };

        Assert.Equal("not_published", Assert.Throws<VoicePhraseInvalidException>(() => entry.Change(trusted, null, Now)).Problem);
        Assert.Equal("not_published", Assert.Throws<VoicePhraseInvalidException>(() => entry.Change(trusted, Content("fralda com caca"), Now)).Problem);
        Assert.True(entry.Change(trusted, Content("fralda de caca"), Now));
        Assert.True(entry.Trusted);
    }

    [Fact]
    public void Change_Language_IsRefused()
    {
        var entry = VoicePhraseEntry.Create(Guid.NewGuid(), Content("fralda de caca"), Now);

        Assert.Throws<DomainValidationException>(() => entry.Change(Content("fralda de caca") with { Language = "en" }, null, Now));
    }

    [Fact]
    public void Restore_KeepsThePublishedTrust()
    {
        var id = Guid.NewGuid();

        var entry = VoicePhraseEntry.Restore(new VoicePhraseItem(id, Content("fralda de caca") with { Trusted = true }), Now);

        Assert.Equal((id, true, 1), (entry.Id, entry.Trusted, entry.Version));
    }

    [Fact]
    public void Version_NeedsANumberAboveZeroAndCarriesItsETag()
    {
        var sha = new string('a', 64);

        Assert.Throws<DomainValidationException>(() => VoicePhraseVersion.Publish(0, "{}", sha, 0, VoicePhrasePublishChecks.None, null, null, Now));
        Assert.Throws<DomainValidationException>(() => VoicePhraseVersion.Publish(2, "{}", sha, 0, VoicePhrasePublishChecks.None, null, 2, Now));
        var version = VoicePhraseVersion.Publish(3, "{}", sha, 0, VoicePhrasePublishChecks.None, null, 0, Now);
        Assert.Equal("\"voicephrases-3-aaaaaaaa\"", version.ETag);
    }

    [Fact]
    public void Change_OfAVersion_IsAPublishOrARepublish()
    {
        var actor = Guid.NewGuid();
        var sha = new string('b', 64);

        var publish = VoicePhraseChange.OfVersion(actor, VoicePhraseVersion.Publish(1, "{}", sha, 2, VoicePhrasePublishChecks.None, actor, null, Now), Now);
        var republish = VoicePhraseChange.OfVersion(actor, VoicePhraseVersion.Publish(2, "{}", sha, 0, VoicePhrasePublishChecks.None, actor, 0, Now), Now);

        Assert.Equal((VoicePhraseAction.Publish, 1, 2), (publish.Action, publish.Version!.Value, publish.After!.EntryCount!.Value));
        Assert.Equal((VoicePhraseAction.Republish, 0), (republish.Action, republish.After!.RepublishedFrom!.Value));
        Assert.Equal("reset_draft", VoicePhraseActions.ToCode(VoicePhraseAction.ResetDraft));
        Assert.Equal(VoicePhraseAction.Untrust, VoicePhraseActions.Parse("untrust"));
    }

    private static VoicePhraseContent Content(string phrase) => new("pt-BR", phrase, "diaper", Dirty, false);
}
