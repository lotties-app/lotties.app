using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Lotties.Api.Errors;
using Lotties.Api.Tests.Support;
using Lotties.Application.Assistants;
using Lotties.Domain.Assistants;
using Lotties.Domain.Babies;
using Lotties.Domain.Events;
using Lotties.Domain.EventTypes;
using Lotties.Domain.Exceptions;
using static Lotties.Api.Tests.Assistants.AssistantTestKit;

namespace Lotties.Api.Tests.Assistants;

/// <summary>
/// The origin members a normal client may write (docs/design/49b-hands-free-logging.md section 5, <see cref="AppOrigin"/>):
/// the app writes only <c>handsfree</c> (a new entry's <c>via</c>, or <c>updated_via</c> when hands-free stopped someone
/// else's timer), keeps the rest as stored, and can never claim another assistant's name or ask for a deletion; the
/// assistant adapters keep writing their own names through the command layer.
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

    private static async Task AssertRefusedAsync(HttpResponseMessage response, string field)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("validation_failed", problem.GetProperty(DomainExceptionHandler.CodeExtension).GetString());
        Assert.Contains(field, problem.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ANewEntryMarkedHandsFree_IsStoredWithTheMark()
    {
        var baby = await factory.SeedBabyAsync();
        var id = Guid.NewGuid();

        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.DiaperId, """{"content":"WET","via":"handsfree"}""", Start));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(("handsfree", null), (AssistantOrigin.ViaOf((await factory.EventAsync(id)).Payload), AssistantOrigin.UpdatedViaOf((await factory.EventAsync(id)).Payload)));
    }

    [Theory]
    [InlineData("""{"content":"WET","via":"alexa"}""", "payload.via")]
    [InlineData("""{"content":"WET","via":"siri"}""", "payload.via")]
    [InlineData("""{"content":"WET","via":"android"}""", "payload.via")]
    [InlineData("""{"content":"WET","via":"mcp"}""", "payload.via")]
    [InlineData("""{"content":"WET","via":"HandsFree"}""", "payload.via")]
    [InlineData("""{"content":"WET","via":7}""", "payload.via")]
    [InlineData("""{"content":"WET","updated_via":"alexa"}""", "payload.updated_via")]
    [InlineData("""{"content":"WET","delete_requested_via":"handsfree"}""", "payload.delete_requested_via")]
    [InlineData("""{"content":"WET","delete_requested_via":"alexa"}""", "payload.delete_requested_via")]
    public async Task ANewEntryClaimingAnotherOriginOrADeletion_IsRefusedAndNotStored(string payload, string field)
    {
        var baby = await factory.SeedBabyAsync();

        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, Guid.NewGuid()), Body(BuiltInEventTypes.DiaperId, payload, Start));

        await AssertRefusedAsync(response, field);
        Assert.Empty(await factory.EventsAsync(baby.BabyId));
    }

    [Fact]
    public async Task AnEditOfAnAlexaEntry_KeepsWorkingAsBefore_AndKeepRemovesTheRequest()
    {
        var baby = await factory.SeedBabyAsync();
        await factory.RunAsAsync(baby.OwnerSubject, assistant => assistant.LogDiaperAsync(new AssistantInvocation("alexa", "req-1"), DiaperKind.Wet));
        await factory.RunAsAsync(baby.OwnerSubject, assistant => assistant.RequestDeleteLastAsync(new AssistantInvocation("alexa", "req-2")));
        var stored = Assert.Single(await factory.EventsAsync(baby.BabyId));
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
    [InlineData("""{"content":"WET","via":"handsfree"}""", "payload.via")]
    [InlineData("""{"content":"WET","via":"siri"}""", "payload.via")]
    [InlineData("""{"content":"WET","via":"alexa","updated_via":"mcp"}""", "payload.updated_via")]
    [InlineData("""{"content":"WET","via":"alexa","delete_requested_via":"handsfree"}""", "payload.delete_requested_via")]
    public async Task AnEditThatRewritesTheOriginOfAnAlexaEntry_IsRefused(string payload, string field)
    {
        var baby = await factory.SeedBabyAsync();
        await factory.RunAsAsync(baby.OwnerSubject, assistant => assistant.LogDiaperAsync(new AssistantInvocation("alexa", "req-1"), DiaperKind.Wet));
        var stored = Assert.Single(await factory.EventsAsync(baby.BabyId));

        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, stored.Id), Body(BuiltInEventTypes.DiaperId, payload, stored.StartedAt, startedAt: stored.StartedAt));

        await AssertRefusedAsync(response, field);
        Assert.Equal(stored.Payload.Value, (await factory.EventAsync(stored.Id)).Payload.Value);
    }

    [Fact]
    public async Task AnAppEntryCannotBeRenamedHandsFreeLater()
    {
        var baby = await factory.SeedBabyAsync();
        var id = await factory.PutEventAsync(baby.OwnerSubject, baby.BabyId, BuiltInEventTypes.DiaperId, Start, Start, """{"content":"WET"}""");

        var response = await factory.CreateClientFor(baby.OwnerSubject).PutAsync(EventPath(baby.BabyId, id), Body(BuiltInEventTypes.DiaperId, """{"content":"WET","via":"handsfree"}""", Start));

        await AssertRefusedAsync(response, "payload.via");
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
    [InlineData(null, """{"via":"handsfree","updated_via":"handsfree"}""", true)]
    [InlineData(null, """{"via":"alexa"}""", false)]
    [InlineData(null, """{"delete_requested_via":"handsfree"}""", false)]
    [InlineData("""{"via":"alexa"}""", """{"via":"alexa"}""", true)]
    [InlineData("""{"via":"alexa"}""", """{}""", true)]
    [InlineData("""{"via":"alexa"}""", """{"via":"handsfree"}""", false)]
    [InlineData("""{"via":"handsfree"}""", """{"via":"handsfree"}""", true)]
    [InlineData("""{"via":"mcp","updated_via":"alexa"}""", """{"via":"mcp","updated_via":"handsfree"}""", true)]
    [InlineData("""{"via":"mcp","updated_via":"alexa"}""", """{"via":"mcp","updated_via":"siri"}""", false)]
    [InlineData("""{"delete_requested_via":"alexa"}""", """{"delete_requested_via":"alexa"}""", true)]
    [InlineData("""{"delete_requested_via":"alexa"}""", """{"delete_requested_via":"siri"}""", false)]
    public void TheRule(string? stored, string requested, bool allowed)
    {
        void Check() => AppOrigin.EnsureAllowed(stored is null ? null : EventPayload.From(stored), EventPayload.From(requested));

        if (allowed)
        {
            Check();
        }
        else
        {
            Assert.Throws<DomainValidationException>(Check);
        }
    }
}
