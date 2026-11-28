using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Lotties.Api.Tests.Support;
using Lotties.Domain.Babies;

namespace Lotties.Api.Tests.Endpoints;

/// <summary>
/// The bottle limit settings (docs/design/50-bottle-limit.md): the baby's two limits (<c>PUT /babies/{id}/bottle-limits</c>,
/// served in <c>GET /babies</c>, a Doctor reads them only with the daily log) and a formula's label value
/// (<c>labelLimitMinutes</c>, which a body without it, an older app, never erases).
/// </summary>
public sealed class BottleLimitEndpointTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private static string BabyPath(Guid babyId) => $"/api/v1/babies/{babyId}";

    private static string LimitsPath(Guid babyId) => $"{BabyPath(babyId)}/bottle-limits";

    private static string FormulaPath(Guid babyId, Guid formulaId) => $"{BabyPath(babyId)}/formulas/{formulaId}";

    private HttpClient As(SeededBaby baby, BabyRole role) => factory.CreateClientFor(baby.SubjectOf(role));

    private static Task<HttpResponseMessage> PutJsonAsync(HttpClient client, string path, string json) =>
        client.PutAsync(path, new StringContent(json, Encoding.UTF8, "application/json"));

    private static (int?, int?) LimitsOf(JsonElement baby) =>
        (NullableInt(baby.GetProperty("formulaLimitMinutes")), NullableInt(baby.GetProperty("breastMilkLimitMinutes")));

    private static int? NullableInt(JsonElement value) => value.ValueKind == JsonValueKind.Null ? null : value.GetInt32();

    private static async Task<JsonElement> BabyAsync(HttpClient client, Guid babyId)
    {
        var listed = await (await client.GetAsync("/api/v1/babies")).ReadAsync<JsonElement>();
        return listed.EnumerateArray().Single(item => item.GetProperty("id").GetGuid() == babyId);
    }

    [Fact]
    public async Task Limits_StartAsDefault_AParentSetsThemAndEveryFamilyRoleReadsThem()
    {
        var baby = await factory.SeedBabyAsync(BabyRole.Parent, BabyRole.Caregiver, BabyRole.Viewer);

        var before = await BabyAsync(As(baby, BabyRole.Viewer), baby.BabyId);
        var saved = await As(baby, BabyRole.Parent).PutAsJsonAsync(LimitsPath(baby.BabyId), new { formulaLimitMinutes = 45, breastMilkLimitMinutes = 90 });

        Assert.Equal(((int?)null, (int?)null), LimitsOf(before));
        Assert.Equal(HttpStatusCode.OK, saved.StatusCode);
        Assert.Equal((45, 90), LimitsOf(await saved.ReadAsync<JsonElement>()));
        foreach (var role in new[] { BabyRole.Owner, BabyRole.Caregiver, BabyRole.Viewer })
        {
            Assert.Equal((45, 90), LimitsOf(await BabyAsync(As(baby, role), baby.BabyId)));
        }
    }

    [Fact]
    public async Task Limits_NullRestoresTheDefault()
    {
        var baby = await factory.SeedBabyAsync();
        var owner = As(baby, BabyRole.Owner);
        await owner.PutAsJsonAsync(LimitsPath(baby.BabyId), new { formulaLimitMinutes = 120, breastMilkLimitMinutes = 60 });

        var reset = await PutJsonAsync(owner, LimitsPath(baby.BabyId), """{"formulaLimitMinutes":null,"breastMilkLimitMinutes":60}""");

        Assert.Equal(((int?)null, 60), LimitsOf(await reset.ReadAsync<JsonElement>()));
    }

    [Theory]
    [InlineData("""{"formulaLimitMinutes":29}""", "formulaLimitMinutes")]
    [InlineData("""{"formulaLimitMinutes":241}""", "formulaLimitMinutes")]
    [InlineData("""{"formulaLimitMinutes":60,"breastMilkLimitMinutes":0}""", "breastMilkLimitMinutes")]
    [InlineData("""{"breastMilkLimitMinutes":-120}""", "breastMilkLimitMinutes")]
    public async Task Limits_OutOfBounds_Return400WithTheField(string json, string field)
    {
        var baby = await factory.SeedBabyAsync();

        var response = await PutJsonAsync(As(baby, BabyRole.Owner), LimitsPath(baby.BabyId), json);

        var problem = await response.AssertProblemAsync(HttpStatusCode.BadRequest, "validation_failed");
        Assert.Equal(field, problem.GetProperty("field").GetString());
    }

    [Theory]
    [InlineData(BabyRole.Caregiver)]
    [InlineData(BabyRole.Viewer)]
    public async Task Limits_AreRefusedToCaregiversAndViewers(BabyRole role)
    {
        var baby = await factory.SeedBabyAsync(role);

        var response = await As(baby, role).PutAsJsonAsync(LimitsPath(baby.BabyId), new { formulaLimitMinutes = 45 });

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Limits_ReachADoctorOnlyWithTheDailyLog(bool dailyLog)
    {
        var scopes = dailyLog ? DoctorScopeSet.Create([DoctorScope.DailyLog]) : DoctorScopeSet.Create([DoctorScope.Growth]);
        var baby = await factory.SeedBabyAsync(scopes, BabyRole.Doctor);
        await As(baby, BabyRole.Owner).PutAsJsonAsync(LimitsPath(baby.BabyId), new { formulaLimitMinutes = 45, breastMilkLimitMinutes = 90 });

        var seen = await (await As(baby, BabyRole.Doctor).GetAsync(BabyPath(baby.BabyId))).ReadAsync<JsonElement>();

        Assert.Equal(dailyLog ? (45, 90) : ((int?)null, (int?)null), LimitsOf(seen));
    }

    [Fact]
    public async Task FormulaLabel_IsStoredClearedByNullAndKeptByABodyWithoutIt()
    {
        var baby = await factory.SeedBabyAsync();
        var owner = As(baby, BabyRole.Owner);
        var id = Guid.NewGuid();
        var path = FormulaPath(baby.BabyId, id);

        var created = await PutJsonAsync(owner, path, """{"name":"Aptamil 2","labelLimitMinutes":60,"updatedAt":"2026-10-20T08:00:00Z"}""");
        // An app from before the label value sends the full formula without it: the stored value stays.
        var olderApp = await PutJsonAsync(owner, path, """{"name":"Aptamil 2 Pro","updatedAt":"2026-10-20T09:00:00Z"}""");
        var cleared = await PutJsonAsync(owner, path, """{"name":"Aptamil 2 Pro","labelLimitMinutes":null,"updatedAt":"2026-10-20T10:00:00Z"}""");

        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        Assert.Equal(60, (await created.ReadAsync<JsonElement>()).GetProperty("labelLimitMinutes").GetInt32());
        var kept = await olderApp.ReadAsync<JsonElement>();
        Assert.Equal(("Aptamil 2 Pro", 60), (kept.GetProperty("name").GetString(), kept.GetProperty("labelLimitMinutes").GetInt32()));
        Assert.Equal(JsonValueKind.Null, (await cleared.ReadAsync<JsonElement>()).GetProperty("labelLimitMinutes").ValueKind);
    }

    [Fact]
    public async Task FormulaLabel_ReplayWithoutItChangesNothing()
    {
        var baby = await factory.SeedBabyAsync();
        var owner = As(baby, BabyRole.Owner);
        var path = FormulaPath(baby.BabyId, Guid.NewGuid());
        var created = await (await PutJsonAsync(owner, path, """{"name":"Nan 1","labelLimitMinutes":90}""")).ReadAsync<JsonElement>();

        var replay = await (await PutJsonAsync(owner, path, """{"name":"Nan 1"}""")).ReadAsync<JsonElement>();

        Assert.Equal(created.GetProperty("updatedAt").GetDateTimeOffset(), replay.GetProperty("updatedAt").GetDateTimeOffset());
        Assert.Equal(90, replay.GetProperty("labelLimitMinutes").GetInt32());
    }

    [Theory]
    [InlineData(29)]
    [InlineData(241)]
    public async Task FormulaLabel_OutOfBounds_Returns400(int minutes)
    {
        var baby = await factory.SeedBabyAsync();

        var response = await PutJsonAsync(As(baby, BabyRole.Owner), FormulaPath(baby.BabyId, Guid.NewGuid()), $$"""{"name":"Nan","labelLimitMinutes":{{minutes}}}""");

        var problem = await response.AssertProblemAsync(HttpStatusCode.BadRequest, "validation_failed");
        Assert.Equal("labelLimitMinutes", problem.GetProperty("field").GetString());
    }
}
