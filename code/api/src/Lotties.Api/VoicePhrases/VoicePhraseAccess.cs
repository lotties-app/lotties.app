using Lotties.Api.Authentication;
using Lotties.Application.VoicePhrases;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;

namespace Lotties.Api.VoicePhrases;

/// <summary>
/// The realm role of the voice phrases administration (docs/design/53-voice-synonym-catalog.md sections 3.4 and 9, decided by
/// the owner): <c>lotties-voice-admin</c> in the Lotties realm, mapped to a role claim by <see cref="RealmRoleClaimsTransformation"/>.
/// Never in the default roles, never on an API key or a demo account.
/// </summary>
internal static class VoicePhraseClaims
{
    public const string AdminRole = "lotties-voice-admin";
}

/// <summary>The authorization policy of the admin routes: a signed-in user holding <see cref="VoicePhraseClaims.AdminRole"/>.</summary>
internal static class VoicePhrasePolicies
{
    public const string Admin = "VoicePhrasesAdmin";
}

/// <summary>Endpoint metadata: the route is one of the voice phrases admin routes.</summary>
internal sealed class VoicePhraseAdminEndpointMetadata
{
    private VoicePhraseAdminEndpointMetadata()
    {
    }

    public static VoicePhraseAdminEndpointMetadata Instance { get; } = new();
}

/// <summary>
/// Runs right after authentication, on the voice phrases admin routes only: while <see cref="VoicePhraseOptions.Enabled"/> is
/// false (the default) every admin route answers a bare 404 before any 401 or 403, so the feature looks like no route and the
/// Hub entry stays hidden. The public <c>GET /voice-phrases</c> is not guarded: off, it serves the empty version 0.
/// </summary>
internal sealed class VoicePhraseRequestGuard(RequestDelegate next, IOptionsMonitor<VoicePhraseOptions> options)
{
    public async Task InvokeAsync(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (context.GetEndpoint()?.Metadata.GetMetadata<VoicePhraseAdminEndpointMetadata>() is not null && !options.CurrentValue.Enabled)
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }

        await next(context);
    }
}

internal static class VoicePhraseServiceCollectionExtensions
{
    /// <summary>
    /// The admin-editable voice phrases (docs/design/53-voice-synonym-catalog.md): <see cref="VoicePhraseOptions"/> (section
    /// <c>VoicePhrases</c>, env <c>VoicePhrases__Enabled</c>; off by default), the realm role claims transformation and the
    /// <see cref="VoicePhrasePolicies.Admin"/> policy.
    /// </summary>
    public static IServiceCollection AddVoicePhrases(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);
        services.AddOptions<VoicePhraseOptions>().Bind(configuration.GetSection(VoicePhraseOptions.SectionName));
        services.Replace(ServiceDescriptor.Singleton<IClaimsTransformation, RealmRoleClaimsTransformation>());
        services.AddAuthorizationBuilder()
            .AddPolicy(VoicePhrasePolicies.Admin, policy => policy.RequireAuthenticatedUser().RequireRole(VoicePhraseClaims.AdminRole));
        return services;
    }

    /// <summary>The voice phrases guard (<see cref="VoicePhraseRequestGuard"/>): right after authentication, before the rate limiter.</summary>
    public static IApplicationBuilder UseVoicePhraseRequestGuard(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        return app.UseMiddleware<VoicePhraseRequestGuard>();
    }
}
