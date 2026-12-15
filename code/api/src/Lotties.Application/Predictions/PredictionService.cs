using Lotties.Application.AgeNorms;
using Lotties.Application.Babies;
using Lotties.Domain.Babies;
using Lotties.Domain.Patterns;
using Lotties.Domain.Predictions;
using Microsoft.Extensions.Logging;

namespace Lotties.Application.Predictions;

internal sealed class PredictionService : IPredictionService
{
    private readonly IPredictionHistoryRepository _history;
    private readonly IBabyAccessService _access;
    private readonly IAgeNormsProvider _ageNorms;
    private readonly IEnumerable<IPriorProvider> _priorProviders;
    private readonly IPredictionOutcomeRecorder _outcomeRecorder;
    private readonly PredictionAccuracyAdjustmentService _accuracyAdjustment;
    private readonly PredictionOptions _options;
    private readonly ILogger<PredictionService> _logger;

    public PredictionService(
        IPredictionHistoryRepository history,
        IBabyAccessService access,
        IAgeNormsProvider ageNorms,
        IEnumerable<IPriorProvider> priorProviders,
        IPredictionOutcomeRecorder outcomeRecorder,
        PredictionAccuracyAdjustmentService accuracyAdjustment,
        PredictionOptions options,
        ILogger<PredictionService> logger)
    {
        _history = history ?? throw new ArgumentNullException(nameof(history));
        _access = access ?? throw new ArgumentNullException(nameof(access));
        _ageNorms = ageNorms ?? throw new ArgumentNullException(nameof(ageNorms));
        _priorProviders = priorProviders ?? throw new ArgumentNullException(nameof(priorProviders));
        _outcomeRecorder = outcomeRecorder ?? throw new ArgumentNullException(nameof(outcomeRecorder));
        _accuracyAdjustment = accuracyAdjustment ?? throw new ArgumentNullException(nameof(accuracyAdjustment));
        _options = options ?? throw new ArgumentNullException(nameof(options));
        _logger = logger ?? throw new ArgumentNullException(nameof(logger));
    }

    public async Task<PredictionsResponse?> GetAsync(Guid babyId, DateTimeOffset now, string? timeZone = null, CancellationToken cancellationToken = default)
    {
        var stored = await _history.LoadAsync(babyId, now - _options.LookBack, cancellationToken);
        if (stored is null)
        {
            _logger.LogDebug("Predictions requested for unknown baby {BabyId}", babyId);
            return null;
        }

        var history = VisibleIn(stored, await _access.ViewOfCallerAsync(babyId, cancellationToken));
        var computation = new PredictionComputation(_ageNorms, _priorProviders, _accuracyAdjustment, _options, _logger);
        var predictions = await computation.ComputeAsync(babyId, history, now, cancellationToken);
        _logger.LogDebug(
            "Computed {PredictionCount} predictions for baby {BabyId} from {EventCount} events ({InsufficientCount} types lack data)",
            predictions.Predictions.Count,
            babyId,
            history.Events.Count,
            predictions.InsufficientData.Count);

        // Record outcomes for accuracy tracking without blocking the response: the recorder works in its own DI scope (this
        // request's database context is disposed with the request) and only logs a failure.
        if (_options.AccuracyTrackingEnabled)
        {
            _ = _outcomeRecorder.RecordAfterResponseAsync(
                babyId, predictions.Predictions, PredictionEngine.Version, predictions.FeedingVolumes?.FirstOrDefault());
        }

        var clock = LocalClock.ForZoneOrOffset(timeZone, now.Offset);

        // Defensive wrapper: if diaper pattern analysis or serialization throws (e.g. due to a
        // schema mismatch between PredictionSet.DiaperPatterns and DiaperPatternAnalysisResponse),
        // log the error and return null patterns instead of crashing the entire predictions endpoint
        // with a 500. This restores sleep/feeding predictions while preserving diagnostic data.
        DiaperPredictionsResponse? diaperResponse;
        try
        {
            diaperResponse = DiapersOf(history, now, predictions.DiaperPatterns);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Diaper predictions failed for baby {BabyId}; returning null to avoid 500", babyId);
            diaperResponse = null;
        }

        return PredictionsResponse.Create(babyId, now, predictions, Patterns(history, now, clock), WakeWindowOf(history, now, clock), diaperResponse);
    }

    /// <summary>The history of the event types the caller's view shows (a Doctor without medications predicts no medication dose).</summary>
    private static PredictionHistory VisibleIn(PredictionHistory history, SectionView view) =>
        history with { Events = history.Events.Where(item => view.ShowsType(item.TypeKey)).ToArray() };

    /// <summary>The next wet and dirty diaper (docs/design/11-patterns.md section 8); elapsed gaps, so no clock is needed.</summary>
    private static DiaperPredictionsResponse DiapersOf(PredictionHistory history, DateTimeOffset now, DiaperPatternAnalysis? patterns = null) =>
        DiaperPredictionsResponse.For(DiaperPredictions.Predict(history.Events, now), DiaperPredictionOptions.Default, patterns);

    /// <summary>The recurring patterns (docs/design/11-patterns.md): belly pain, then fussiness; only the ones found.</summary>
    private static IReadOnlyList<TimeOfDayPatternResponse> Patterns(PredictionHistory history, DateTimeOffset now, LocalClock clock)
    {
        var bellyPain = BellyPainPatterns.Detect(history.Events, now, clock) is { } belly
            ? TimeOfDayPatternResponse.For(BellyPainPatterns.PainTypeKey, belly, clock, RecurringTimeOfDayOptions.Default, BellyPainPatterns.Lead)
            : null;
        var fussy = FussyPatterns.Detect(history.Events, now, clock) is { } spells
            ? TimeOfDayPatternResponse.For(FussyPatterns.TypeKey, spells, clock, RecurringTimeOfDayOptions.Default, FussyPatterns.Lead)
            : null;
        return new[] { bellyPain, fussy }.OfType<TimeOfDayPatternResponse>().ToArray();
    }

    /// <summary>The overtired heads-up numbers (docs/design/11-patterns.md section 6), daytime read with <paramref name="clock"/>.</summary>
    private WakeWindowResponse? WakeWindowOf(PredictionHistory history, DateTimeOffset now, LocalClock clock) =>
        WakeWindows.Measure(history.Events, now, clock, WakeWindowOptions.Default, _options) is { } window
            ? WakeWindowResponse.For(window, now, clock, WakeWindowOptions.Default)
            : null;
}
