using System.Net.Http.Json;
using System.Text.Json;
using Lotties.Api.Tests.Board;
using Lotties.Api.Tests.Support;

namespace Lotties.Api.Tests.VoicePhrases;

/// <summary>Helpers of the voice phrases tests (docs/design/53-voice-synonym-catalog.md): the admin client, entries, publish.</summary>
internal static class VoicePhraseTestKit
{
    public const string AdminRole = "lotties-voice-admin";
    public const string Path = "/api/v1/voice-phrases";
    public const string AdminPath = Path + "/admin";

    /// <summary>A signed-in user holding the realm role <c>lotties-voice-admin</c>.</summary>
    public static HttpClient VoiceAdmin(this ApiFactory factory, string? subject = null, string name = "Voice Admin") =>
        factory.BoardUser(AdminRole, subject, name);

    /// <summary>A pt-BR entry body.</summary>
    public static object Entry(string phrase, string intent, params (string Name, string? Value)[] slots) =>
        EntryIn("pt-BR", phrase, intent, slots);

    public static object EntryIn(string language, string phrase, string intent, (string Name, string? Value)[] slots, bool trusted = false) =>
        new { language, phrase, intent, slots = slots.ToDictionary(slot => slot.Name, slot => slot.Value), trusted };

    /// <summary>Adds an entry (asserting 201) and returns its id.</summary>
    public static async Task<Guid> AddAsync(HttpClient admin, object entry)
    {
        var created = await (await admin.PostAsJsonAsync($"{AdminPath}/entries", entry)).ReadAsync<JsonElement>();
        return created.GetProperty("id").GetGuid();
    }

    /// <summary>Checks the draft, publishes it with the hash the check gave, and returns the new version.</summary>
    public static async Task<int> PublishAsync(HttpClient admin, object? browserCheck = null)
    {
        var check = await (await admin.PostAsJsonAsync($"{AdminPath}/check", new { })).ReadAsync<JsonElement>();
        var published = await (await admin.PostAsJsonAsync($"{AdminPath}/publish", new { draftSha256 = check.GetProperty("draftSha256").GetString(), browserCheck })).ReadAsync<JsonElement>();
        return published.GetProperty("version").GetInt32();
    }

    /// <summary>Every phrase off (version 0 published again) and the draft reset to it: an empty draft and an empty current version.</summary>
    public static async Task CleanSlateAsync(HttpClient admin)
    {
        await (await admin.PostAsJsonAsync($"{AdminPath}/versions/0/republish", new { })).ReadAsync<JsonElement>();
        await (await admin.PostAsJsonAsync($"{AdminPath}/draft/reset", new { })).ReadAsync<JsonElement>();
    }

    public static async Task<JsonElement> DraftAsync(HttpClient admin) =>
        await (await admin.GetAsync($"{AdminPath}/entries")).ReadAsync<JsonElement>();
}
