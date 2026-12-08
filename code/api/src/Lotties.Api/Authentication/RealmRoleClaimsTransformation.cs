using System.Security.Claims;
using Lotties.Api.Board;
using Lotties.Api.VoicePhrases;
using Microsoft.AspNetCore.Authentication;

namespace Lotties.Api.Authentication;

/// <summary>
/// Turns Keycloak's <c>realm_access.roles</c> into claims for exactly the realm roles the API knows (<see cref="KnownRoles"/>:
/// the three project board roles, docs/design/36-project-board.md section 4, and <c>lotties-voice-admin</c>,
/// docs/design/53-voice-synonym-catalog.md section 3.4): a role claim (<see cref="ClaimTypes.Role"/>) per known role, plus the
/// board's permission claims, in an extra identity. Every other realm role is ignored and matching is exact (ordinal).
/// A board key's principal, or one already transformed, is left alone (the transformation runs on every authentication).
/// The only <see cref="IClaimsTransformation"/> of the API: authentication runs one, so every realm role lives here.
/// </summary>
internal sealed class RealmRoleClaimsTransformation : IClaimsTransformation
{
    public const string AuthenticationType = "RealmRoles";

    /// <summary>The realm roles mapped to claims; any other realm role is ignored.</summary>
    public static IReadOnlyList<string> KnownRoles { get; } = [.. BoardClaims.Roles, VoicePhraseClaims.AdminRole];

    public Task<ClaimsPrincipal> TransformAsync(ClaimsPrincipal principal)
    {
        ArgumentNullException.ThrowIfNull(principal);
        if (principal.Identities.Any(identity => identity.AuthenticationType is AuthenticationType or BoardKeyAuthenticationHandler.SchemeName))
        {
            return Task.FromResult(principal);
        }

        var roles = BoardClaims.RealmRolesOf(principal).Where(KnownRoles.Contains).Distinct(StringComparer.Ordinal).ToArray();
        if (roles.Length == 0)
        {
            return Task.FromResult(principal);
        }

        var claims = roles.Select(role => new Claim(ClaimTypes.Role, role))
            .Concat(BoardClaims.PermissionsOf(roles).Select(permission => new Claim(BoardClaims.Permission, permission)));
        var transformed = principal.Clone();
        transformed.AddIdentity(new ClaimsIdentity(claims, AuthenticationType, OidcClaims.Name, ClaimTypes.Role));
        return Task.FromResult(transformed);
    }
}
