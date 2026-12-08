using Lotties.Api.Configuration;
using Lotties.Infrastructure;
using Lotties.Infrastructure.AddressLookup;
using Lotties.Infrastructure.Persistence;
using Lotties.Infrastructure.Persistence.Errors;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;

namespace Lotties.Api.Tests.Support;

/// <summary>
/// Hosts the real API in the <c>Testing</c> environment with a header-driven test authentication scheme and a
/// throw-away SQLite file database instead of PostgreSQL, so no Docker or real database is needed.
/// </summary>
/// <remarks>
/// The production EF model is used unchanged: <c>jsonb</c> column types are plain type names to SQLite and the
/// value converters already store JSON as text. Only timestamps (stored as UTC ticks so SQLite can filter and order
/// them) and the <c>xmin</c> row versions (a plain integer concurrency token) differ (<see cref="SqliteModelCustomizer"/>).
/// SQLite keeps the unique indexes, so user-creation races are real;
/// <see cref="SqliteUniqueViolationDetector"/> lets the repositories recognize them as PostgreSQL unique violations.
/// The data plane's context runs on the control context's connection, as in production, and <see cref="PlaneSaveGuard"/> fails
/// a save of one plane that would leave the other plane's changes behind.
/// </remarks>
public class ApiFactory : WebApplicationFactory<Program>
{
    private readonly string _databasePath = Path.Combine(Path.GetTempPath(), $"lotties-tests-{Guid.NewGuid():N}.db");

    private readonly TestConsentGrant _consentGrant = new();

    /// <summary>
    /// Whether users the host creates from now on get a current core consent (on by default: that is how the whole suite passes
    /// the consent gate unchanged, see <see cref="TestConsentGrant"/>). The consent tests turn it off.
    /// </summary>
    public bool GrantConsentToNewUsers
    {
        get => _consentGrant.Enabled;
        set => _consentGrant.Enabled = value;
    }

    private string ConnectionString => new SqliteConnectionStringBuilder
    {
        DataSource = _databasePath,
        Pooling = false,
        DefaultTimeout = 30,
    }.ToString();

    public async Task SeedAsync(Func<LottiesDbContext, Task> seed)
    {
        await using var scope = Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<LottiesDbContext>();
        await seed(context);
        await context.SaveChangesAsync();
    }

    public async Task<TResult> QueryAsync<TResult>(Func<LottiesDbContext, Task<TResult>> query)
    {
        await using var scope = Services.CreateAsyncScope();
        return await query(scope.ServiceProvider.GetRequiredService<LottiesDbContext>());
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment(ApiEnvironments.Testing);

        // The project board is off by default in production; on here so the endpoint matrix and the board tests reach
        // its routes (BoardAuthorizationTests turns it off again to check the 404); its MCP endpoint too (BoardMcpHttpTests).
        builder.UseSetting("Board:Enabled", "true");
        builder.UseSetting("Board:Mcp:Enabled", "true");
        // Community insights are off by default in production (docs/design/34, task T2); on here so the endpoint matrix, the account
        // erasure fixture and the consent tests reach the consent routes (CommunityConsentEndpointTests turns it off again for the 404).
        builder.UseSetting("CommunityInsights:Enabled", "true");
        // The voice phrases administration is off by default in production (docs/design/53); on here so the endpoint matrix and
        // the voice phrase tests reach its admin routes (VoicePhraseEndpointTests turns it off again for the 404 and version 0).
        builder.UseSetting("VoicePhrases:Enabled", "true");
        // A loaded CI runner can hold a request for minutes before it runs; the production 30 s request timeout would abort
        // it ("The application aborted the request"). RequestLimitTests checks the real defaults on a host of its own.
        builder.UseSetting("RequestLimits:RequestTimeoutSeconds", "600");
        builder.UseSetting("RequestLimits:ImportRequestTimeoutSeconds", "600");
        builder.ConfigureTestServices(ReplaceDatabaseAndAuthentication);
    }

    /// <summary>
    /// The suite runs hundreds of in-memory hosts at once, so on a small CI runner a request can wait minutes for a CPU slice:
    /// the default 100 s client timeout turned that into failures that say nothing about the code under test.
    /// </summary>
    protected override void ConfigureClient(HttpClient client) => client.Timeout = TimeSpan.FromMinutes(10);

    protected override IHost CreateHost(IHostBuilder builder)
    {
        var host = base.CreateHost(builder);
        using var scope = host.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<LottiesDbContext>().Database.EnsureCreated();
        return host;
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        File.Delete(_databasePath);
    }

    private void ReplaceDatabaseAndAuthentication(IServiceCollection services)
    {
        services.RemoveAll<DbContextOptions<LottiesDbContext>>();
        services.RemoveAll<DbContextOptions>();
        // Since EF Core 9 AddDbContext also registers its options callback (UseNpgsql) separately and every registered
        // callback runs: without removing it, both providers would be configured.
        services.RemoveAll<IDbContextOptionsConfiguration<LottiesDbContext>>();
        services.AddDbContext<LottiesDbContext>(options => options
            .UseSqlite(ConnectionString)
            .UseSnakeCaseNamingConvention()
            .ReplaceService<IModelCustomizer, SqliteModelCustomizer>()
            .AddInterceptors(_consentGrant, PlaneSaveGuard.Instance));
        services.RemoveAll<DbContextOptions<LottiesDataDbContext>>();
        services.RemoveAll<IDbContextOptionsConfiguration<LottiesDataDbContext>>();
        services.AddDbContext<LottiesDataDbContext>((provider, options) => options
            .UseSqlite(InfrastructureServiceCollectionExtensions.SharedConnection(provider))
            .UseSnakeCaseNamingConvention()
            .ReplaceService<IModelCustomizer, SqliteModelCustomizer>()
            .AddInterceptors(PlaneSaveGuard.Instance));
        services.AddSingleton<IUniqueViolationDetector, SqliteUniqueViolationDetector>();
        services.AddAuthentication().AddScheme<AuthenticationSchemeOptions, TestAuthHandler>(TestAuthHandler.SchemeName, null);
        services.PostConfigure<AuthenticationOptions>(UseTestSchemeByDefault);
        services.AddSingleton<IStartupFilter, ProbeEndpointsStartupFilter>();
        services.AddHttpClient(AddressLookupServiceCollectionExtensions.HttpClientName).ConfigurePrimaryHttpMessageHandler(() => new NoNetworkHandler());
    }

    private static void UseTestSchemeByDefault(AuthenticationOptions options)
    {
        options.DefaultScheme = TestAuthHandler.SchemeName;
        options.DefaultAuthenticateScheme = TestAuthHandler.SchemeName;
        options.DefaultChallengeScheme = TestAuthHandler.SchemeName;
        options.DefaultForbidScheme = TestAuthHandler.SchemeName;
    }
}
