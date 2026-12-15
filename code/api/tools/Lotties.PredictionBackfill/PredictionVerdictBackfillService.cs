using Lotties.Domain.EventTypes;
using Lotties.Domain.Predictions;
using Lotties.Infrastructure.Persistence;
using Lotties.Infrastructure.Persistence.Entities;
using Microsoft.EntityFrameworkCore;

namespace Lotties.PredictionBackfill;

/// <summary>
/// The <c>--judge</c> mode: gives every resolved outcome that has no verdict its predicted window, signed window error and
/// verdict (<see cref="PredictionVerdicts"/>), in one transaction, and prints the counts per event type. It creates and
/// deletes nothing and leaves rows that already have a verdict alone.
/// <list type="bullet">
/// <item>A row recorded before windows were stored gets its window by replaying the engine at each entry of the baby; a replayed
/// window is used only when its expected next start equals the stored one (within <see cref="ExpectedMatchTolerance"/>),
/// otherwise the row stays unjudged (<c>no_window</c> in the counts).</item>
/// <item>A sleep outcome resolved by a wake-up or night-waking entry (not the start of a sleep) is <c>not_scored</c>.</item>
/// <item>A feeding row also gets the bottle amount range predicted with it and, when the resolving feed is a finished bottle,
/// the drunk amount, its signed error and the amount verdict.</item>
/// <item>A person's answer has no window error: the 24 h sentinel of "not accurate" is a miss, an actual start equal to the
/// expected one ("accurate") is a hit.</item>
/// </list>
/// </summary>
internal sealed class PredictionVerdictBackfillService(LottiesDbContext context, TextWriter output)
{
    private static readonly TimeSpan FeedbackSentinel = TimeSpan.FromHours(24);
    private static readonly TimeSpan ExpectedMatchTolerance = TimeSpan.FromSeconds(1);
    private static readonly Dictionary<long, double> NoAmounts = [];

    public async Task<int> RunAsync(BackfillArguments arguments, CancellationToken cancellationToken)
    {
        var query = context.PredictionOutcomes.Where(row => row.ActualNextStart != null);
        if (arguments.BabyId is { } babyId)
        {
            query = query.Where(row => row.BabyId == babyId);
        }

        // Before the migration the verdict columns do not exist: a preview reads only the older ones (every row is unjudged).
        var rows = arguments.BeforeMigration
            ? await query.AsNoTracking()
                .Select(row => new PredictionOutcomeEntity
                {
                    Id = row.Id,
                    BabyId = row.BabyId,
                    TypeKey = row.TypeKey,
                    AnchorAt = row.AnchorAt,
                    ExpectedNextStart = row.ExpectedNextStart,
                    ActualNextStart = row.ActualNextStart,
                })
                .ToListAsync(cancellationToken)
            : await query.Where(row => row.Verdict == null).ToListAsync(cancellationToken);
        var counts = new SortedDictionary<(string TypeKey, string Verdict), int>();
        var amountCounts = new SortedDictionary<string, int>();
        foreach (var babyRows in rows.GroupBy(row => row.BabyId))
        {
            var baby = await context.Babies.AsNoTracking().FirstOrDefaultAsync(item => item.Id == babyRows.Key, cancellationToken);
            if (baby is null)
            {
                continue;
            }

            var observed = await PredictionBackfillService.LoadObservedAsync(context, baby.Id, cancellationToken);
            var windows = ReplayWindows(observed, baby.BirthDate, arguments.UtcOffsetMinutes);
            var notSleepStarts = observed
                .Where(item => item.TypeKey == BuiltInEventTypes.Sleep.Key && item.Kind is SleepKinds.WokeUp or SleepKinds.NightWaking)
                .Select(item => item.StartedAt.UtcTicks)
                .ToHashSet();
            var finishedAmounts = new Dictionary<long, double>();
            foreach (var feeding in observed.Where(item => item.TypeKey == BuiltInEventTypes.Feeding.Key))
            {
                if (PredictionBackfillService.FinishedAmountOf(feeding) is { } amount)
                {
                    finishedAmounts[feeding.StartedAt.UtcTicks] = amount;
                }
            }

            foreach (var row in babyRows)
            {
                var label = Judge(row, windows, notSleepStarts, finishedAmounts, amountCounts);
                var key = (row.TypeKey, label);
                counts[key] = counts.GetValueOrDefault(key) + 1;
            }
        }

        foreach (var ((typeKey, verdict), count) in counts)
        {
            await output.WriteLineAsync($"  {typeKey}: {verdict} = {count}");
        }

        foreach (var (verdict, count) in amountCounts)
        {
            await output.WriteLineAsync($"  feeding amount: {verdict} = {count}");
        }

        if (arguments.DryRun)
        {
            context.ChangeTracker.Clear();
        }
        else
        {
            await context.SaveChangesAsync(cancellationToken);
        }

        return rows.Count;
    }

    /// <summary>Sets the window, window error and verdict of one row; returns the verdict text, or <c>no_window</c> when it stays unjudged.</summary>
    private static string Judge(
        PredictionOutcomeEntity row,
        Dictionary<(string TypeKey, long AnchorTicks), List<Replayed>> windows,
        HashSet<long> notSleepStarts,
        Dictionary<long, double> finishedAmounts,
        SortedDictionary<string, int> amountCounts)
    {
        var actual = row.ActualNextStart!.Value;
        if (row.TypeKey != BuiltInEventTypes.Feeding.Key.Value)
        {
            finishedAmounts = NoAmounts;
        }

        if (actual - row.ExpectedNextStart == FeedbackSentinel)
        {
            return row.Verdict = PredictionVerdicts.Label(PredictionVerdict.Miss);
        }

        if (row.EarliestNextStart is null && actual == row.ExpectedNextStart)
        {
            // A real entry never starts at the estimate's exact instant: this is the "accurate" answer of a person.
            return row.Verdict = PredictionVerdicts.Label(PredictionVerdict.Hit);
        }

        if (row.EarliestNextStart is null || row.LatestNextStart is null)
        {
            var replayed = windows.GetValueOrDefault((row.TypeKey, row.AnchorAt.UtcTicks))?
                .FirstOrDefault(item => (item.Window.Expected - row.ExpectedNextStart).Duration() <= ExpectedMatchTolerance);
            if (replayed is null)
            {
                return "no_window";
            }

            row.EarliestNextStart = replayed.Window.Earliest;
            row.LatestNextStart = replayed.Window.Latest;
            row.AmountLowMl = replayed.Amount?.LowerBoundMl;
            row.AmountHighMl = replayed.Amount?.UpperBoundMl;
        }

        if (row.AmountLowMl is { } low && row.AmountHighMl is { } high && finishedAmounts.TryGetValue(actual.UtcTicks, out var drunk))
        {
            row.ActualAmountMl = drunk;
            row.AmountErrorMl = PredictionVerdicts.AmountErrorMl(low, high, drunk);
            row.AmountVerdict = PredictionVerdicts.Label(PredictionVerdicts.JudgeAmount(low, high, drunk));
            amountCounts[row.AmountVerdict] = amountCounts.GetValueOrDefault(row.AmountVerdict) + 1;
        }

        if (row.TypeKey == BuiltInEventTypes.Sleep.Key.Value && notSleepStarts.Contains(actual.UtcTicks))
        {
            return row.Verdict = PredictionVerdicts.Label(PredictionVerdict.NotScored);
        }

        var earliest = row.EarliestNextStart.Value;
        var latest = row.LatestNextStart.Value;
        row.WindowErrorMinutes = PredictionVerdicts.WindowErrorMinutes(earliest, latest, actual);
        return row.Verdict = PredictionVerdicts.Label(PredictionVerdicts.Judge(row.AnchorAt, earliest, latest, actual));
    }

    /// <summary>A replayed window and, for a feeding, the bottle amount range predicted with it.</summary>
    private sealed record Replayed(NextStartWindow Window, FeedingVolumePrediction? Amount);

    /// <summary>Every window the engine gives when replayed at each entry, by event type and anchor.</summary>
    private static Dictionary<(string TypeKey, long AnchorTicks), List<Replayed>> ReplayWindows(
        ObservedEvent[] observed, DateOnly birthDate, int utcOffsetMinutes)
    {
        var windows = new Dictionary<(string, long), List<Replayed>>();
        for (var index = 0; index < observed.Length; index++)
        {
            var set = PredictionBackfillService.PredictAt(observed, index, birthDate, utcOffsetMinutes);
            foreach (var prediction in set.Predictions)
            {
                var key = (prediction.TypeKey.Value, prediction.AnchorAt.UtcTicks);
                if (!windows.TryGetValue(key, out var list))
                {
                    windows[key] = list = [];
                }

                if (list.All(item => item.Window != prediction.NextStart))
                {
                    var amount = prediction.TypeKey == BuiltInEventTypes.Feeding.Key ? set.FeedingVolumes?.FirstOrDefault() : null;
                    list.Add(new Replayed(prediction.NextStart, amount));
                }
            }
        }

        return windows;
    }
}
