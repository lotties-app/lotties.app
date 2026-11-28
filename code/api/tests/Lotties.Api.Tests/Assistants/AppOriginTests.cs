using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Lotties.Api.Tests.Support;
using Lotties.Application.Assistants;
using Lotties.Domain.Assistants;
using Lotties.Domain.Babies;
using Lotties.Domain.Events;
using Lotties.Domain.EventTypes;
using static Lotties.Api.Tests.Assistants.AssistantTestKit;

namespace Lotties.Api.Tests.Assistants;

/// <summary>
/// The origin members a normal client may write (docs/design/49b-hands-free-logging.md section 4, <see cref="AppOrigin"/>):
/// the app writes only <c>handsfree</c> (a new entry's <c>via</c>, or <c>updated_via</c> when hands-free stopped someone
/// else's timer) and keeps the rest as stored. A value it may not write is never a refusal (that would dead-letter a real
/// change in the outbox): it becomes the stored one, or is dropped; the sanitized payload is what is stored and returned,
/// replays stay idempotent and stale writes stay ignored. The assistant adapters keep writing their own names through the
/// command layer.
/// </summary>
public sealed class AppOriginTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private static readonly DateTimeOffset Start = DateTimeOffset.UtcNow.AddMinutes(-30);

    private static string EventPath(Guid babyId, Guid eventId) => $"/api/v1/babies/{babyId}/events/{eventId}";

    private static StringContent Body(Guid typeId, string payload, DateTimeOffset? endedAt = null, DateTimeOffset? updatedAt = null, DateTimeOffset? startedAt = null) =>
        new(
            JsonSerializer.Serialize(new { typeId, startedAt = startedAt ?? Start, endedAt, payload = JsonDocument.Parse(payload).RootElement, updatedAt = updatedAt ?? DateTimeOffset.UtcNow }),
            Encoding.UTF8,
            "application/json");

    private static readonly string[] OriginMembers =
    [
        AssistantOrigin.ViaMember,
        AssistantOrigin.UpdatedViaMember,
        AssistantOrigin.DeleteRequestedViaMember,
        AssistantOrigin.DeleteRequestedAtMember,
    ];

    /// <summary>The origin members of a payload, by name, as their raw JSON.</summary>
    private static Dictionary<string, string> Origins(JsonElement payload) =>
        OriginMembers
            .Where(member => payload.TryGetProperty(member, out _))
            .ToDictionary(member => member, member => payload.GetProperty(member).GetRawText());

    private static Dictionary<string, string> Origins(Event stored) => Origins(PayloadOf(stored));

    private static async Task<JsonElement> ReturnedPayloadAsync(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("payload");

    private async Task<(SeededBaby Baby, Event Stored)> AlexaDiaperWithDeleteRequestAsync()
    {
        var baby = await factory.SeedBabyAsync();
        await factory.RunAsAsync(baby.OwnerSubject, assistant => assistant.LogDiaperAsync(new AssistantInvocation("alexa", "req-1"), DiaperKind.Wet));
        await factory.RunAsAsync(baby.OwnerSubject, assistant => assistant.RequestDeleteLastAsync(new AssistantInvocation("alexa", "req-2")));
        return (baby, Assert.Single(await factory.EventsAsync(baby.BabyId)));
    }

    [Fact]
    public async Task ANewEntryMarkedHandsFree_IsStoredWithTheMark()
    {
        var baby = await factory.SeedBabyAsync();
        var id = Guid.NewGuid();

        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.DiaperId, """{"content":"WET","via":"handsfree"}""", Start));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(new Dictionary<string, string> { ["via"] = "\"handsfree\"" }, Origins(await factory.EventAsync(id)));
    }

    [Theory]
    [InlineData("""{"content":"WET","via":"alexa"}""")]
    [InlineData("""{"content":"WET","via":"siri"}""")]
    [InlineData("""{"content":"WET","via":"android"}""")]
    [InlineData("""{"content":"WET","via":"mcp"}""")]
    [InlineData("""{"content":"WET","via":"HandsFree"}""")]
    [InlineData("""{"content":"WET","via":7}""")]
    [InlineData("""{"content":"WET","updated_via":"alexa"}""")]
    [InlineData("""{"content":"WET","delete_requested_via":"handsfree","delete_requested_at":"2026-01-10T12:00:00.000Z"}""")]
    [InlineData("""{"content":"WET","delete_requested_via":"alexa","delete_requested_at":"2026-01-10T12:00:00.000Z"}""")]
    public async Task ANewEntryClaimingAnotherOriginOrADeletion_IsStoredWithoutIt_NeverRefused(string payload)
    {
        var baby = await factory.SeedBabyAsync();
        var id = Guid.NewGuid();

        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.DiaperId, payload, Start));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var stored = await factory.EventAsync(id);
        Assert.Empty(Origins(stored));
        Assert.Empty(Origins(await ReturnedPayloadAsync(response)));
        Assert.Equal("WET", PayloadOf(stored).GetProperty("content").GetString());
    }

    [Fact]
    public async Task TheAppsUndoOfADelete_CopyingAnAlexaEntryIntoANewEvent_IsStoredWithoutTheAlexaMarks()
    {
        var (baby, alexa) = await AlexaDiaperWithDeleteRequestAsync();
        var copy = Guid.NewGuid();

        // restoreDeletedEvent (web, now/nightEndsWakeUp.ts) creates a new event with the deleted one's whole payload.
        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, copy), Body(BuiltInEventTypes.DiaperId, alexa.Payload.Value, alexa.StartedAt, startedAt: alexa.StartedAt));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Empty(Origins(await factory.EventAsync(copy)));
        Assert.Equal(alexa.Payload.Value, (await factory.EventAsync(alexa.Id)).Payload.Value);
    }

    [Fact]
    public async Task ReplayingASanitizedCreate_ReturnsTheSameRepresentation()
    {
        var baby = await factory.SeedBabyAsync();
        var id = Guid.NewGuid();
        var client = factory.CreateClientFor(baby.OwnerSubject);
        var updatedAt = DateTimeOffset.UtcNow;
        const string Payload = """{"content":"WET","via":"alexa","delete_requested_via":"alexa"}""";

        var first = await client.PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.DiaperId, Payload, Start, updatedAt));
        var replay = await client.PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.DiaperId, Payload, Start, updatedAt));

        Assert.Equal((HttpStatusCode.Created, HttpStatusCode.OK), (first.StatusCode, replay.StatusCode));
        Assert.Equal(await first.Content.ReadAsStringAsync(), await replay.Content.ReadAsStringAsync());
        Assert.Empty(Origins(await factory.EventAsync(id)));
    }

    [Fact]
    public async Task AnEditOfAnAlexaEntry_KeepsWorkingAsBefore_AndKeepRemovesTheRequest()
    {
        var (baby, stored) = await AlexaDiaperWithDeleteRequestAsync();
        var client = factory.CreateClientFor(baby.OwnerSubject);
        var at = stored.StartedAt;

        var edit = await client.PutAsync(
            EventPath(baby.BabyId, stored.Id),
            Body(BuiltInEventTypes.DiaperId, $$"""{"content":"DIRTY","via":"alexa","delete_requested_via":"alexa","delete_requested_at":"{{PayloadOf(stored).GetProperty("delete_requested_at").GetString()}}"}""", at, startedAt: at));
        var keep = await client.PutAsync(EventPath(baby.BabyId, stored.Id), Body(BuiltInEventTypes.DiaperId, """{"content":"DIRTY","via":"alexa"}""", at, DateTimeOffset.UtcNow.AddSeconds(1), at));

        Assert.Equal((HttpStatusCode.OK, HttpStatusCode.OK), (edit.StatusCode, keep.StatusCode));
        var kept = await factory.EventAsync(stored.Id);
        Assert.Equal(("alexa", null, "DIRTY"), (AssistantOrigin.ViaOf(kept.Payload), AssistantOrigin.DeleteRequestedViaOf(kept.Payload), PayloadOf(kept).GetProperty("content").GetString()));
    }

    [Theory]
    [InlineData("""{"content":"DIRTY","via":"handsfree"}""")]
    [InlineData("""{"content":"DIRTY","via":"siri"}""")]
    [InlineData("""{"content":"DIRTY","via":"alexa","updated_via":"mcp"}""")]
    [InlineData("""{"content":"DIRTY","via":"alexa","delete_requested_via":"handsfree","delete_requested_at":"2026-01-10T12:00:00.000Z"}""")]
    public async Task AnEditThatRewritesTheOriginOfAnAlexaEntry_KeepsTheStoredOrigin_AndAppliesTheRest(string payload)
    {
        var baby = await factory.SeedBabyAsync();
        await factory.RunAsAsync(baby.OwnerSubject, assistant => assistant.LogDiaperAsync(new AssistantInvocation("alexa", "req-1"), DiaperKind.Wet));
        var stored = Assert.Single(await factory.EventsAsync(baby.BabyId));

        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, stored.Id), Body(BuiltInEventTypes.DiaperId, payload, stored.StartedAt, startedAt: stored.StartedAt));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var edited = await factory.EventAsync(stored.Id);
        Assert.Equal(new Dictionary<string, string> { ["via"] = "\"alexa\"" }, Origins(edited));
        Assert.Equal(Origins(edited), Origins(await ReturnedPayloadAsync(response)));
        Assert.Equal("DIRTY", PayloadOf(edited).GetProperty("content").GetString());
    }

    [Fact]
    public async Task AnUpdatedViaOfAnotherAssistant_StaysAsStored_ButHandsFreeMayReplaceIt()
    {
        var baby = await factory.SeedBabyAsync();
        var id = await factory.PutEventAsync(baby.OwnerSubject, baby.BabyId, BuiltInEventTypes.SleepId, Start, null, """{"kind":"nap"}""");
        await factory.RunAsAsync(baby.OwnerSubject, assistant => assistant.LogSleepEndAsync(new AssistantInvocation("alexa", "req-stop")));
        var stopped = await factory.EventAsync(id);
        var client = factory.CreateClientFor(baby.OwnerSubject);

        var other = await client.PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.SleepId, """{"kind":"night","updated_via":"mcp"}""", stopped.EndedAt, DateTimeOffset.UtcNow.AddSeconds(1)));
        Assert.Equal(HttpStatusCode.OK, other.StatusCode);
        var afterOther = await factory.EventAsync(id);
        Assert.Equal(("alexa", "night"), (AssistantOrigin.UpdatedViaOf(afterOther.Payload), PayloadOf(afterOther).GetProperty("kind").GetString()));

        var handsFree = await client.PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.SleepId, """{"kind":"night","updated_via":"handsfree"}""", stopped.EndedAt, DateTimeOffset.UtcNow.AddSeconds(2)));
        Assert.Equal(HttpStatusCode.OK, handsFree.StatusCode);
        Assert.Equal("handsfree", AssistantOrigin.UpdatedViaOf((await factory.EventAsync(id)).Payload));
    }

    [Fact]
    public async Task AfterKeep_AStaleOfflineEditCarryingTheRequest_IsIgnored_AndANewerOneNeverBringsItBack()
    {
        var (baby, stored) = await AlexaDiaperWithDeleteRequestAsync();
        var requestedAt = PayloadOf(stored).GetProperty("delete_requested_at").GetString();
        var keepAt = stored.ClientUpdatedAt.AddSeconds(10);
        var phoneB = factory.CreateClientFor(baby.OwnerSubject);
        var phoneA = factory.CreateClientFor(baby.OwnerSubject);
        var withRequest = $$"""{"content":"DIRTY","via":"alexa","delete_requested_via":"alexa","delete_requested_at":"{{requestedAt}}"}""";

        var keep = await phoneB.PutAsync(EventPath(baby.BabyId, stored.Id), Body(BuiltInEventTypes.DiaperId, """{"content":"WET","via":"alexa"}""", stored.StartedAt, keepAt, stored.StartedAt));
        Assert.Equal(HttpStatusCode.OK, keep.StatusCode);
        var afterKeep = await factory.EventAsync(stored.Id);

        // Phone A edited offline before the Keep: its write is stale, ignored as before (no change, no new timestamp).
        var stale = await phoneA.PutAsync(EventPath(baby.BabyId, stored.Id), Body(BuiltInEventTypes.DiaperId, withRequest, stored.StartedAt, keepAt.AddSeconds(-5), stored.StartedAt));
        Assert.Equal(HttpStatusCode.OK, stale.StatusCode);
        var afterStale = await factory.EventAsync(stored.Id);
        Assert.Equal((afterKeep.UpdatedAt, afterKeep.Payload.Value), (afterStale.UpdatedAt, afterStale.Payload.Value));
        Assert.Null(AssistantOrigin.DeleteRequestedViaOf(afterStale.Payload));

        // A newer edit still carrying the request is applied, without the request.
        var newer = await phoneA.PutAsync(EventPath(baby.BabyId, stored.Id), Body(BuiltInEventTypes.DiaperId, withRequest, stored.StartedAt, keepAt.AddSeconds(5), stored.StartedAt));
        Assert.Equal(HttpStatusCode.OK, newer.StatusCode);
        var applied = await factory.EventAsync(stored.Id);
        Assert.Equal(("DIRTY", "alexa", null), (PayloadOf(applied).GetProperty("content").GetString(), AssistantOrigin.ViaOf(applied.Payload), AssistantOrigin.DeleteRequestedViaOf(applied.Payload)));
        Assert.False(PayloadOf(applied).TryGetProperty("delete_requested_at", out _));
    }

    [Fact]
    public async Task AnAppEntryIsNeverRenamedHandsFreeLater()
    {
        var baby = await factory.SeedBabyAsync();
        var id = await factory.PutEventAsync(baby.OwnerSubject, baby.BabyId, BuiltInEventTypes.DiaperId, Start, Start, """{"content":"WET"}""");

        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.DiaperId, """{"content":"DIRTY","via":"handsfree"}""", Start));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var edited = await factory.EventAsync(id);
        Assert.Equal(("DIRTY", null), (PayloadOf(edited).GetProperty("content").GetString(), AssistantOrigin.ViaOf(edited.Payload)));
    }

    [Fact]
    public async Task HandsFreeStoppingSomeoneElsesSleep_MarksUpdatedVia_ForACaregiverToo()
    {
        var baby = await factory.SeedBabyAsync(BabyRole.Caregiver);
        var id = await factory.PutEventAsync(baby.OwnerSubject, baby.BabyId, BuiltInEventTypes.SleepId, Start, null, """{"kind":"nap"}""");
        var end = DateTimeOffset.UtcNow;

        var response = await factory.CreateClientFor(baby.SubjectOf(BabyRole.Caregiver)).PutAsync(
            EventPath(baby.BabyId, id),
            Body(BuiltInEventTypes.SleepId, """{"kind":"nap","updated_via":"handsfree"}""", end));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var stopped = await factory.EventAsync(id);
        Assert.Equal((false, null, "handsfree"), (stopped.IsRunning, AssistantOrigin.ViaOf(stopped.Payload), AssistantOrigin.UpdatedViaOf(stopped.Payload)));
    }

    [Fact]
    public async Task AnAlexaStop_StillMarksTheAppsSleep()
    {
        var baby = await factory.SeedBabyAsync();
        var id = await factory.PutEventAsync(baby.OwnerSubject, baby.BabyId, BuiltInEventTypes.SleepId, Start, null, """{"kind":"nap","via":"handsfree"}""");

        await factory.RunAsAsync(baby.OwnerSubject, assistant => assistant.LogSleepEndAsync(new AssistantInvocation("alexa", "req-stop")));

        var stopped = await factory.EventAsync(id);
        Assert.Equal(("handsfree", "alexa"), (AssistantOrigin.ViaOf(stopped.Payload), AssistantOrigin.UpdatedViaOf(stopped.Payload)));
    }

    [Theory]
    [InlineData(null, """{"a":1,"via":"handsfree","updated_via":"handsfree"}""", """{"a":1,"via":"handsfree","updated_via":"handsfree"}""")]
    [InlineData(null, """{"a":1,"via":"alexa"}""", """{"a":1}""")]
    [InlineData(null, """{"delete_requested_via":"handsfree","delete_requested_at":"x","a":1}""", """{"a":1}""")]
    [InlineData("""{"via":"alexa"}""", """{"via":"alexa"}""", """{"via":"alexa"}""")]
    [InlineData("""{"via":"alexa"}""", """{}""", """{}""")]
    [InlineData("""{"via":"alexa"}""", """{"via":"handsfree"}""", """{"via":"alexa"}""")]
    [InlineData("""{}""", """{"via":"handsfree"}""", """{}""")]
    [InlineData("""{"via":"handsfree"}""", """{"via":"handsfree"}""", """{"via":"handsfree"}""")]
    [InlineData("""{"via":"mcp","updated_via":"alexa"}""", """{"via":"mcp","updated_via":"handsfree"}""", """{"via":"mcp","updated_via":"handsfree"}""")]
    [InlineData("""{"via":"mcp","updated_via":"alexa"}""", """{"via":"mcp","updated_via":"siri"}""", """{"via":"mcp","updated_via":"alexa"}""")]
    [InlineData("""{"delete_requested_via":"alexa","delete_requested_at":"t"}""", """{"delete_requested_via":"alexa","delete_requested_at":"t"}""", """{"delete_requested_via":"alexa","delete_requested_at":"t"}""")]
    [InlineData("""{"delete_requested_via":"alexa","delete_requested_at":"t"}""", """{"delete_requested_via":"siri","delete_requested_at":"u"}""", """{"delete_requested_via":"alexa","delete_requested_at":"t"}""")]
    [InlineData("""{}""", """{"delete_requested_via":"alexa","delete_requested_at":"t"}""", """{}""")]
    public void TheRule(string? stored, string requested, string expected)
    {
        var asked = EventPayload.From(requested);
        var result = AppOrigin.Sanitize(stored is null ? null : EventPayload.From(stored), asked);

        Assert.True(JsonElement.DeepEquals(JsonDocument.Parse(expected).RootElement, JsonDocument.Parse(result.Value).RootElement), result.Value);
        // Nothing to reset: the very same payload, so an allowed write keeps its exact representation.
        Assert.Equal(requested == expected, ReferenceEquals(asked.Value, result.Value));
    }
}
