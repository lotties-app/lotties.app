using System.Globalization;
using Lotties.Api.Consents;
using Lotties.Api.Endpoints;
using Lotties.Application.VoicePhrases;
using Lotties.Domain.Exceptions;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Net.Http.Headers;

namespace Lotties.Api.VoicePhrases;

/// <summary>
/// The voice phrases routes under <c>/api/v1/voice-phrases</c> (docs/design/53-voice-synonym-catalog.md section 3.3). The
/// document is for any signed-in user (every phone app caches it; no baby is involved). The admin routes need
/// <see cref="VoicePhrasePolicies.Admin"/> (realm role <c>lotties-voice-admin</c>) and answer 404 while
/// <c>VoicePhrases:Enabled</c> is false (<see cref="VoicePhraseRequestGuard"/>). None is behind the consent gate: the phrases
/// are one global list, never baby data.
/// </summary>
internal static class VoicePhraseEndpoints
{
    public const string Prefix = "/voice-phrases";

    /// <summary>Phones revalidate at most hourly (design 53 section 5.1).</summary>
    private const string CacheControl = "private, max-age=3600";

    private const string EntryPath = "/entries/{id:guid}";
    private const string AdminReason = "Global voice phrase administration, never baby data (docs/design/53-voice-synonym-catalog.md).";

    /// <summary>Maps the routes; resolving the rules provider here validates the embedded rules at startup (an invalid file stops the API).</summary>
    public static RouteGroupBuilder MapVoicePhraseEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        _ = ((IEndpointRouteBuilder)api).ServiceProvider.GetRequiredService<IVoicePhraseRulesProvider>();
        var phrases = api.MapGroup(Prefix).WithTags("VoicePhrases");
        phrases.MapGet(string.Empty, GetDocumentAsync)
            .AllowWithoutConsent("Reference data or a third-party lookup: no baby is involved.")
            .WithName("GetVoicePhrases")
            .Produces(StatusCodes.Status200OK, contentType: "application/json")
            .Produces(StatusCodes.Status304NotModified);

        var admin = phrases.MapGroup("/admin")
            .RequireAuthorization(VoicePhrasePolicies.Admin)
            .WithMetadata(VoicePhraseAdminEndpointMetadata.Instance)
            .AllowWithoutConsent(AdminReason);
        admin.MapGet("/me", async (IVoicePhraseAdminService service, CancellationToken cancellationToken) => TypedResults.Ok(await service.MeAsync(cancellationToken)));
        admin.MapGet("/entries", GetDraftAsync);
        admin.MapPost("/entries", AddEntryAsync);
        admin.MapPut(EntryPath, ChangeEntryAsync);
        admin.MapDelete(EntryPath, RemoveEntryAsync);
        admin.MapPost("/check", async (IVoicePhraseAdminService service, HttpContext http, CancellationToken cancellationToken) => NoStore(http, await service.CheckAsync(cancellationToken)));
        admin.MapPost("/publish", PublishAsync);
        admin.MapGet("/versions", async (IVoicePhraseAdminService service, CancellationToken cancellationToken) => TypedResults.Ok(await service.ListVersionsAsync(cancellationToken)));
        admin.MapGet("/versions/{version:int}", async (int version, IVoicePhraseAdminService service, CancellationToken cancellationToken) => TypedResults.Ok(await service.GetVersionAsync(version, cancellationToken)));
        admin.MapPost("/versions/{version:int}/republish", RepublishAsync);
        admin.MapPost("/draft/reset", async (IVoicePhraseAdminService service, HttpContext http, CancellationToken cancellationToken) => NoStore(http, await service.ResetDraftAsync(cancellationToken)));
        admin.MapGet("/changes", async (int? limit, DateTimeOffset? before, IVoicePhraseAdminService service, CancellationToken cancellationToken) =>
            TypedResults.Ok(await service.ListChangesAsync(limit, before, cancellationToken)));
        return api;
    }

    /// <summary>
    /// The current document (version 0 while off or before any publish), exactly as stored, with its strong <c>ETag</c>
    /// (<c>"voicephrases-{version}-{sha8}"</c>; 304 on a matching <c>If-None-Match</c>) and <c>Cache-Control: private, max-age=3600</c>.
    /// <c>schema</c> defaults to 1; another one is 400 <c>voice_phrase_schema_unsupported</c>.
    /// </summary>
    private static async Task<IResult> GetDocumentAsync(int? schema, HttpContext http, IVoicePhraseFeed feed, CancellationToken cancellationToken)
    {
        var document = await feed.CurrentAsync(schema ?? Lotties.Domain.VoicePhrases.VoicePhraseDocumentFormat.Schema, cancellationToken);
        http.Response.Headers.ETag = document.ETag;
        http.Response.Headers.CacheControl = CacheControl;
        var current = new EntityTagHeaderValue(document.ETag);
        return http.Request.GetTypedHeaders().IfNoneMatch.Any(tag => tag.Compare(current, useStrongComparison: false) || tag.Equals(EntityTagHeaderValue.Any))
            ? Results.StatusCode(StatusCodes.Status304NotModified)
            : Results.Bytes(document.Json, "application/json");
    }

    private static async Task<Ok<VoicePhraseDraftResponse>> GetDraftAsync(IVoicePhraseAdminService service, HttpContext http, CancellationToken cancellationToken) =>
        NoStore(http, await service.GetDraftAsync(cancellationToken));

    private static async Task<Created<VoicePhraseEntryResponse>> AddEntryAsync(VoicePhraseEntryRequest request, IVoicePhraseAdminService service, HttpContext http, CancellationToken cancellationToken)
    {
        var entry = await service.AddAsync(request, cancellationToken);
        SetETag(http, entry.Version);
        return TypedResults.Created($"{ApiEndpoints.V1Prefix}{Prefix}/admin/entries/{entry.Id}", entry);
    }

    private static async Task<Ok<VoicePhraseEntryResponse>> ChangeEntryAsync(Guid id, VoicePhraseEntryRequest request, IVoicePhraseAdminService service, HttpContext http, CancellationToken cancellationToken)
    {
        var entry = await service.ChangeAsync(id, request, IfMatchVersion(http.Request), cancellationToken);
        SetETag(http, entry.Version);
        return TypedResults.Ok(entry);
    }

    private static async Task<NoContent> RemoveEntryAsync(Guid id, IVoicePhraseAdminService service, HttpContext http, CancellationToken cancellationToken)
    {
        await service.RemoveAsync(id, IfMatchVersion(http.Request), cancellationToken);
        return TypedResults.NoContent();
    }

    private static async Task<Created<VoicePhraseVersionResponse>> PublishAsync(VoicePhrasePublishRequest request, IVoicePhraseAdminService service, CancellationToken cancellationToken)
    {
        var version = await service.PublishAsync(request, cancellationToken);
        return TypedResults.Created($"{ApiEndpoints.V1Prefix}{Prefix}/admin/versions/{version.Version}", version);
    }

    private static async Task<Created<VoicePhraseVersionResponse>> RepublishAsync(int version, IVoicePhraseAdminService service, CancellationToken cancellationToken)
    {
        var published = await service.RepublishAsync(version, cancellationToken);
        return TypedResults.Created($"{ApiEndpoints.V1Prefix}{Prefix}/admin/versions/{published.Version}", published);
    }

    private static Ok<T> NoStore<T>(HttpContext http, T value)
    {
        http.Response.Headers.CacheControl = "no-store";
        return TypedResults.Ok(value);
    }

    private static void SetETag(HttpContext http, int version) =>
        http.Response.Headers.ETag = $"\"{version.ToString(CultureInfo.InvariantCulture)}\"";

    /// <summary>The version of <c>If-Match: "3"</c> (also <c>W/"3"</c> or <c>3</c>); <c>null</c> without the header or for <c>*</c>.</summary>
    private static int? IfMatchVersion(HttpRequest request)
    {
        var header = request.Headers.IfMatch.ToString().Trim();
        if (header.Length == 0 || header == "*")
        {
            return null;
        }

        var value = header.StartsWith("W/", StringComparison.Ordinal) ? header[2..] : header;
        return int.TryParse(value.Trim('"'), NumberStyles.None, CultureInfo.InvariantCulture, out var version) && version > 0
            ? version
            : throw new DomainValidationException("If-Match", "If-Match must be the entry's ETag, e.g. \"3\".");
    }
}
