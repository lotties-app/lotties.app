using Lotties.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Lotties.Infrastructure.Predictions;

/// <summary>What a deduplication run saw and did (or would do): counts only, never a row.</summary>
/// <param name="RowsSeen">Outcome rows in scope.</param>
/// <param name="Anchors">Distinct (baby, event type, anchor) among them: the rows kept.</param>
/// <param name="DuplicatedAnchors">Anchors that hold more than one row.</param>
/// <param name="RowsToDelete">Rows beyond the kept one of each anchor.</param>
/// <param name="DifferByExpectedStart">Duplicated anchors whose rows do not all predict the same start.</param>
/// <param name="DifferByActualStart">Duplicated anchors whose rows do not all hold the same actual start.</param>
/// <param name="DifferByVerdict">Duplicated anchors whose rows do not all hold the same verdict.</param>
/// <param name="RowsDeleted">Rows removed: 0 on a dry run.</param>
public sealed record PredictionOutcomeDeduplication(
    int RowsSeen,
    int Anchors,
    int DuplicatedAnchors,
    int RowsToDelete,
    int DifferByExpectedStart,
    int DifferByActualStart,
    int DifferByVerdict,
    int RowsDeleted)
{
    public int RowsKept => RowsSeen - RowsToDelete;
}

/// <summary>
/// Removes the duplicate prediction outcomes an early backfill wrote (docs/design/54-prediction-verdicts.md section 9): the
/// table should hold one row per baby, event type and anchor, and the backfill wrote one per replay point. Of each anchor it
/// keeps the row with the oldest <c>predicted_at</c> (the estimate that stood when the anchor appeared), the lowest id
/// breaking a tie, and deletes the others. A row that is alone on its anchor is never touched. Admin tool only
/// (<c>Lotties.PredictionBackfill --dedupe</c>); it works on the built-in database, not on a family's own store.
/// </summary>
public sealed class PredictionOutcomeDeduplicator(LottiesDbContext context)
{
    private const int DeleteBatch = 500;

    /// <summary>
    /// Counts the duplicates of <paramref name="babyId"/> (every baby when null) and, when <paramref name="apply"/> is true,
    /// deletes them in one transaction that rolls back unless exactly the counted rows went.
    /// </summary>
    public async Task<PredictionOutcomeDeduplication> RunAsync(Guid? babyId, bool apply, CancellationToken cancellationToken = default)
    {
        if (!apply)
        {
            return (await PlanAsync(babyId, cancellationToken)).Summary;
        }

        await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
        var (summary, extras) = await PlanAsync(babyId, cancellationToken);
        var deleted = 0;
        foreach (var batch in extras.Chunk(DeleteBatch))
        {
            deleted += await context.PredictionOutcomes.Where(row => batch.Contains(row.Id)).ExecuteDeleteAsync(cancellationToken);
        }

        var left = await Scope(babyId).CountAsync(cancellationToken);
        if (deleted != summary.RowsToDelete || left != summary.RowsKept)
        {
            await transaction.RollbackAsync(cancellationToken);
            throw new InvalidOperationException(
                $"Deduplication rolled back: {deleted} rows deleted and {left} left, expected {summary.RowsToDelete} and {summary.RowsKept}.");
        }

        await transaction.CommitAsync(cancellationToken);
        return summary with { RowsDeleted = deleted };
    }

    private IQueryable<Persistence.Entities.PredictionOutcomeEntity> Scope(Guid? babyId) =>
        babyId is { } id ? context.PredictionOutcomes.Where(row => row.BabyId == id) : context.PredictionOutcomes;

    private async Task<(PredictionOutcomeDeduplication Summary, List<Guid> Extras)> PlanAsync(Guid? babyId, CancellationToken cancellationToken)
    {
        // Grouped in memory: the rule orders instants and ids the same way on every provider (a few tens of thousands of rows).
        var rows = await Scope(babyId).AsNoTracking()
            .Select(row => new Row(row.Id, row.BabyId, row.TypeKey, row.AnchorAt, row.PredictedAt, row.ExpectedNextStart, row.ActualNextStart, row.Verdict))
            .ToListAsync(cancellationToken);
        var extras = new List<Guid>();
        int anchors = 0, duplicated = 0, byExpected = 0, byActual = 0, byVerdict = 0;
        foreach (var group in rows.GroupBy(row => (row.BabyId, row.TypeKey, row.AnchorAt.UtcTicks)))
        {
            anchors++;
            var ordered = Ordered(group);
            if (ordered.Count == 1)
            {
                continue;
            }

            duplicated++;
            extras.AddRange(ordered.Skip(1).Select(row => row.Id));
            byExpected += ordered.Select(row => row.ExpectedNextStart.UtcTicks).Distinct().Count() > 1 ? 1 : 0;
            byActual += ordered.Select(row => row.ActualNextStart?.UtcTicks).Distinct().Count() > 1 ? 1 : 0;
            byVerdict += ordered.Select(row => row.Verdict).Distinct().Count() > 1 ? 1 : 0;
        }

        return (new PredictionOutcomeDeduplication(rows.Count, anchors, duplicated, extras.Count, byExpected, byActual, byVerdict, RowsDeleted: 0), extras);
    }

    /// <summary>The rows of one anchor, the one to keep first: oldest prediction, then lowest id (as its text orders).</summary>
    private static List<Row> Ordered(IEnumerable<Row> rows) =>
        [.. rows.OrderBy(row => row.PredictedAt.UtcTicks).ThenBy(row => row.Id.ToString("N"), StringComparer.Ordinal)];

    private sealed record Row(
        Guid Id, Guid BabyId, string TypeKey, DateTimeOffset AnchorAt, DateTimeOffset PredictedAt,
        DateTimeOffset ExpectedNextStart, DateTimeOffset? ActualNextStart, string? Verdict);
}
