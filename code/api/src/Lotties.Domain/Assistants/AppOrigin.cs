using System.Text.Json;
using Lotties.Domain.Events;
using Lotties.Domain.Exceptions;

namespace Lotties.Domain.Assistants;

/// <summary>
/// What the app, a normal client of <c>PUT /events/{id}</c>, may write in the origin members of an event payload
/// (docs/design/49b-hands-free-logging.md section 5; docs/design/32-assistants.md section 5.2). The only origin the app
/// itself writes is <see cref="HandsFree"/>, the in-app hands-free mode of the phone apps:
/// <list type="bullet">
/// <item>a new event: <c>via</c> and <c>updated_via</c> absent or <c>handsfree</c>, no delete request;</item>
/// <item>a stored event: <c>via</c> and the delete request as stored or removed (Keep removes the request), and
/// <c>updated_via</c> as stored, removed, or <c>handsfree</c> (hands-free stopped a timer another origin started).</item>
/// </list>
/// Anything else, another assistant's name above all, is refused: the app can never claim Alexa, Siri, Android or an AI
/// assistant, nor ask for a deletion in an assistant's name. An edit that keeps what is stored passes, so a normal edit of
/// an assistant's entry behaves as before. The assistant adapters write through the command layer, which this check does
/// not apply to; neither does a backup restore (a file Lotties exported, applied through the event service).
/// </summary>
public static class AppOrigin
{
    /// <summary>The origin of the in-app hands-free mode (<c>via</c> / <c>updated_via</c>).</summary>
    public const string HandsFree = "handsfree";

    /// <summary>Throws <see cref="DomainValidationException"/> when <paramref name="requested"/> writes an origin the app may not write.</summary>
    /// <param name="stored">The stored event's payload, <c>null</c> for a new event.</param>
    /// <param name="requested">The payload the client sent.</param>
    public static void EnsureAllowed(EventPayload? stored, EventPayload requested)
    {
        using var asked = JsonDocument.Parse(requested.Value);
        if (asked.RootElement.ValueKind != JsonValueKind.Object)
        {
            return;
        }

        using var kept = stored is { } before ? JsonDocument.Parse(before.Value) : null;
        var keptRoot = kept?.RootElement;
        Check(asked.RootElement, keptRoot, AssistantOrigin.ViaMember, handsFreeAllowed: stored is null);
        Check(asked.RootElement, keptRoot, AssistantOrigin.UpdatedViaMember, handsFreeAllowed: true);
        Check(asked.RootElement, keptRoot, AssistantOrigin.DeleteRequestedViaMember, handsFreeAllowed: false);
    }

    private static void Check(JsonElement asked, JsonElement? stored, string member, bool handsFreeAllowed)
    {
        if (!asked.TryGetProperty(member, out var value))
        {
            return;
        }

        if (handsFreeAllowed && value.ValueKind == JsonValueKind.String && value.GetString() == HandsFree)
        {
            return;
        }

        if (stored is { ValueKind: JsonValueKind.Object } kept
            && kept.TryGetProperty(member, out var storedValue)
            && JsonElement.DeepEquals(storedValue, value))
        {
            return;
        }

        throw new DomainValidationException(
            $"payload.{member}",
            $"The app may not set '{member}' to this value: it keeps the stored value, removes it, or writes '{HandsFree}' where hands-free may.");
    }
}
