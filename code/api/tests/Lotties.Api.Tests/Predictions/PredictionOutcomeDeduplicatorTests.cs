using Lotties.Api.Tests.Support;
using Lotties.Domain.Babies;
using Lotties.Infrastructure.Persistence.Entities;
using Lotties.Infrastructure.Predictions;
using Microsoft.EntityFrameworkCore;

namespace Lotties.Api.Tests.Predictions;

public sealed class PredictionOutcomeDeduplicatorTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private static readonly DateTimeOffset Anchor = new(2026, 11, 1, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task Apply_KeepsTheOldestPredictionOfEachAnchor_AndLeavesSingleRowsAndOtherBabiesAlone()
    {
        var babyId = await SeedBabyAsync();
        var otherBabyId = await SeedBabyAsync();
        var oldest = Row(babyId, "feeding", Anchor, predictedAt: Anchor.AddMinutes(1), expected: Anchor.AddHours(3), actual: Anchor.AddHours(4), verdict: "miss");
        var later = Row(babyId, "feeding", Anchor, predictedAt: Anchor.AddMinutes(30), expected: Anchor.AddHours(2), actual: Anchor.AddHours(4), verdict: "hit");
        var latest = Row(babyId, "feeding", Anchor, predictedAt: Anchor.AddMinutes(90), expected: Anchor.AddHours(3), actual: null, verdict: null);
        var sameAnchorOtherType = Row(babyId, "sleep", Anchor, predictedAt: Anchor.AddMinutes(50));
        var alone = Row(babyId, "feeding", Anchor.AddHours(5), predictedAt: Anchor.AddHours(5));
        var otherBabyA = Row(otherBabyId, "feeding", Anchor, predictedAt: Anchor.AddMinutes(2));
        var otherBabyB = Row(otherBabyId, "feeding", Anchor, predictedAt: Anchor.AddMinutes(1));
        await SeedAsync(oldest, later, latest, sameAnchorOtherType, alone, otherBabyA, otherBabyB);

        var result = await RunAsync(babyId, apply: true);

        Assert.Equal(new PredictionOutcomeDeduplication(5, 3, 1, 2, 1, 1, 1, 2), result);
        Assert.Equal(3, result.RowsKept);
        Assert.Equal(Sorted(oldest.Id, sameAnchorOtherType.Id, alone.Id), Sorted(await IdsAsync(babyId)));
        Assert.Equal(Sorted(otherBabyA.Id, otherBabyB.Id), Sorted(await IdsAsync(otherBabyId)));
        var kept = await factory.QueryAsync(context => context.PredictionOutcomes.AsNoTracking().SingleAsync(row => row.Id == oldest.Id));
        Assert.Equal((Anchor.AddHours(3), (DateTimeOffset?)Anchor.AddHours(4), "miss"), (kept.ExpectedNextStart, kept.ActualNextStart, kept.Verdict));
    }

    [Fact]
    public async Task Apply_SamePredictedAt_KeepsTheLowestId()
    {
        var babyId = await SeedBabyAsync();
        var high = Row(babyId, "diaper", Anchor, predictedAt: Anchor, id: new Guid("ffffffff-0000-0000-0000-000000000001"));
        var low = Row(babyId, "diaper", Anchor, predictedAt: Anchor, id: new Guid("00000000-ffff-ffff-ffff-ffffffffffff"));
        var middle = Row(babyId, "diaper", Anchor, predictedAt: Anchor, id: new Guid("0fffffff-0000-0000-0000-000000000000"));
        await SeedAsync(high, low, middle);

        var result = await RunAsync(babyId, apply: true);

        Assert.Equal((3, 1, 2, 2), (result.RowsSeen, result.Anchors, result.RowsToDelete, result.RowsDeleted));
        Assert.Equal([low.Id], await IdsAsync(babyId));
    }

    [Fact]
    public async Task DryRun_CountsTheSame_AndChangesNothing()
    {
        var babyId = await SeedBabyAsync();
        var rows = new[]
        {
            Row(babyId, "sleep", Anchor, predictedAt: Anchor.AddMinutes(1)),
            Row(babyId, "sleep", Anchor, predictedAt: Anchor.AddMinutes(2)),
            Row(babyId, "sleep", Anchor.AddHours(1), predictedAt: Anchor.AddHours(1)),
        };
        await SeedAsync(rows);

        var result = await RunAsync(babyId, apply: false);

        Assert.Equal(new PredictionOutcomeDeduplication(3, 2, 1, 1, 0, 0, 0, 0), result);
        Assert.Equal(Sorted(rows.Select(row => row.Id).ToList()), Sorted(await IdsAsync(babyId)));
    }

    [Fact]
    public async Task Apply_Twice_TheSecondRunFindsNothingToDelete()
    {
        var babyId = await SeedBabyAsync();
        await SeedAsync(
            Row(babyId, "feeding", Anchor, predictedAt: Anchor.AddMinutes(1)),
            Row(babyId, "feeding", Anchor, predictedAt: Anchor.AddMinutes(2)),
            Row(babyId, "feeding", Anchor, predictedAt: Anchor.AddMinutes(3)));
        var first = await RunAsync(babyId, apply: true);
        var afterFirst = await IdsAsync(babyId);

        var second = await RunAsync(babyId, apply: true);

        Assert.Equal((2, 2), (first.RowsToDelete, first.RowsDeleted));
        Assert.Equal(new PredictionOutcomeDeduplication(1, 1, 0, 0, 0, 0, 0, 0), second);
        Assert.Equal(afterFirst, await IdsAsync(babyId));
    }

    private Task<PredictionOutcomeDeduplication> RunAsync(Guid babyId, bool apply) =>
        factory.QueryAsync(context => new PredictionOutcomeDeduplicator(context).RunAsync(babyId, apply));

    private async Task<Guid> SeedBabyAsync() => (await factory.SeedBabyAsync(BabyRole.Parent)).BabyId;

    private Task SeedAsync(params PredictionOutcomeEntity[] rows) =>
        factory.SeedAsync(context =>
        {
            context.PredictionOutcomes.AddRange(rows);
            return Task.CompletedTask;
        });

    private Task<List<Guid>> IdsAsync(Guid babyId) =>
        factory.QueryAsync(context => context.PredictionOutcomes.AsNoTracking().Where(row => row.BabyId == babyId).Select(row => row.Id).ToListAsync());

    private static List<Guid> Sorted(params Guid[] ids) => [.. ids.Order()];

    private static List<Guid> Sorted(List<Guid> ids) => [.. ids.Order()];

    private static PredictionOutcomeEntity Row(
        Guid babyId, string typeKey, DateTimeOffset anchorAt, DateTimeOffset predictedAt,
        DateTimeOffset? expected = null, DateTimeOffset? actual = null, string? verdict = null, Guid? id = null) => new()
        {
            Id = id ?? Guid.NewGuid(),
            BabyId = babyId,
            TypeKey = typeKey,
            AnchorAt = anchorAt,
            PredictedAt = predictedAt,
            ExpectedNextStart = expected ?? anchorAt.AddHours(3),
            ActualNextStart = actual,
            Resolved = actual is not null,
            Verdict = verdict,
            EngineVersion = "heuristic-test",
            SampleCount = 8,
        };
}
