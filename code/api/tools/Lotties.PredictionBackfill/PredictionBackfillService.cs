using System.Diagnostics;
using Lotties.Domain.Babies;
using Lotties.Domain.Events;
using Lotties.Domain.EventTypes;
using Lotties.Domain.Predictions;
using Lotties.Infrastructure.Persistence;
using Lotties.Infrastructure.Persistence.Entities;
using Microsoft.EntityFrameworkCore;

namespace Lotties.PredictionBackfill;

/// <summary>Arguments parsed from the command line for the prediction backfill tool.</summary>
internal sealed record BackfillArguments(bool DryRun, Guid? BabyId, int UtcOffsetMinutes, bool Help, bool Judge = false, bool BeforeMigration = false)
{
    /// <summary>The <c>--evaluate</c> mode: score engine variants on a replay, read only.</summary>
    public bool Evaluate { get; init; }

    /// <summary>The <c>--dedupe</c> mode: one outcome per anchor; counts only unless <see cref="Apply"/>.</summary>
    public bool Dedupe { get; init; }

    /// <summary>With <c>--dedupe</c>: delete the duplicates. Without it the mode writes nothing.</summary>
    public bool Apply { get; init; }

    public string? Variants { get; init; }

    public bool Details { get; init; }

    public bool Looks { get; init; }

    public double HoldoutShare { get; init; } = 0.4;

    public int MinimumEvents { get; init; } = 500;

    public const string Usage = """
        Usage: Lotties.PredictionBackfill [options]

        Options:
          --dry-run                Log what would be created without writing to the database.
          --baby-id <id>           Backfill a single baby (GUID) instead of all babies.
          --utc-offset-minutes <n> UTC offset in minutes for the family's timezone (e.g. -180 for São Paulo).
                                   Required so age bands and day phases are computed in local time.
          --judge                  Only set the verdict (hit, miss, not_scored) of resolved outcomes that have none;
                                   creates no row. With --dry-run it only prints the counts.
          --before-migration       With --judge --dry-run only: read just the columns that exist before the
                                   AddPredictionVerdicts migration, to preview the counts on a database without it.
          --dedupe                 Keep one outcome per baby, event type and anchor (the oldest predicted_at, then the
                                   lowest id) and count the others. It only prints counts and writes nothing, unless
                                   --apply is given. Needs no --utc-offset-minutes; --baby-id limits it to one baby.
          --apply                  With --dedupe only: delete the duplicates, in one transaction.
          --evaluate               Read only: replay the history against engine variants and print aggregate scores
                                   (docs/design/55-prediction-learning.md). Writes nothing.
          --variants <a,b>         With --evaluate: the variants to compare; the first is the baseline (default: v11,shipped).
                                   A variant is shipped or v11 plus changes, e.g. v11+cal+c120+hl7+lb21+of5+noband.
          --details                With --evaluate: also print each variant by age, day phase and hour of the day.
          --looks                  With --evaluate: also score the estimate at every later instant something was logged
                                   before the real start (what is shown when someone looks again), not only the first.
          --holdout-share <0..1>   With --evaluate: share of the latest anchors kept as holdout (default 0.4).
          --minimum-events <n>     With --evaluate: skip babies with fewer entries (default 500).
          --help                   Show this help message.

        Environment variables (same as the API):
          DB_HOST, DB_PORT, DB_NAME, DB_APP_USER, DB_APP_PASSWORD
        """;

    public static BackfillArguments Parse(string[] args)
    {
        var dryRun = false;
        Guid? babyId = null;
        int? utcOffsetMinutes = null;
        var help = false;
        var judge = false;
        var beforeMigration = false;
        var evaluate = false;
        var dedupe = false;
        var apply = false;
        string? variants = null;
        var details = false;
        var looks = false;
        var holdoutShare = 0.4;
        var minimumEvents = 500;

        for (var i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--dry-run":
                    dryRun = true;
                    break;
                case "--baby-id" when i + 1 < args.Length:
                    if (!Guid.TryParse(args[++i], out var id))
                    {
                        throw new ArgumentException($"Invalid baby id: '{args[i]}'.");
                    }
                    babyId = id;
                    break;
                case "--utc-offset-minutes" when i + 1 < args.Length:
                    if (!int.TryParse(args[++i], out var offset))
                    {
                        throw new ArgumentException($"Invalid UTC offset: '{args[i]}'. Must be an integer (e.g. -180).");
                    }
                    utcOffsetMinutes = offset;
                    break;
                case "--judge":
                    judge = true;
                    break;
                case "--before-migration":
                    beforeMigration = true;
                    break;
                case "--dedupe":
                    dedupe = true;
                    break;
                case "--apply":
                    apply = true;
                    break;
                case "--evaluate":
                    evaluate = true;
                    break;
                case "--looks":
                    looks = true;
                    break;
                case "--details":
                    details = true;
                    break;
                case "--variants" when i + 1 < args.Length:
                    variants = args[++i];
                    break;
                case "--holdout-share" when i + 1 < args.Length:
                    if (!double.TryParse(args[++i], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out holdoutShare) || holdoutShare is <= 0 or >= 1)
                    {
                        throw new ArgumentException($"Invalid holdout share: '{args[i]}'. Must be between 0 and 1.");
                    }
                    break;
                case "--minimum-events" when i + 1 < args.Length:
                    if (!int.TryParse(args[++i], out minimumEvents))
                    {
                        throw new ArgumentException($"Invalid minimum events: '{args[i]}'.");
                    }
                    break;
                case "--help":
                case "-h":
                    help = true;
                    break;
                default:
                    throw new ArgumentException($"Unknown argument: '{args[i]}'. Use --help for usage.");
            }
        }

        if (apply && !dedupe)
        {
            throw new ArgumentException("--apply is only for --dedupe.");
        }

        if (dedupe && (judge || evaluate || dryRun && apply))
        {
            throw new ArgumentException("--dedupe runs alone (with --baby-id, and either --dry-run or --apply).");
        }

        if (!help && !dedupe && !utcOffsetMinutes.HasValue)
        {
            throw new ArgumentException("--utc-offset-minutes is required. Use --help for usage.");
        }

        if (beforeMigration && !(judge && dryRun))
        {
            throw new ArgumentException("--before-migration needs --judge and --dry-run.");
        }

        return new BackfillArguments(dryRun, babyId, utcOffsetMinutes ?? 0, help, judge, beforeMigration)
        {
            Evaluate = evaluate,
            Dedupe = dedupe,
            Apply = apply,
            Variants = variants,
            Details = details,
            Looks = looks,
            HoldoutShare = holdoutShare,
            MinimumEvents = minimumEvents,
        };
    }
}

/// <summary>Summary of a completed backfill run.</summary>
internal sealed record BackfillResult(TimeSpan Elapsed, int BabiesProcessed, int OutcomesCreated, int OutcomesSkipped);

/// <summary>
/// Walks every baby's historical events chronologically, replays <see cref="PredictionEngine.Predict"/> at each event
/// boundary, and writes resolved <see cref="PredictionOutcome"/> rows for predictions whose actual next event is known.
/// Idempotent: skips outcomes that already exist for the same (BabyId, TypeKey, PredictedAt).
/// </summary>
internal sealed class PredictionBackfillService(LottiesDbContext context, TextWriter output)
{
    private static readonly PredictionOptions Options = PredictionOptions.Default with { AccuracyTrackingEnabled = true };

    public async Task<BackfillResult> RunAsync(BackfillArguments arguments, CancellationToken cancellationToken)
    {
        var watch = Stopwatch.StartNew();
        var babies = await LoadBabiesAsync(arguments.BabyId, cancellationToken);
        if (babies.Count == 0)
        {
            await output.WriteLineAsync("No babies found.");
            return new BackfillResult(watch.Elapsed, 0, 0, 0);
        }

        // Pre-load existing outcome keys so we can skip duplicates without hitting the database per prediction.
        var existingKeys = await LoadExistingOutcomeKeysAsync(cancellationToken);

        var totalCreated = 0;
        var totalSkipped = 0;
        var processed = 0;

        foreach (var baby in babies)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var (created, skipped) = await BackfillBabyAsync(baby, existingKeys, arguments.DryRun, arguments.UtcOffsetMinutes, cancellationToken);
            totalCreated += created;
            totalSkipped += skipped;
            processed++;
            await output.WriteLineAsync($"  [{processed}/{babies.Count}] {baby.Id}: {created} created, {skipped} skipped.");
        }

        return new BackfillResult(watch.Elapsed, processed, totalCreated, totalSkipped);
    }

    private async Task<IReadOnlyList<Baby>> LoadBabiesAsync(Guid? babyId, CancellationToken cancellationToken)
    {
        var query = context.Babies.AsNoTracking();
        if (babyId is not null)
        {
            query = query.Where(b => b.Id == babyId.Value);
        }

        return await query.OrderBy(b => b.Id).ToListAsync(cancellationToken);
    }

    /// <summary>Loads the set of (BabyId, TypeKey, PredictedAtUtc) tuples that already have an outcome row.</summary>
    private async Task<HashSet<(Guid BabyId, string TypeKey, long AnchorTicks)>> LoadExistingOutcomeKeysAsync(
        CancellationToken cancellationToken)
    {
        var rows = await context.PredictionOutcomes
            .AsNoTracking()
            .Select(e => new { e.BabyId, e.TypeKey, e.AnchorAt })
            .ToListAsync(cancellationToken);

        var keys = new HashSet<(Guid, string, long)>();
        foreach (var row in rows)
        {
            keys.Add((row.BabyId, row.TypeKey, row.AnchorAt.UtcTicks));
        }

        return keys;
    }

    private async Task<(int Created, int Skipped)> BackfillBabyAsync(
        Baby baby,
        HashSet<(Guid BabyId, string TypeKey, long AnchorTicks)> existingKeys,
        bool dryRun,
        int utcOffsetMinutes,
        CancellationToken cancellationToken)
    {
        var observed = await LoadObservedAsync(context, baby.Id, cancellationToken);
        if (observed.Length == 0)
        {
            return (0, 0);
        }

        var created = 0;
        var skipped = 0;
        var pendingBatch = new List<PredictionOutcomeEntity>();

        // Walk through each event boundary. At each point, the "known history" is everything up to and including
        // the current event. We predict from that snapshot and look for the next event of the same type afterwards.
        for (var i = 0; i < observed.Length; i++)
        {
            var utcNow = observed[i].StartedAt;
            var predictionSet = PredictAt(observed, i, baby.BirthDate, utcOffsetMinutes);

            foreach (var prediction in predictionSet.Predictions)
            {
                // Find the next event of the same type strictly after this prediction point.
                var actualNext = FindNextEventOfType(observed, i + 1, prediction.TypeKey);
                if (actualNext is null)
                {
                    continue;
                }

                // One outcome per anchor, as the API records them: the first replay point of an anchor wins. Keyed by the
                // replay instant, this wrote several rows per anchor (docs/design/54-prediction-verdicts.md section 9).
                var key = (baby.Id, prediction.TypeKey.Value, prediction.AnchorAt.UtcTicks);
                if (existingKeys.Contains(key))
                {
                    skipped++;
                    continue;
                }

                var actualNextStart = actualNext.StartedAt;
                var errorMinutes = Math.Abs((actualNextStart - prediction.NextStart.Expected).TotalMinutes);

                var amountRange = prediction.TypeKey == BuiltInEventTypes.Feeding.Key ? predictionSet.FeedingVolumes?.FirstOrDefault() : null;
                var actualAmount = FinishedAmountOf(actualNext);

                if (!dryRun)
                {
                    // Use the engine's own AgeBand and Phase from the prediction reason rather than
                    // recomputing independently. This ensures the outcome records exactly what the
                    // engine decided, avoiding divergence caused by timezone or rounding differences.
                    var ageBand = prediction.Reason.AgeBand;
                    var phase = prediction.Reason.Phase;

                    pendingBatch.Add(new PredictionOutcomeEntity
                    {
                        Id = Guid.NewGuid(),
                        BabyId = baby.Id,
                        TypeKey = prediction.TypeKey.Value,
                        PredictedAt = utcNow,
                        AnchorAt = prediction.AnchorAt,
                        ExpectedNextStart = prediction.NextStart.Expected,
                        EarliestNextStart = prediction.NextStart.Earliest,
                        LatestNextStart = prediction.NextStart.Latest,
                        WindowErrorMinutes = PredictionVerdicts.WindowErrorMinutes(prediction.NextStart.Earliest, prediction.NextStart.Latest, actualNextStart),
                        Verdict = PredictionVerdicts.Label(PredictionVerdicts.Judge(prediction.AnchorAt, prediction.NextStart.Earliest, prediction.NextStart.Latest, actualNextStart)),
                        AmountLowMl = amountRange?.LowerBoundMl,
                        AmountHighMl = amountRange?.UpperBoundMl,
                        ActualAmountMl = amountRange is null ? null : actualAmount,
                        AmountErrorMl = amountRange is not null && actualAmount is { } drunk
                            ? PredictionVerdicts.AmountErrorMl(amountRange.LowerBoundMl, amountRange.UpperBoundMl, drunk)
                            : null,
                        AmountVerdict = amountRange is not null && actualAmount is { } judgedAmount
                            ? PredictionVerdicts.Label(PredictionVerdicts.JudgeAmount(amountRange.LowerBoundMl, amountRange.UpperBoundMl, judgedAmount))
                            : null,
                        ActualNextStart = actualNextStart,
                        ErrorMinutes = errorMinutes,
                        EngineVersion = PredictionEngine.Version,
                        SampleCount = prediction.SampleCount,
                        AgeBand = ageBand?.ToString(),
                        Phase = phase?.ToString(),
                        Resolved = true,
                    });
                    existingKeys.Add(key);

                    // Flush in batches to keep memory and round-trips reasonable.
                    if (pendingBatch.Count >= 200)
                    {
                        await FlushBatchAsync(pendingBatch, cancellationToken);
                    }
                }

                created++;
            }
        }

        if (!dryRun && pendingBatch.Count > 0)
        {
            await FlushBatchAsync(pendingBatch, cancellationToken);
        }

        return (created, skipped);
    }

    /// <summary>
    /// All non-deleted events of a baby as the engine observes them, oldest first (the global query filter leaves soft-deleted
    /// rows out). Type keys are resolved in a separate lookup: EF Core cannot translate the join with the key ordering.
    /// </summary>
    internal static async Task<ObservedEvent[]> LoadObservedAsync(LottiesDbContext context, Guid babyId, CancellationToken cancellationToken)
    {
        var rawEvents = await context.Events
            .AsNoTracking()
            .Where(e => e.BabyId == babyId)
            .OrderBy(e => e.StartedAt)
            .Select(e => new { e.TypeId, e.StartedAt, e.EndedAt, e.Payload })
            .ToListAsync(cancellationToken);
        var typeIds = rawEvents.Select(e => e.TypeId).Distinct().ToList();
        var typeKeyMap = await context.EventTypes.AsNoTracking()
            .Where(t => typeIds.Contains(t.Id))
            .ToDictionaryAsync(t => t.Id, t => t.Key.Value, cancellationToken);

        return rawEvents
            .Select(e => ToObserved(EventTypeKey.From(typeKeyMap.GetValueOrDefault(e.TypeId, "unknown")), e.StartedAt, e.EndedAt, e.Payload))
            .ToArray();
    }

    /// <summary>
    /// The engine's predictions at the start of event <paramref name="index"/>, knowing only the events up to it. The family's
    /// UTC offset goes into the context only (age bands and day phases are local); instants stay UTC.
    /// </summary>
    internal static PredictionSet PredictAt(ObservedEvent[] observed, int index, DateOnly birthDate, int utcOffsetMinutes)
    {
        var localNow = observed[index].StartedAt.ToOffset(TimeSpan.FromMinutes(utcOffsetMinutes));
        return PredictionEngine.Predict(observed[..(index + 1)], new PredictionContext(birthDate, localNow), Options);
    }

    private static ObservedEvent? FindNextEventOfType(ObservedEvent[] events, int startIndex, EventTypeKey typeKey)
    {
        for (var j = startIndex; j < events.Length; j++)
        {
            if (events[j].TypeKey == typeKey)
            {
                return events[j];
            }
        }

        return null;
    }

    private async Task FlushBatchAsync(List<PredictionOutcomeEntity> batch, CancellationToken cancellationToken)
    {
        context.PredictionOutcomes.AddRange(batch);
        await context.SaveChangesAsync(cancellationToken);
        batch.Clear();
    }

    /// <summary>What the baby drank (ml) in a feeding, as the API's prediction history reads it.</summary>
    private static double? VolumeOf(EventTypeKey key, EventPayload payload)
    {
        if (key != BuiltInEventTypes.Feeding.Key)
        {
            return null;
        }

        using var document = System.Text.Json.JsonDocument.Parse(payload.Value);
        return BottleAmounts.DrunkMl(document.RootElement);
    }

    /// <summary>The drunk amount of a finished bottle, the only amount a predicted range is judged against.</summary>
    internal static double? FinishedAmountOf(ObservedEvent feeding) =>
        feeding is { EndedAt: not null, VolumeMl: > 0 } ? feeding.VolumeMl : null;

    private static ObservedEvent ToObserved(EventTypeKey key, DateTimeOffset startedAt, DateTimeOffset? endedAt, EventPayload payload)
    {
        var facts = EventPayloadFacts.Read(payload);
        var notCrying = key == BuiltInEventTypes.Fussy.Key && CryDetection.IsConfirmedNotCrying(payload);
        return new ObservedEvent(key, startedAt, endedAt, facts.Kind, facts.Paused, facts.Content, notCrying, VolumeOf(key, payload));
    }

    }