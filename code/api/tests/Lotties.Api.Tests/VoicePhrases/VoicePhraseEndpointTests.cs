using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Lotties.Api.Tests.Board;
using Lotties.Api.Tests.Support;
using Lotties.Domain.VoicePhrases;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;

namespace Lotties.Api.Tests.VoicePhrases;

/// <summary>
/// The voice phrases routes (docs/design/53-voice-synonym-catalog.md sections 3.2 to 3.5): the document every phone reads
/// (version 0 while off or before any publish, ETag and 304), the admin role, the draft, the server's checks, publish
/// (409 on a stale draft), republish (version 0 always allowed), reset and the change log. The host has
/// <c>VoicePhrases:Enabled</c> on (<see cref="ApiFactory"/>); every test starts from an empty current version and draft.
/// </summary>
public sealed class VoicePhraseEndpointTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private const string Path = VoicePhraseTestKit.Path;
    private const string AdminPath = VoicePhraseTestKit.AdminPath;

    [Fact]
    public async Task Document_BeforeAnyPublish_IsTheEmptyVersion0_WithItsETagCacheControlAnd304()
    {
        using var fresh = new ApiFactory();
        var user = fresh.CreateClientFor(TestUsers.NewSubject());

        var response = await user.GetAsync($"{Path}?schema=1");
        var document = await response.ReadAsync<JsonElement>();
        var etag = response.Headers.ETag!.Tag;
        using var revalidate = new HttpRequestMessage(HttpMethod.Get, Path);
        revalidate.Headers.TryAddWithoutValidation("If-None-Match", etag);
        var notModified = await user.SendAsync(revalidate);
        var anonymous = await fresh.CreateClient().GetAsync(Path);

        Assert.Equal("""{"format":"lotties-voice-phrases","schema":1,"version":0,"publishedAt":null,"languages":{}}""", document.GetRawText());
        Assert.Matches("^\"voicephrases-0-[0-9a-f]{8}\"$", etag);
        Assert.Equal((true, TimeSpan.FromHours(1)), (response.Headers.CacheControl!.Private, response.Headers.CacheControl.MaxAge));
        Assert.Equal(HttpStatusCode.NotModified, notModified.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
    }

    [Fact]
    public async Task Disabled_TheDocumentIsVersion0_AndEveryAdminRouteIs404EvenForAnAdmin()
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));
        await VoicePhraseTestKit.PublishAsync(admin);
        using var disabled = factory.WithWebHostBuilder(builder => builder.UseSetting("VoicePhrases:Enabled", "false"));
        var offAdmin = disabled.CreateClient();
        offAdmin.DefaultRequestHeaders.Add(TestAuthHandler.SubjectHeader, TestUsers.NewSubject());
        offAdmin.DefaultRequestHeaders.Add(TestAuthHandler.RealmRolesHeader, VoicePhraseTestKit.AdminRole);

        var document = await (await offAdmin.GetAsync(Path)).ReadAsync<JsonElement>();
        var statuses = new[]
        {
            (await offAdmin.GetAsync($"{AdminPath}/me")).StatusCode,
            (await offAdmin.GetAsync($"{AdminPath}/entries")).StatusCode,
            (await offAdmin.PostAsJsonAsync($"{AdminPath}/versions/0/republish", new { })).StatusCode,
            (await disabled.CreateClient().GetAsync($"{AdminPath}/me")).StatusCode,
        };

        Assert.Equal(0, document.GetProperty("version").GetInt32());
        Assert.All(statuses, status => Assert.Equal(HttpStatusCode.NotFound, status));
    }

    [Fact]
    public async Task Document_AnotherSchema_Is400WithTheSupportedSchemas()
    {
        var response = await factory.CreateClientFor(TestUsers.NewSubject()).GetAsync($"{Path}?schema=2");

        var problem = await response.AssertProblemAsync(HttpStatusCode.BadRequest, "voice_phrase_schema_unsupported");
        Assert.Equal([1], problem.GetProperty("supportedSchemas").EnumerateArray().Select(schema => schema.GetInt32()));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("lotties-board-admin")]
    [InlineData("LOTTIES-VOICE-ADMIN")]
    [InlineData("lotties-voice-admins,realm-admin")]
    public async Task AdminRoutes_WithoutTheVoiceAdminRole_Are403(string? roles)
    {
        var response = await factory.BoardUser(roles).GetAsync($"{AdminPath}/me");

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task Me_ForAnAdmin_GivesHerNameAndTheCurrentVersion()
    {
        var admin = factory.VoiceAdmin(name: "Ana Admin");
        await VoicePhraseTestKit.CleanSlateAsync(admin);

        var me = await (await admin.GetAsync($"{AdminPath}/me")).ReadAsync<JsonElement>();
        var versions = await (await admin.GetAsync($"{AdminPath}/versions")).ReadAsync<JsonElement>();

        Assert.Equal("Ana Admin", me.GetProperty("name").GetString());
        Assert.Equal(versions[0].GetProperty("version").GetInt32(), me.GetProperty("currentVersion").GetInt32());
    }

    [Fact]
    public async Task Draft_AddChangeRemove_WithETagsStatesAndTheChangeLog()
    {
        var admin = factory.VoiceAdmin(name: "Draft Admin");
        await VoicePhraseTestKit.CleanSlateAsync(admin);

        var created = await admin.PostAsJsonAsync($"{AdminPath}/entries", VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));
        var entry = await created.ReadAsync<JsonElement>();
        var id = entry.GetProperty("id").GetGuid();
        var draft = await VoicePhraseTestKit.DraftAsync(admin);
        var changed = await SendAsync(admin, HttpMethod.Put, $"{AdminPath}/entries/{id}", "\"1\"", VoicePhraseTestKit.Entry("fralda de cocô", "diaper", ("diaper", "dirty")));
        var stale = await SendAsync(admin, HttpMethod.Put, $"{AdminPath}/entries/{id}", "\"1\"", VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));
        var removed = await SendAsync(admin, HttpMethod.Delete, $"{AdminPath}/entries/{id}", "\"2\"", null);
        var after = await VoicePhraseTestKit.DraftAsync(admin);
        var changes = await (await admin.GetAsync($"{AdminPath}/changes?limit=3")).ReadAsync<JsonElement>();

        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        Assert.Equal("\"1\"", created.Headers.ETag!.Tag);
        Assert.Equal(("new", 1, "pt-BR"), (entry.GetProperty("state").GetString(), entry.GetProperty("version").GetInt32(), entry.GetProperty("language").GetString()));
        Assert.Equal("dirty", entry.GetProperty("slots").GetProperty("diaper").GetString());
        Assert.Equal(id, Assert.Single(draft.GetProperty("entries").EnumerateArray()).GetProperty("id").GetGuid());
        Assert.Matches("^[0-9a-f]{64}$", draft.GetProperty("draftSha256").GetString()!);
        Assert.Empty(draft.GetProperty("removed").EnumerateArray());
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        Assert.Equal("\"2\"", changed.Headers.ETag!.Tag);
        var mismatch = await stale.AssertProblemAsync(HttpStatusCode.Conflict, "voice_phrase_entry_version_mismatch");
        Assert.Equal(2, mismatch.GetProperty("currentVersion").GetInt32());
        Assert.Equal(HttpStatusCode.NoContent, removed.StatusCode);
        Assert.Empty(after.GetProperty("entries").EnumerateArray());
        Assert.NotEqual(draft.GetProperty("draftSha256").GetString(), after.GetProperty("draftSha256").GetString());
        Assert.Equal(["remove", "edit", "add"], changes.EnumerateArray().Select(change => change.GetProperty("action").GetString()));
        Assert.All(changes.EnumerateArray(), change => Assert.Equal(("Draft Admin", id), (change.GetProperty("actor").GetString(), change.GetProperty("entryId").GetGuid())));
        Assert.Equal("fralda de caca", changes[1].GetProperty("before").GetProperty("phrase").GetString());
        Assert.Equal("fralda de cocô", changes[1].GetProperty("after").GetProperty("phrase").GetString());
    }

    [Theory]
    [InlineData("nanou acetaminofeno", "sleep_start", "locked_medicine")]
    [InlineData("nanou jamais", "sleep_start", "locked_negation")]
    [InlineData("nanou apaga", "sleep_start", "locked_delete")]
    [InlineData("nanou desfaca", "sleep_start", "locked_undo")]
    [InlineData("ela ficou acordada", "sleep_start", "corpus")]
    [InlineData("quando foi a última mamá", "sleep_start", "locked_question")]
    [InlineData("Nanou", "sleep_start", "phrase_form")]
    [InlineData("nanou", "undo", "intent")]
    [InlineData("nanou", "log_medication", "intent")]
    [InlineData("esquece isso", "sleep_end", "locked_undo")]
    [InlineData("foi engano", "nursing_stop", "locked_undo")]
    [InlineData("a mãe dormiu", "sleep_start", "locked_person")]
    public async Task Add_AnEntryTheChecksRefuse_Is422WithTheProblem(string phrase, string intent, string expected)
    {
        var admin = factory.VoiceAdmin();

        var response = await admin.PostAsJsonAsync($"{AdminPath}/entries", VoicePhraseTestKit.Entry(phrase, intent));

        var problem = await response.AssertProblemAsync(HttpStatusCode.UnprocessableEntity, "voice_phrase_invalid");
        Assert.Equal(expected, problem.GetProperty("problem").GetString());
    }

    [Theory]
    [InlineData("pt-BR", "mamá de {amount} colheres", null, "locked_measure")]
    [InlineData("en", "baba of {amount} cups", null, "locked_measure")]
    [InlineData("en", "formula {amount} scoops", "formula", "locked_measure")]
    [InlineData("pt-BR", "mamá de {amount} de fórmula", "formula", null)]
    public async Task Add_ABottlePhrase_RefusesAMeasureTheBottleDoesNotRead(string language, string phrase, string? content, string? expected)
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);

        var response = await admin.PostAsJsonAsync($"{AdminPath}/entries", VoicePhraseTestKit.EntryIn(language, phrase, "bottle", [("content", content)]));

        if (expected is null)
        {
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            return;
        }

        var problem = await response.AssertProblemAsync(HttpStatusCode.UnprocessableEntity, "voice_phrase_invalid");
        Assert.Equal(expected, problem.GetProperty("problem").GetString());
    }

    [Fact]
    public async Task Publish_TwoHundredAccentedPortugueseEntries_FitsTheDocumentLimit_WithTheLettersUnescaped()
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        const string Accented = "ççççççççççç ãããããããããã õõõõõõõõõõ éééééééééé áááááááááá";
        for (var index = 0; index < 200; index++)
        {
            var code = $"z{(char)('a' + (index / 26))}{(char)('a' + (index % 26))}";
            await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry($"{code} {Accented}", "sleep_start"));
        }

        var check = await (await admin.PostAsJsonAsync($"{AdminPath}/check", new { })).ReadAsync<JsonElement>();
        var version = await VoicePhraseTestKit.PublishAsync(admin);
        var served = await factory.CreateClientFor(TestUsers.NewSubject()).GetAsync(Path);
        var bytes = await served.Content.ReadAsByteArrayAsync();
        var text = System.Text.Encoding.UTF8.GetString(bytes);

        Assert.True(check.GetProperty("ok").GetBoolean());
        Assert.InRange(check.GetProperty("documentBytes").GetInt32(), 40_000, 65_536);
        Assert.Equal(version, JsonDocument.Parse(bytes).RootElement.GetProperty("version").GetInt32());
        Assert.Contains($"\"zaa {Accented}\"", text, StringComparison.Ordinal);
        Assert.DoesNotContain("\\u00", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Add_TheSamePhraseKeyTwice_IsADuplicateOfTheFirst_AndANewEntryIsNeverTrusted()
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        var first = await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));

        var sameKey = await admin.PostAsJsonAsync($"{AdminPath}/entries", VoicePhraseTestKit.Entry("fralda de cacá", "diaper", ("diaper", "wet")));
        var trusted = await admin.PostAsJsonAsync($"{AdminPath}/entries", VoicePhraseTestKit.EntryIn("en", "stinky diaper", "diaper", [("diaper", "dirty")], trusted: true));
        var otherLanguage = await admin.PostAsJsonAsync($"{AdminPath}/entries", VoicePhraseTestKit.EntryIn("en", "stinky diaper", "diaper", [("diaper", "dirty")]));
        var missing = await admin.PostAsJsonAsync($"{AdminPath}/entries", new { language = "pt-BR", intent = "diaper" });

        var duplicate = await sameKey.AssertProblemAsync(HttpStatusCode.UnprocessableEntity, "voice_phrase_invalid");
        Assert.Equal(("duplicate", first), (duplicate.GetProperty("problem").GetString(), duplicate.GetProperty("conflictsWith").GetGuid()));
        Assert.Equal("not_published", (await trusted.AssertProblemAsync(HttpStatusCode.UnprocessableEntity, "voice_phrase_invalid")).GetProperty("problem").GetString());
        Assert.Equal(HttpStatusCode.Created, otherLanguage.StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
    }

    [Fact]
    public async Task Publish_WritesTheNextVersion_ServedWithItsETagAnd304_AndRecordsTheGateReport()
    {
        var admin = factory.VoiceAdmin(name: "Publisher");
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        var caca = await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));
        var mama = await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("mamá de {amount}", "bottle", ("content", null)));
        var stinky = await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.EntryIn("en", "stinky diaper", "diaper", [("diaper", "dirty")]));
        var check = await (await admin.PostAsJsonAsync($"{AdminPath}/check", new { })).ReadAsync<JsonElement>();

        var response = await admin.PostAsJsonAsync($"{AdminPath}/publish", new
        {
            draftSha256 = check.GetProperty("draftSha256").GetString(),
            browserCheck = new { bundle = "wake-core-abc123", ok = true, warnings = new[] { "word missing from the model: caca" } },
        });
        var published = await response.ReadAsync<JsonElement>();
        var version = published.GetProperty("version").GetInt32();
        var user = factory.CreateClientFor(TestUsers.NewSubject());
        var served = await user.GetAsync(Path);
        var document = await served.ReadAsync<JsonElement>();
        using var revalidate = new HttpRequestMessage(HttpMethod.Get, Path);
        revalidate.Headers.TryAddWithoutValidation("If-None-Match", served.Headers.ETag!.Tag);
        var notModified = await user.SendAsync(revalidate);
        var detail = await (await admin.GetAsync($"{AdminPath}/versions/{version}")).ReadAsync<JsonElement>();
        var draft = await VoicePhraseTestKit.DraftAsync(admin);

        Assert.True(check.GetProperty("ok").GetBoolean());
        Assert.Equal(3, check.GetProperty("entryCount").GetInt32());
        Assert.Empty(check.GetProperty("problems").EnumerateArray());
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(("Publisher", 3), (published.GetProperty("publishedBy").GetString(), published.GetProperty("entryCount").GetInt32()));
        Assert.Equal(published.GetProperty("etag").GetString(), served.Headers.ETag.Tag);
        Assert.StartsWith($"\"voicephrases-{version}-", served.Headers.ETag.Tag, StringComparison.Ordinal);
        Assert.Equal(HttpStatusCode.NotModified, notModified.StatusCode);
        Assert.Equal(version, document.GetProperty("version").GetInt32());
        Assert.Matches(@"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$", document.GetProperty("publishedAt").GetString()!);
        var portuguese = document.GetProperty("languages").GetProperty("pt-BR").EnumerateArray().ToArray();
        Assert.Equal([mama, caca], portuguese.Select(entry => entry.GetProperty("id").GetGuid()));
        Assert.Equal(JsonValueKind.Null, portuguese[0].GetProperty("slots").GetProperty("content").ValueKind);
        Assert.False(portuguese[0].GetProperty("trusted").GetBoolean());
        Assert.Equal(stinky, Assert.Single(document.GetProperty("languages").GetProperty("en").EnumerateArray()).GetProperty("id").GetGuid());
        Assert.Matches("^[0-9a-f]{64}$", detail.GetProperty("checks").GetProperty("server").GetProperty("rulesSha256").GetString()!);
        Assert.Equal("wake-core-abc123", detail.GetProperty("checks").GetProperty("browser").GetProperty("bundle").GetString());
        Assert.Equal(version, detail.GetProperty("document").GetProperty("version").GetInt32());
        Assert.All(draft.GetProperty("entries").EnumerateArray(), entry => Assert.Equal("published", entry.GetProperty("state").GetString()));
    }

    [Fact]
    public async Task Publish_WithAStaleDraftHash_Is409AndPublishesNothing()
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));
        var check = await (await admin.PostAsJsonAsync($"{AdminPath}/check", new { })).ReadAsync<JsonElement>();
        await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("cadê a caca", "ask_last_diaper", ("diaper", null)));
        var versionsBefore = await factory.QueryAsync(context => context.VoicePhraseVersions.CountAsync());

        var response = await admin.PostAsJsonAsync($"{AdminPath}/publish", new { draftSha256 = check.GetProperty("draftSha256").GetString() });

        var problem = await response.AssertProblemAsync(HttpStatusCode.Conflict, "voice_phrase_draft_changed");
        Assert.Equal((await VoicePhraseTestKit.DraftAsync(admin)).GetProperty("draftSha256").GetString(), problem.GetProperty("draftSha256").GetString());
        Assert.Equal(versionsBefore, await factory.QueryAsync(context => context.VoicePhraseVersions.CountAsync()));
    }

    [Fact]
    public async Task Trust_OnlyAnEntryPublishedAsItIs_AndATrustedEntryThatLeftTheCurrentVersionBlocksPublish()
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        var id = await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));
        var trustedEntry = VoicePhraseTestKit.EntryIn("pt-BR", "fralda de caca", "diaper", [("diaper", "dirty")], trusted: true);

        var beforePublish = await admin.PutAsJsonAsync($"{AdminPath}/entries/{id}", trustedEntry);
        await VoicePhraseTestKit.PublishAsync(admin);
        var trusted = await (await admin.PutAsJsonAsync($"{AdminPath}/entries/{id}", trustedEntry)).ReadAsync<JsonElement>();
        var editedWhileTrusted = await admin.PutAsJsonAsync($"{AdminPath}/entries/{id}", VoicePhraseTestKit.EntryIn("pt-BR", "fralda de cocô", "diaper", [("diaper", "dirty")], trusted: true));
        await (await admin.PostAsJsonAsync($"{AdminPath}/versions/0/republish", new { })).ReadAsync<JsonElement>();
        var check = await (await admin.PostAsJsonAsync($"{AdminPath}/check", new { })).ReadAsync<JsonElement>();
        var publish = await admin.PostAsJsonAsync($"{AdminPath}/publish", new { draftSha256 = check.GetProperty("draftSha256").GetString() });
        var changes = await (await admin.GetAsync($"{AdminPath}/changes?limit=5")).ReadAsync<JsonElement>();

        Assert.Equal("not_published", (await beforePublish.AssertProblemAsync(HttpStatusCode.UnprocessableEntity, "voice_phrase_invalid")).GetProperty("problem").GetString());
        Assert.True(trusted.GetProperty("trusted").GetBoolean());
        Assert.Equal("changed", trusted.GetProperty("state").GetString());
        Assert.Equal("not_published", (await editedWhileTrusted.AssertProblemAsync(HttpStatusCode.UnprocessableEntity, "voice_phrase_invalid")).GetProperty("problem").GetString());
        Assert.False(check.GetProperty("ok").GetBoolean());
        var problem = Assert.Single(check.GetProperty("problems").EnumerateArray());
        Assert.Equal((id, "not_published"), (problem.GetProperty("entryId").GetGuid(), problem.GetProperty("problem").GetString()));
        var failed = await publish.AssertProblemAsync(HttpStatusCode.UnprocessableEntity, "voice_phrase_check_failed");
        Assert.Equal("not_published", Assert.Single(failed.GetProperty("problems").EnumerateArray()).GetProperty("problem").GetString());
        Assert.Contains("trust", changes.EnumerateArray().Select(change => change.GetProperty("action").GetString()));
    }

    [Fact]
    public async Task Republish_AnOlderVersionBecomesTheNextVersion_AndVersion0TurnsEveryPhraseOff()
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        var first = await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));
        var withOne = await VoicePhraseTestKit.PublishAsync(admin);
        await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("cadê a caca", "ask_last_diaper", ("diaper", null)));
        await VoicePhraseTestKit.PublishAsync(admin);

        var rollback = await (await admin.PostAsJsonAsync($"{AdminPath}/versions/{withOne}/republish", new { })).ReadAsync<JsonElement>();
        var afterRollback = await (await factory.CreateClientFor(TestUsers.NewSubject()).GetAsync(Path)).ReadAsync<JsonElement>();
        var off = await (await admin.PostAsJsonAsync($"{AdminPath}/versions/0/republish", new { })).ReadAsync<JsonElement>();
        var afterOff = await (await factory.CreateClientFor(TestUsers.NewSubject()).GetAsync(Path)).ReadAsync<JsonElement>();
        var unknown = await admin.PostAsJsonAsync($"{AdminPath}/versions/{off.GetProperty("version").GetInt32() + 5}/republish", new { });
        var changes = await (await admin.GetAsync($"{AdminPath}/changes?limit=1")).ReadAsync<JsonElement>();

        Assert.Equal((withOne + 2, withOne), (rollback.GetProperty("version").GetInt32(), rollback.GetProperty("republishedFrom").GetInt32()));
        Assert.Equal(first, Assert.Single(afterRollback.GetProperty("languages").GetProperty("pt-BR").EnumerateArray()).GetProperty("id").GetGuid());
        Assert.Equal((withOne + 3, 0, 0), (off.GetProperty("version").GetInt32(), off.GetProperty("republishedFrom").GetInt32(), off.GetProperty("entryCount").GetInt32()));
        Assert.Equal(withOne + 3, afterOff.GetProperty("version").GetInt32());
        Assert.All(afterOff.GetProperty("languages").EnumerateObject(), language => Assert.Empty(language.Value.EnumerateArray()));
        await unknown.AssertProblemAsync(HttpStatusCode.NotFound, "voice_phrase_version_not_found");
        Assert.Equal(("republish", withOne + 3), (changes[0].GetProperty("action").GetString(), changes[0].GetProperty("version").GetInt32()));
    }

    [Fact]
    public async Task Republish_ChecksTheOldDocumentAgainWithTodaysChecks()
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        var next = await factory.QueryAsync(async context => await context.VoicePhraseVersions.MaxAsync(row => row.Version) + 1);
        var document = $$$"""{"format":"lotties-voice-phrases","schema":1,"version":{{{next}}},"publishedAt":null,"languages":{"pt-BR":[{"id":"{{{Guid.NewGuid()}}}","phrase":"nanou acetaminofeno","intent":"sleep_start","slots":{},"trusted":false}]}}""";
        await factory.SeedAsync(context =>
        {
            context.VoicePhraseVersions.Add(VoicePhraseVersion.Publish(next, document, new string('a', VoicePhraseVersion.Sha256Length), 1, VoicePhrasePublishChecks.None, null, null, DateTimeOffset.UtcNow));
            return Task.CompletedTask;
        });

        var response = await admin.PostAsJsonAsync($"{AdminPath}/versions/{next}/republish", new { });

        var problem = await response.AssertProblemAsync(HttpStatusCode.UnprocessableEntity, "voice_phrase_check_failed");
        Assert.Equal("locked_medicine", Assert.Single(problem.GetProperty("problems").EnumerateArray()).GetProperty("problem").GetString());
        Assert.Equal(next, await factory.QueryAsync(context => context.VoicePhraseVersions.MaxAsync(row => row.Version)));
        await VoicePhraseTestKit.CleanSlateAsync(admin);
    }

    [Fact]
    public async Task ResetDraft_ReturnsTheDraftToTheCurrentVersion()
    {
        var admin = factory.VoiceAdmin();
        await VoicePhraseTestKit.CleanSlateAsync(admin);
        var kept = await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("fralda de caca", "diaper", ("diaper", "dirty")));
        await VoicePhraseTestKit.PublishAsync(admin);
        await VoicePhraseTestKit.AddAsync(admin, VoicePhraseTestKit.Entry("cadê a caca", "ask_last_diaper", ("diaper", null)));
        await admin.DeleteAsync($"{AdminPath}/entries/{kept}");
        var changed = await VoicePhraseTestKit.DraftAsync(admin);

        var reset = await (await admin.PostAsJsonAsync($"{AdminPath}/draft/reset", new { })).ReadAsync<JsonElement>();
        var changes = await (await admin.GetAsync($"{AdminPath}/changes?limit=1")).ReadAsync<JsonElement>();

        Assert.Equal(kept, Assert.Single(changed.GetProperty("removed").EnumerateArray()).GetProperty("id").GetGuid());
        Assert.Equal("new", Assert.Single(changed.GetProperty("entries").EnumerateArray()).GetProperty("state").GetString());
        var entry = Assert.Single(reset.GetProperty("entries").EnumerateArray());
        Assert.Equal((kept, "published"), (entry.GetProperty("id").GetGuid(), entry.GetProperty("state").GetString()));
        Assert.Empty(reset.GetProperty("removed").EnumerateArray());
        Assert.Equal("reset_draft", changes[0].GetProperty("action").GetString());
        Assert.Equal((1, 1), (changes[0].GetProperty("before").GetProperty("entryCount").GetInt32(), changes[0].GetProperty("after").GetProperty("entryCount").GetInt32()));
    }

    [Theory]
    [InlineData("limit=0")]
    [InlineData("limit=201")]
    public async Task Changes_OutsideTheLimit_Is400(string query)
    {
        var response = await factory.VoiceAdmin().GetAsync($"{AdminPath}/changes?{query}");

        await response.AssertProblemAsync(HttpStatusCode.BadRequest, "validation_failed");
    }

    private static Task<HttpResponseMessage> SendAsync(HttpClient client, HttpMethod method, string path, string ifMatch, object? body)
    {
        var request = new HttpRequestMessage(method, path);
        request.Headers.TryAddWithoutValidation("If-Match", ifMatch);
        if (body is not null)
        {
            request.Content = JsonContent.Create(body);
        }

        return client.SendAsync(request);
    }
}
