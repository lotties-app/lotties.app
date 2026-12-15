using System.Globalization;
using Lotties.Domain.EventTypes;
using Lotties.Domain.Predictions;
using Lotties.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Lotties.PredictionBackfill;

/// <summary>
/// The <c>--evaluate</c> mode (docs/design/55-prediction-learning.md): replays a baby's history against one or more
/// engine variants and prints aggregate scores only. It reads events and writes nothing.
/// <list type="bullet">
/// <item>Time ordered: the engine runs at every start and end of an entry and sees only what was known then (an entry that
/// had not ended has no end and no drunk amount), so no estimate sees its own future.</item>
/// <item>One estimate per event type and anchor: the first one the engine gives for that anchor. With <c>--looks</c>,
/// instead, every later estimate of the same anchor before the real start, each scored on its own.</item>
/// <item>The real next start is the next entry of the type; for sleep, the next entry that starts a sleep (a wake-up or a
/// night waking is not one).</item>
/// <item>Scored with <see cref="PredictionVerdicts"/>. Every variant is scored on the same anchors: those the baseline
/// judges (not a logging gap) and every variant has an estimate for.</item>
/// </list>
/// </summary>
internal sealed class PredictionEvaluationService(LottiesDbContext context, TextWriter output)
{
    private static readonly TimeSpan ReplayHistory = TimeSpan.FromDays(43);
    private static readonly EventTypeKey[] Types = [BuiltInEventTypes.Feeding.Key, BuiltInEventTypes.Diaper.Key, BuiltInEventTypes.Sleep.Key];

    /// <summary>One estimate and what really happened.</summary>
    internal sealed record Scored(
        string TypeKey,
        DateTimeOffset AnchorAt,
        NextStartWindow Window,
        DateTimeOffset Actual,
        int AgeWeeks,
        DayPhase Phase,
        int LocalHour,
        double? AmountLow,
        double? AmountHigh,
        double? ActualAmount)
    {
        /// <summary>The instant of a later look at the same anchor, or 0 for the first estimate.</summary>
        public long LookTicks { get; init; }

        public double WidthMinutes => (Window.Latest - Window.Earliest).TotalMinutes;
        public double WindowError => PredictionVerdicts.WindowErrorMinutes(Window.Earliest, Window.Latest, Actual);
        public double SignedError => (Actual - Window.Expected).TotalMinutes;
        public PredictionVerdict Verdict => PredictionVerdicts.Judge(AnchorAt, Window.Earliest, Window.Latest, Actual);
        public bool HasAmount => AmountLow is not null && AmountHigh is not null && ActualAmount is not null;
        public double AmountError => PredictionVerdicts.AmountErrorMl(AmountLow!.Value, AmountHigh!.Value, ActualAmount!.Value);
        public double AmountWidth => AmountHigh!.Value - AmountLow!.Value;
    }

    public async Task<int> RunAsync(BackfillArguments arguments, CancellationToken cancellationToken)
    {
        var variants = EvaluationVariants.Resolve(arguments.Variants);
        var babies = await context.Babies.AsNoTracking()
            .Where(baby => arguments.BabyId == null || baby.Id == arguments.BabyId)
            .OrderBy(baby => baby.Id)
            .ToListAsync(cancellationToken);
        var perVariant = variants.ToDictionary(variant => variant.Name, _ => new List<Scored>());
        var babiesUsed = 0;
        foreach (var baby in babies)
        {
            var observed = await PredictionBackfillService.LoadObservedAsync(context, baby.Id, cancellationToken);
            if (observed.Length < arguments.MinimumEvents)
            {
                continue;
            }

            babiesUsed++;
            var replays = variants
                .AsParallel().AsOrdered()
                .Select(variant => Replay(observed, baby.BirthDate, arguments.UtcOffsetMinutes, variant.Options, arguments.Looks))
                .ToArray();
            var baseline = replays[0];
            var common = baseline.Keys
                .Where(key => baseline[key].Verdict != PredictionVerdict.NotScored && replays.All(replay => replay.ContainsKey(key)))
                .ToHashSet();
            for (var index = 0; index < variants.Count; index++)
            {
                perVariant[variants[index].Name].AddRange(replays[index].Where(pair => common.Contains(pair.Key)).Select(pair => pair.Value));
            }

            var gaps = baseline.Values.Count(item => item.Verdict == PredictionVerdict.NotScored);
            await output.WriteLineAsync(Invariant($"baby {babiesUsed}: {observed.Length} entries, {baseline.Count} baseline estimates, {gaps} logging gaps left out, {common.Count} compared"));
        }

        if (babiesUsed == 0)
        {
            await output.WriteLineAsync("No baby with enough entries.");
            return 0;
        }

        var all = perVariant[variants[0].Name];
        var cut = HoldoutCut(all, arguments.HoldoutShare);
        await output.WriteLineAsync(Invariant($"Tuning part: anchors before {cut:yyyy-MM-dd}; holdout: from that day on."));
        foreach (var type in Types)
        {
            await output.WriteLineAsync();
            await output.WriteLineAsync($"=== {type.Value} ===");
            await output.WriteLineAsync(EvaluationReport.Header);
            foreach (var variant in variants)
            {
                var rows = perVariant[variant.Name].Where(item => item.TypeKey == type.Value).ToArray();
                await output.WriteLineAsync(EvaluationReport.Line(variant.Name, "all", rows));
                await output.WriteLineAsync(EvaluationReport.Line(variant.Name, "tuning", rows.Where(item => item.AnchorAt < cut).ToArray()));
                await output.WriteLineAsync(EvaluationReport.Line(variant.Name, "holdout", rows.Where(item => item.AnchorAt >= cut).ToArray()));
                if (!arguments.Details)
                {
                    continue;
                }

                foreach (var group in rows.GroupBy(item => EvaluationReport.AgeLabel(item.AgeWeeks)).OrderBy(group => group.Key, StringComparer.Ordinal))
                {
                    await output.WriteLineAsync(EvaluationReport.Line(variant.Name, "age " + group.Key, group.ToArray()));
                }

                foreach (var group in rows.GroupBy(item => item.Phase).OrderBy(group => group.Key))
                {
                    await output.WriteLineAsync(EvaluationReport.Line(variant.Name, DayPhases.Label(group.Key), group.ToArray()));
                }

                foreach (var group in rows.GroupBy(item => item.LocalHour / 3).OrderBy(group => group.Key))
                {
                    await output.WriteLineAsync(EvaluationReport.Line(variant.Name, Invariant($"hour {group.Key * 3:00}-{(group.Key * 3) + 2:00}"), group.ToArray()));
                }
            }
        }

        await output.WriteLineAsync();
        await output.WriteLineAsync("=== interval score against the baseline (same anchors; days resampled 2000 times) ===");
        foreach (var type in Types)
        {
            var baseline = perVariant[variants[0].Name].Where(item => item.TypeKey == type.Value).ToArray();
            foreach (var variant in variants.Skip(1))
            {
                var rows = perVariant[variant.Name].Where(item => item.TypeKey == type.Value).ToArray();
                await output.WriteLineAsync(EvaluationReport.Difference(type.Value, variant.Name, baseline, rows));
            }
        }

        return all.Count;
    }

    /// <summary>The instant that leaves <paramref name="holdoutShare"/> of the anchors after it.</summary>
    private static DateTimeOffset HoldoutCut(List<Scored> rows, double holdoutShare)
    {
        var anchors = rows.Select(item => item.AnchorAt).Order().ToArray();
        if (anchors.Length == 0)
        {
            return DateTimeOffset.MaxValue;
        }

        var at = anchors[Math.Clamp((int)(anchors.Length * (1 - holdoutShare)), 0, anchors.Length - 1)];
        return new DateTimeOffset(at.UtcDateTime.Date, TimeSpan.Zero);
    }

    /// <summary>The first estimate per event type and anchor, with what really came next.</summary>
    internal static Dictionary<(string TypeKey, long AnchorTicks, long LookTicks), Scored> Replay(
        ObservedEvent[] observed, DateOnly birthDate, int utcOffsetMinutes, PredictionOptions options, bool looks = false)
    {
        var offset = TimeSpan.FromMinutes(utcOffsetMinutes);
        var instants = observed.Select(item => item.StartedAt)
            .Concat(observed.Where(item => item.EndedAt is not null).Select(item => item.EndedAt!.Value))
            .Distinct()
            .Order()
            .ToArray();
        var starts = Types.ToDictionary(type => type.Value, type => StartsOf(observed, type));
        var finishedAmounts = observed
            .Where(item => item.TypeKey == BuiltInEventTypes.Feeding.Key && PredictionBackfillService.FinishedAmountOf(item) is not null)
            .GroupBy(item => item.StartedAt.UtcTicks)
            .ToDictionary(group => group.Key, group => PredictionBackfillService.FinishedAmountOf(group.First())!.Value);
        var result = new Dictionary<(string, long, long), Scored>();
        var seen = new HashSet<(string, long, long)>();
        var first = 0;
        var next = 0;
        foreach (var now in instants)
        {
            while (next < observed.Length && observed[next].StartedAt <= now)
            {
                next++;
            }

            while (first < next && observed[first].StartedAt < now - ReplayHistory)
            {
                first++;
            }

            var known = new ObservedEvent[next - first];
            for (var index = first; index < next; index++)
            {
                var item = observed[index];
                known[index - first] = item.EndedAt > now ? item with { EndedAt = null, VolumeMl = null } : item;
            }

            var set = PredictionEngine.Predict(known, new PredictionContext(birthDate, now.ToOffset(offset)), options);
            foreach (var prediction in set.Predictions)
            {
                var firstKey = (prediction.TypeKey.Value, prediction.AnchorAt.UtcTicks, 0L);
                if (prediction.SampleCount == 0
                    || prediction.Reason.AssumesEventInProgressEnds
                    || !starts.TryGetValue(prediction.TypeKey.Value, out var typeStarts)
                    || NextAfter(typeStarts, prediction.AnchorAt) is not { } actual
                    || now >= actual)
                {
                    continue;
                }

                // The first estimate of an anchor is always kept; with looks, so is every later one, by the instant of the look.
                var isFirst = seen.Add(firstKey);
                if (isFirst == looks || (!isFirst && now <= prediction.AnchorAt))
                {
                    continue;
                }

                var key = isFirst ? firstKey : (firstKey.Item1, firstKey.Item2, now.UtcTicks);
                var amount = prediction.TypeKey == BuiltInEventTypes.Feeding.Key ? set.FeedingVolumes?.FirstOrDefault() : null;
                var local = prediction.AnchorAt.ToOffset(offset);
                result[key] = new Scored(
                    prediction.TypeKey.Value,
                    prediction.AnchorAt,
                    prediction.NextStart,
                    actual,
                    (int)((local.Date - birthDate.ToDateTime(TimeOnly.MinValue)).TotalDays / 7),
                    DayPhases.Of(prediction.AnchorAt, offset, options),
                    local.Hour,
                    amount?.LowerBoundMl,
                    amount?.UpperBoundMl,
                    amount is not null && finishedAmounts.TryGetValue(actual.UtcTicks, out var drunk) ? drunk : null)
                {
                    LookTicks = key.Item3,
                };
            }
        }

        return result;
    }

    /// <summary>Sorted starts of the entries that begin an event of the type (for sleep: not a wake-up, not a night waking).</summary>
    private static DateTimeOffset[] StartsOf(ObservedEvent[] observed, EventTypeKey type) =>
        observed
            .Where(item => item.TypeKey == type)
            .Where(item => type != BuiltInEventTypes.Sleep.Key || item.Kind is not (SleepKinds.WokeUp or SleepKinds.NightWaking))
            .Select(item => item.StartedAt)
            .Order()
            .ToArray();

    private static DateTimeOffset? NextAfter(DateTimeOffset[] sorted, DateTimeOffset anchor)
    {
        var index = Array.BinarySearch(sorted, anchor);
        index = index >= 0 ? index + 1 : ~index;
        while (index < sorted.Length && sorted[index] <= anchor)
        {
            index++;
        }

        return index < sorted.Length ? sorted[index] : null;
    }

    private static string Invariant(FormattableString value) => value.ToString(CultureInfo.InvariantCulture);
}

/// <summary>Aggregate lines of the evaluation. No entry-level value is ever printed.</summary>
internal static class EvaluationReport
{
    /// <summary>Miscoverage of the window: it is the 25th to 75th percentile, so half the starts are expected outside.</summary>
    private const double Alpha = 0.5;

    public static string Header { get; } = string.Format(
        CultureInfo.InvariantCulture,
        "{0,-26}{1,-12}{2,6}{3,7}{4,7}{5,7}{6,8}{7,8}{8,8}{9,9}{10,7}{11,7}{12,8}{13,8}",
        "variant", "slice", "n", "hit%", "early", "late", "medAbs", "medSgn", "width", "interval", "amt n", "amt%", "amtWid", "amtInt");

    /// <summary>
    /// hit%: share inside the window. early/late: misses before/after it. medAbs / medSgn: median absolute and signed minutes
    /// to the expected start. width: median window width. interval: mean interval score (width + 2/alpha * distance outside),
    /// lower is better; it cannot be improved by only widening or only narrowing a calibrated window. The amount columns are
    /// the same for the bottle range, in millilitres.
    /// </summary>
    public static string Line(string variant, string slice, IReadOnlyCollection<PredictionEvaluationService.Scored> rows)
    {
        if (rows.Count == 0)
        {
            return string.Format(CultureInfo.InvariantCulture, "{0,-26}{1,-12}{2,6}", variant, slice, 0);
        }

        var hits = rows.Count(item => item.WindowError == 0);
        var amounts = rows.Where(item => item.HasAmount).ToArray();
        return string.Format(
            CultureInfo.InvariantCulture,
            "{0,-26}{1,-12}{2,6}{3,7:F1}{4,7}{5,7}{6,8:F0}{7,8:F0}{8,8:F0}{9,9:F0}{10,7}{11,7}{12,8}{13,8}",
            variant,
            slice,
            rows.Count,
            100.0 * hits / rows.Count,
            rows.Count(item => item.WindowError < 0),
            rows.Count(item => item.WindowError > 0),
            Median(rows.Select(item => Math.Abs(item.SignedError))),
            Median(rows.Select(item => item.SignedError)),
            Median(rows.Select(item => item.WidthMinutes)),
            rows.Average(Score),
            amounts.Length,
            amounts.Length == 0 ? "-" : (100.0 * amounts.Count(item => item.AmountError == 0) / amounts.Length).ToString("F1", CultureInfo.InvariantCulture),
            amounts.Length == 0 ? "-" : Median(amounts.Select(item => item.AmountWidth)).ToString("F0", CultureInfo.InvariantCulture),
            amounts.Length == 0 ? "-" : amounts.Average(item => item.AmountWidth + (2 / Alpha * Math.Abs(item.AmountError))).ToString("F1", CultureInfo.InvariantCulture));
    }

    /// <summary>
    /// Mean change of the interval score from the baseline to a variant on the same anchors (negative is better), with the
    /// 5th and 95th percentile of that change when whole days are resampled with replacement (entries of one day are not
    /// independent), and the share of resamples in which the variant is better. Fixed seed: the same input prints the same line.
    /// </summary>
    public static string Difference(string type, string variant, IReadOnlyList<PredictionEvaluationService.Scored> baseline, IReadOnlyList<PredictionEvaluationService.Scored> rows)
    {
        var scores = rows.ToDictionary(item => (item.AnchorAt.UtcTicks, item.LookTicks), Score);
        var days = baseline
            .Where(item => scores.ContainsKey((item.AnchorAt.UtcTicks, item.LookTicks)))
            .GroupBy(item => item.AnchorAt.UtcDateTime.Date)
            .Select(day => (Sum: day.Sum(item => scores[(item.AnchorAt.UtcTicks, item.LookTicks)] - Score(item)), Count: day.Count()))
            .ToArray();
        if (days.Length == 0)
        {
            return string.Format(CultureInfo.InvariantCulture, "{0,-10}{1,-26}no common anchors", type, variant);
        }

        var random = new Random(20261215);
        var resampled = new double[2000];
        for (var round = 0; round < resampled.Length; round++)
        {
            var sum = 0.0;
            var count = 0;
            for (var pick = 0; pick < days.Length; pick++)
            {
                var day = days[random.Next(days.Length)];
                sum += day.Sum;
                count += day.Count;
            }

            resampled[round] = sum / count;
        }

        Array.Sort(resampled);
        var baselineMean = baseline.Average(Score);
        var mean = days.Sum(day => day.Sum) / days.Sum(day => day.Count);
        return string.Format(
            CultureInfo.InvariantCulture,
            "{0,-10}{1,-26}{2,7:F1} ({3,5:F1}%)   90% range {4,7:F1} to {5,7:F1}   better in {6,5:F1}% of resamples",
            type,
            variant,
            mean,
            100 * mean / baselineMean,
            resampled[(int)(resampled.Length * 0.05)],
            resampled[(int)(resampled.Length * 0.95)],
            100.0 * resampled.Count(value => value < 0) / resampled.Length);
    }

    private static double Score(PredictionEvaluationService.Scored item) => item.WidthMinutes + (2 / Alpha * Math.Abs(item.WindowError));

    /// <summary>Four-week age bands, such as <c>08-11w</c>.</summary>
    public static string AgeLabel(int ageWeeks)
    {
        var from = Math.Max(0, ageWeeks) / 4 * 4;
        return string.Format(CultureInfo.InvariantCulture, "{0:00}-{1:00}w", from, from + 3);
    }

    private static double Median(IEnumerable<double> values)
    {
        var ordered = values.Order().ToArray();
        return ordered.Length == 0 ? 0 : (ordered[(ordered.Length - 1) / 2] + ordered[ordered.Length / 2]) / 2;
    }
}

/// <summary>The engine variants the evaluation can compare. The first one given is the baseline.</summary>
internal sealed record EvaluationVariant(string Name, PredictionOptions Options);

/// <summary>
/// A variant is <c>shipped</c> (the engine's default options) or <c>v11</c> (heuristic v1.1) followed by changes joined with
/// <c>+</c>: <c>cal</c>/<c>nocal</c> (calibrated quantiles), <c>band</c>/<c>noband</c> (age-band narrowing), <c>c&lt;minutes&gt;</c>
/// (time-of-day bandwidth, 0 = day/night cut), <c>hl&lt;days&gt;</c> (recency half-life), <c>lb&lt;days&gt;</c> (look-back),
/// <c>of&lt;factor&gt;</c> (outlier factor under the time-of-day weighting), <c>elapsed</c>/<c>noelapsed</c> (window read from the intervals still possible). A variant may be named: <c>name=spec</c>. Example: <c>v11+cal+c120</c>.
/// </summary>
internal static class EvaluationVariants
{
    public static IReadOnlyList<EvaluationVariant> Resolve(string? names) =>
        (names ?? "v11,shipped").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(name => name.Split('=', 2))
            .Select(parts => new EvaluationVariant(parts[0], Parse(parts[^1])))
            .ToArray();

    private static PredictionOptions Parse(string name) =>
        name.Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Aggregate(PredictionOptions.Default, Apply);

    private static PredictionOptions Apply(PredictionOptions options, string part) => part switch
    {
        "shipped" => PredictionOptions.Default,
        "v11" => PredictionOptions.Default with { CalibratedQuantiles = false, AgeBandNarrowing = true, TimeOfDayBandwidth = TimeSpan.Zero, ConditionOnElapsed = false },
        "elapsed" => options with { ConditionOnElapsed = true },
        "noelapsed" => options with { ConditionOnElapsed = false },
        "cal" => options with { CalibratedQuantiles = true },
        "nocal" => options with { CalibratedQuantiles = false },
        "band" => options with { AgeBandNarrowing = true },
        "noband" => options with { AgeBandNarrowing = false },
        _ when Number(part, "hl") is { } days => options with { RecencyHalfLife = TimeSpan.FromDays(days) },
        _ when Number(part, "lb") is { } days => options with { LookBack = TimeSpan.FromDays(days) },
        _ when Number(part, "of") is { } factor => options with { TimeOfDayOutlierFactor = factor },
        _ when Number(part, "c") is { } minutes => options with { TimeOfDayBandwidth = TimeSpan.FromMinutes(minutes) },
        _ => throw new ArgumentException($"Unknown variant part '{part}'."),
    };

    private static double? Number(string part, string prefix) =>
        part.StartsWith(prefix, StringComparison.Ordinal)
        && double.TryParse(part[prefix.Length..], NumberStyles.Float, CultureInfo.InvariantCulture, out var value)
            ? value
            : null;
}
