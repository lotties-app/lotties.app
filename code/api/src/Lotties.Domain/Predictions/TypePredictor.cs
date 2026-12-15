using Lotties.Domain.EventTypes;

namespace Lotties.Domain.Predictions;

/// <summary>Either a prediction or the reason there is none, for one event type.</summary>
internal sealed record TypePredictionOutcome(Prediction? Prediction, InsufficientPredictionData? InsufficientData);

/// <summary>Predicts one event type from its events, which are in the look-back window and in chronological order.</summary>
internal sealed class TypePredictor
{
    private const double MedianQuantile = 0.5;

    private readonly EventTypeKey _typeKey;
    private readonly IReadOnlyList<ObservedEvent> _events;
    private readonly PredictionContext _context;
    private readonly PredictionOptions _options;
    private readonly INextStartStrategy _strategy;
    private readonly SampleSelector _selector;
    private readonly DurationEstimator _durations;
    private readonly ColdStartPrior? _coldStartPrior;
    private readonly double? _accuracyAdjustment;
    private readonly bool _classifiesSleepKinds;

    public TypePredictor(
        EventTypeKey typeKey,
        IReadOnlyList<ObservedEvent> chronological,
        PredictionContext context,
        PredictionOptions options,
        INextStartStrategy strategy,
        ColdStartPrior? coldStartPrior = null,
        double? accuracyAdjustment = null)
    {
        _typeKey = typeKey;
        _events = chronological;
        _context = context;
        _options = options;
        _strategy = strategy;
        _selector = new SampleSelector(context, options, options.DayNightTypeKeys.Contains(typeKey));
        _durations = new DurationEstimator(chronological, _selector, context, options);
        _coldStartPrior = coldStartPrior;
        _accuracyAdjustment = accuracyAdjustment;
        _classifiesSleepKinds = typeKey == options.AwakeWindowTypeKey;
    }

    public TypePredictionOutcome Predict()
    {
        // Cold start with no events at all: anchor is now, no gaps to collect.
        if (_events.Count == 0 && _coldStartPrior is not null)
        {
            return new TypePredictionOutcome(BuildColdStartPrediction(new NextStartAnchor(_context.Now, false), _coldStartPrior), null);
        }

        var effectiveLookBack = AdaptiveLookBack.Resolve(_events, _context, _options);
        var windowStart = _context.Now - effectiveLookBack;
        var inWindow = _events.Where(item => item.StartedAt >= windowStart && item.StartedAt <= _context.Now).ToArray();

        if (inWindow.Length == 0 && _coldStartPrior is not null)
        {
            return new TypePredictionOutcome(BuildColdStartPrediction(new NextStartAnchor(_context.Now, false), _coldStartPrior), null);
        }

        if (inWindow.Length == 0)
        {
            return new TypePredictionOutcome(null, new InsufficientPredictionData(_typeKey, 0, _options.MinimumSamples, effectiveLookBack));
        }

        var anchor = _strategy.FindAnchor(inWindow, _context.Now, TypicalDurationOfRunning);

        var gaps = _options.TimeOfDayBandwidth > TimeSpan.Zero
            ? _selector.SelectByTimeOfDay(_strategy.CollectGaps(inWindow), anchor.At)
            : _selector.Select(_strategy.CollectGaps(inWindow), DayNightReference(anchor));
        if (gaps.Samples.Count >= _options.MinimumSamples)
        {
            return new TypePredictionOutcome(BuildPrediction(anchor, gaps, effectiveLookBack), null);
        }

        if (_coldStartPrior is not null)
        {
            return new TypePredictionOutcome(BuildColdStartPrediction(anchor, _coldStartPrior), null);
        }

        return new TypePredictionOutcome(null, new InsufficientPredictionData(_typeKey, gaps.Samples.Count, _options.MinimumSamples, effectiveLookBack));
    }

    /// <summary>
    /// Heuristic v1.1 only (no time-of-day weighting): the instant whose day/night phase the gaps are cut to. For the awake
    /// window at night it is noon, so naps keep their own samples: without this, opening the app after
    /// <see cref="PredictionOptions.NightStartsAt"/> would keep only night samples and report insufficient data.
    /// </summary>
    private DateTimeOffset DayNightReference(NextStartAnchor anchor)
    {
        var atNight = _classifiesSleepKinds
            && _options.DayNightTypeKeys.Contains(_typeKey)
            && DayPhases.Of(_context.Now, _context.LocalOffset, _options) == DayPhase.Night;
        return atNight
            ? new DateTimeOffset(_context.LocalDateOf(_context.Now), new TimeOnly(12, 0), _context.LocalOffset)
            : anchor.At;
    }

    /// <summary>
    /// Heuristic v1.2 (<see cref="PredictionOptions.ConditionOnElapsed"/>): the gaps longer than the time already passed since
    /// the anchor, or as long. The next start did not happen yet, so a shorter gap can no longer be the one. All of them when no time
    /// passed, when the anchor is the expected end of an event in progress, or when fewer than
    /// <see cref="PredictionOptions.MinimumSamples"/> longer gaps remain (the start is later than nearly every past one:
    /// the window stays where it was, in the past).
    /// </summary>
    private SampleSelection StillPossible(SampleSelection gaps, NextStartAnchor anchor)
    {
        var elapsed = _context.Now - anchor.At;
        if (!_options.ConditionOnElapsed || anchor.FromEventInProgress || elapsed <= TimeSpan.Zero)
        {
            return gaps;
        }

        var longer = gaps.Samples.Where(sample => sample.Length >= elapsed).ToArray();
        return longer.Length >= _options.MinimumSamples && longer.Length < gaps.Samples.Count ? gaps with { Samples = longer } : gaps;
    }

    private Prediction BuildPrediction(NextStartAnchor anchor, SampleSelection gaps, TimeSpan effectiveLookBack)
    {
        var median = Quantile(gaps, MedianQuantile);
        var origin = PriorOrigin.PublishedNorm;

        // Blend with prior when enabled and a community/norm prior is available.
        if (_options.BlendingEnabled && _coldStartPrior is not null && gaps.Samples.Count > 0)
        {
            var blended = WeightedSampleSet.BlendQuantile(
                gaps.Samples,
                MedianQuantile,
                _context.Now,
                _options.RecencyHalfLife,
                _coldStartPrior.MedianGap,
                _coldStartPrior.PriorLogSd ?? 0.5,
                _options,
                accuracyAdjustment: _accuracyAdjustment);

            median = WeightedStatistics.RoundToMinute(blended.BlendedMedian);
            origin = blended.Source switch
            {
                BlendSource.PriorOnly => _coldStartPrior.Origin,
                BlendSource.Blended => _coldStartPrior.Origin,
                _ => PriorOrigin.PublishedNorm,
            };
        }

        // The reason keeps the rhythm (the median of every gap); the window is read from the gaps still possible now.
        var possible = StillPossible(gaps, anchor);
        var window = new NextStartWindow(
            Utc(anchor.At + Quantile(possible, _options.WindowLowerQuantile)),
            Utc(anchor.At + (ReferenceEquals(possible, gaps) ? median : Quantile(possible, MedianQuantile))),
            Utc(anchor.At + Quantile(possible, _options.WindowUpperQuantile)));
        var duration = _durations.Estimate(window.Expected, kind: null);
        var count = gaps.Samples.Count;
        var reason = new PredictionReason(
            _strategy.Basis,
            median,
            count,
            effectiveLookBack,
            gaps.AgeBand,
            gaps.Phase,
            duration,
            anchor.FromEventInProgress);
        var interval = _options.UsePredictionIntervals && gaps.Samples.Count > 0
            ? PredictionInterval.FromPercentiles(
                gaps.Samples.Select(s => s.Length).ToArray(),
                _options.WindowLowerQuantile,
                _options.WindowUpperQuantile)
            : null;
        return new Prediction(_typeKey, window, duration, PredictionConfidences.For(count, _options), count, reason, origin, Utc(anchor.At), interval);
    }

    /// <summary>
    /// A prediction seeded from a published age norm when the baby has too few logged events. Uses Low confidence and
    /// reports zero samples so consumers can distinguish it from a data-driven prediction.
    /// </summary>
    private Prediction BuildColdStartPrediction(NextStartAnchor anchor, ColdStartPrior prior)
    {
        var window = new NextStartWindow(
            Utc(anchor.At + prior.MedianGap),
            Utc(anchor.At + prior.MedianGap),
            Utc(anchor.At + prior.MedianGap));
        var reason = new PredictionReason(
            _strategy.Basis,
            prior.MedianGap,
            0,
            TimeSpan.Zero,
            null,
            null,
            prior.TypicalDuration is { } duration ? new DurationEstimate(duration, 0) : null,
            anchor.FromEventInProgress);
        return new Prediction(_typeKey, window, prior.TypicalDuration is { } dur ? new DurationEstimate(dur, 0) : null, PredictionConfidence.Low, 0, reason, prior.Origin, Utc(anchor.At));
    }

    /// <summary>
    /// Typical length of the running event. Heuristic v1.1: a running sleep is measured only against finished
    /// sessions of the same kind (naps for a nap, nights for a night), so an evening nap is not expected to last a
    /// night and an early bed time is not expected to last a nap.
    /// </summary>
    private TimeSpan? TypicalDurationOfRunning(ObservedEvent running) =>
        _durations.Estimate(running.StartedAt, _classifiesSleepKinds ? SleepSessionKinds.Of(running) : null)?.Median;

    private TimeSpan Quantile(SampleSelection gaps, double quantile) =>
        WeightedStatistics.RoundToMinute(_options.CalibratedQuantiles
            ? WeightedStatistics.CalibratedQuantile(gaps.Samples, quantile, _context.Now, _options.RecencyHalfLife, gaps.Clock)
            : WeightedStatistics.Quantile(gaps.Samples, quantile, _context.Now, _options.RecencyHalfLife, gaps.Clock));

    private static DateTimeOffset Utc(DateTimeOffset value) => value.ToUniversalTime();
}
