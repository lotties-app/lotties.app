using Lotties.Infrastructure.Persistence;
using Lotties.PredictionBackfill;
using Microsoft.EntityFrameworkCore;

// One-time backfill tool: walks historical events per baby, replays the prediction engine at each point in time,
// and writes resolved PredictionOutcome rows for predictions that can be compared against the actual next event.
// See docs/design/prediction-accuracy.md (when added) or the task brief for rationale.

BackfillArguments arguments;
try
{
    arguments = BackfillArguments.Parse(args);
}
catch (ArgumentException exception)
{
    Console.Error.WriteLine(exception.Message);
    return 2;
}

if (arguments.Help)
{
    Console.WriteLine(BackfillArguments.Usage);
    return 0;
}

using var cancellation = new CancellationTokenSource();
Console.CancelKeyPress += (_, eventArgs) =>
{
    eventArgs.Cancel = true;
    cancellation.Cancel();
};

try
{
    return await RunAsync(arguments, cancellation.Token);
}
catch (Exception exception) when (exception is IOException or ArgumentException or DbUpdateException or Npgsql.NpgsqlException or OperationCanceledException)
{
    Console.Error.WriteLine($"Backfill failed: {exception.GetType().Name}: {exception.Message}");
    var inner = exception.InnerException;
    while (inner is not null)
    {
        Console.Error.WriteLine($"  -> {inner.GetType().Name}: {inner.Message}");
        inner = inner.InnerException;
    }
    return 1;
}

static async Task<int> RunAsync(BackfillArguments arguments, CancellationToken cancellationToken)
{
    var database = DatabaseOptions.FromEnvironment();
    Console.WriteLine($"Connecting to {database.Host}:{database.Port}/{database.Name} ...");
    var options = new DbContextOptionsBuilder<LottiesDbContext>()
        .UseLottiesDatabase(database.ToConnectionString())
        .Options;
    await using var context = new LottiesDbContext((DbContextOptions<LottiesDbContext>)options);
    context.Database.SetCommandTimeout(TimeSpan.FromMinutes(10));

    if (arguments.Evaluate)
    {
        var compared = await new PredictionEvaluationService(context, Console.Out).RunAsync(arguments, cancellationToken);
        Console.WriteLine($"Estimates compared: {compared}. Nothing was written to the database.");
        return 0;
    }

    if (arguments.Dedupe)
    {
        var deduplication = await new Lotties.Infrastructure.Predictions.PredictionOutcomeDeduplicator(context).RunAsync(arguments.BabyId, arguments.Apply, cancellationToken);
        Console.WriteLine($"Outcome rows seen: {deduplication.RowsSeen}. Anchors (rows kept): {deduplication.Anchors}. Anchors with duplicates: {deduplication.DuplicatedAnchors}.");
        Console.WriteLine($"Duplicated anchors whose rows differ: by predicted start {deduplication.DifferByExpectedStart}, by actual start {deduplication.DifferByActualStart}, by verdict {deduplication.DifferByVerdict}.");
        Console.WriteLine(arguments.Apply
            ? $"Rows deleted: {deduplication.RowsDeleted}. Rows left: {deduplication.RowsKept}."
            : $"Rows to delete: {deduplication.RowsToDelete}. Rows that would be left: {deduplication.RowsKept}. Dry run: nothing was written to the database (add --apply to delete).");
        return 0;
    }

    if (arguments.Judge)
    {
        var judged = await new PredictionVerdictBackfillService(context, Console.Out).RunAsync(arguments, cancellationToken);
        Console.WriteLine($"Outcomes judged: {judged}." + (arguments.DryRun ? " Dry run: nothing was written to the database." : string.Empty));
        return 0;
    }

    var service = new PredictionBackfillService(context, Console.Out);
    var result = await service.RunAsync(arguments, cancellationToken);

    Console.WriteLine($"\nCompleted in {result.Elapsed.TotalSeconds:N1} s.");
    Console.WriteLine($"Babies processed: {result.BabiesProcessed}, outcomes created: {result.OutcomesCreated}, skipped (duplicate): {result.OutcomesSkipped}.");
    if (arguments.DryRun)
    {
        Console.WriteLine("Dry run: nothing was written to the database.");
    }

    return 0;
}