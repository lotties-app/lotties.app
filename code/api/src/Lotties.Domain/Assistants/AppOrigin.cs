using System.Text.Json;
using System.Text.Json.Nodes;
using Lotties.Domain.Events;

namespace Lotties.Domain.Assistants;

/// <summary>
/// What the app, a normal client of <c>PUT /events/{id}</c>, may write in the origin members of an event payload
/// (docs/design/49b-hands-free-logging.md section 4; docs/design/32-assistants.md section 5.2). The only origin the app
/// itself writes is <see cref="HandsFree"/>, the in-app hands-free mode of the phone apps:
/// <list type="bullet">
/// <item>a new event: <c>via</c> and <c>updated_via</c> absent or <c>handsfree</c>, no delete request;</item>
/// <item>a stored event: <c>via</c> and the delete request (<c>delete_requested_via</c>, <c>delete_requested_at</c>) as
/// stored or removed (Keep removes the request), and <c>updated_via</c> as stored, removed, or <c>handsfree</c>
/// (hands-free stopped, paused or resumed a timer another origin started).</item>
/// </list>
/// A write is never refused for these members (that would dead-letter a real change in the outbox: an offline edit made
/// before a Keep elsewhere, the app's "Undo" of a delete that copies an assistant's entry into a new event, an older
/// app): a value the app may not write is replaced by the stored one, or dropped when there is none (<see cref="Sanitize"/>).
/// So the app can never claim Alexa, Siri, Android or an AI assistant, nor create a deletion request, and an edit that
/// keeps what is stored passes unchanged, as before. The assistant adapters write through the command layer, which this
/// does not apply to; neither does a backup restore (a file Lotties exported, applied through the event service).
/// </summary>
public static class AppOrigin
{
    /// <summary>The origin of the in-app hands-free mode (<c>via</c> / <c>updated_via</c>).</summary>
    public const string HandsFree = "handsfree";

    /// <summary>
    /// <paramref name="requested"/> with every origin member the app may not write replaced by the stored value, or removed
    /// when <paramref name="stored"/> has none (a new event, or a member it does not carry). The same instance when nothing
    /// had to change, so an allowed request keeps its exact representation; deterministic, so a replay gives the same payload.
    /// </summary>
    /// <param name="stored">The stored event's payload, <c>null</c> for a new event.</param>
    /// <param name="requested">The payload the client sent.</param>
    public static EventPayload Sanitize(EventPayload? stored, EventPayload requested)
    {
        if (JsonNode.Parse(requested.Value) is not JsonObject asked)
        {
            return requested;
        }

        var kept = stored is { } before ? JsonNode.Parse(before.Value) as JsonObject : null;
        var isNew = stored is null;
        var changed = Settle(asked, kept, AssistantOrigin.ViaMember, handsFreeAllowed: isNew);
        changed |= Settle(asked, kept, AssistantOrigin.UpdatedViaMember, handsFreeAllowed: true);
        changed |= Settle(asked, kept, AssistantOrigin.DeleteRequestedViaMember, handsFreeAllowed: false);
        changed |= Settle(asked, kept, AssistantOrigin.DeleteRequestedAtMember, handsFreeAllowed: false);
        return changed ? EventPayload.From(asked.ToJsonString()) : requested;
    }

    private static bool IsHandsFree(JsonNode? value) =>
        value is JsonValue text && text.GetValueKind() == JsonValueKind.String && text.GetValue<string>() == HandsFree;

    /// <summary>Puts back the stored value of <paramref name="member"/> (or removes it) when the asked one is not allowed; true when it changed.</summary>
    private static bool Settle(JsonObject asked, JsonObject? stored, string member, bool handsFreeAllowed)
    {
        if (!asked.TryGetPropertyValue(member, out var value))
        {
            return false;
        }

        if (handsFreeAllowed && IsHandsFree(value))
        {
            return false;
        }

        JsonNode? storedValue = null;
        var storedHas = stored is not null && stored.TryGetPropertyValue(member, out storedValue);
        if (storedHas && JsonNode.DeepEquals(storedValue, value))
        {
            return false;
        }

        if (storedHas)
        {
            asked[member] = storedValue?.DeepClone();
        }
        else
        {
            asked.Remove(member);
        }

        return true;
    }
}
