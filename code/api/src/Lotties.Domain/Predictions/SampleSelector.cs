namespace Lotties.Domain.Predictions;

/// <summary>The samples a statistic is computed from, and which buckets narrowed them.</summary>
internal sealed record SampleSelection(IReadOnlyList<TimedSample> Samples, AgeBand? AgeBand, DayPhase? Phase)
{
    /// <summary>The time-of-day weighting of the samples, or <c>null</c> when they weigh by recency only.</summary>
    public ClockKernel? Clock { get; init; }
}

/// <summary>
/// <see cref="Select"/> (durations, the bed time and the v1.1 intervals) narrows samples to the baby's current age band and to the day/night phase of a reference instant, each only when
/// the narrowed set keeps <see cref="PredictionOptions.MinimumBucketSamples"/>; otherwise the wider set is kept.
/// Too-short samples are dropped first and outliers (relative to the selection's plain median) last.
/// </summary>
internal sealed class SampleSelector(PredictionContext context, PredictionOptions options, bool splitsDayAndNight)
{
    private readonly AgeBand _currentBand = AgeBands.At(context.BirthDate, context.LocalDateOf(context.Now));

    public SampleSelection Select(IEnumerable<TimedSample> candidates, DateTimeOffset reference)
    {
        var usable = candidates.Where(sample => sample.Length >= options.MinimumSampleLength).ToArray();
        var byBand = options.AgeBandNarrowing ? NarrowToBand(usable) : new SampleSelection(usable, null, null);
        var byPhase = NarrowToPhase(byBand, reference);
        return byPhase with { Samples = RemoveOutliers(byPhase.Samples) };
    }

    /// <summary>
    /// Heuristic v1.2: no day/night cut. After the age band, every usable sample stays and weighs by how close its time of
    /// day is to the reference's (<see cref="ClockKernel.For"/>). Outliers are measured against the median under those
    /// weights (<see cref="PredictionOptions.TimeOfDayOutlierFactor"/>), so a long night stretch is not an outlier of the
    /// day's rhythm. For a day/night type <see cref="SampleSelection.Phase"/> is the phase of the reference when the weighting
    /// applies: it tells which part of the day the samples lean to, not a cut.
    /// </summary>
    public SampleSelection SelectByTimeOfDay(IEnumerable<TimedSample> candidates, DateTimeOffset reference)
    {
        var usable = candidates.Where(sample => sample.Length >= options.MinimumSampleLength).ToArray();
        var byBand = options.AgeBandNarrowing ? NarrowToBand(usable) : new SampleSelection(usable, null, null);
        if (byBand.Samples.Count == 0)
        {
            return byBand;
        }

        var clock = ClockKernel.For(reference, options.TimeOfDayBandwidth, byBand.Samples.Select(sample => sample.At).ToArray(), options.MinimumBucketSamples);
        var limit = WeightedStatistics.Quantile(byBand.Samples, 0.5, context.Now, options.RecencyHalfLife, clock) * options.TimeOfDayOutlierFactor;
        return byBand with
        {
            Samples = byBand.Samples.Where(sample => sample.Length <= limit).ToArray(),
            Phase = clock is null || !splitsDayAndNight ? null : DayPhases.Of(reference, context.LocalOffset, options),
            Clock = clock,
        };
    }

    private SampleSelection NarrowToBand(IReadOnlyList<TimedSample> samples)
    {
        var inBand = samples.Where(sample => AgeBands.At(context.BirthDate, context.LocalDateOf(sample.At)) == _currentBand).ToArray();
        return inBand.Length >= options.MinimumBucketSamples
            ? new SampleSelection(inBand, _currentBand, null)
            : new SampleSelection(samples, null, null);
    }

    private SampleSelection NarrowToPhase(SampleSelection selection, DateTimeOffset reference)
    {
        if (!splitsDayAndNight)
        {
            return selection;
        }

        // The phase of the reference instant: callers choose it (TypePredictor passes a daytime reference for the
        // awake window when the app is opened at night, so naps keep their own samples); durations and the bed
        // time keep the phase of the instant they describe (a night sleep is measured against nights).
        var phase = DayPhases.Of(reference, context.LocalOffset, options);
        var inPhase = selection.Samples.Where(sample => DayPhases.Of(sample.At, context.LocalOffset, options) == phase).ToArray();
        return inPhase.Length >= options.MinimumBucketSamples
            ? selection with { Samples = inPhase, Phase = phase }
            : selection;
    }

    private IReadOnlyList<TimedSample> RemoveOutliers(IReadOnlyList<TimedSample> samples)
    {
        if (samples.Count == 0)
        {
            return samples;
        }

        var limit = WeightedStatistics.PlainMedian(samples) * options.OutlierFactor;
        return samples.Where(sample => sample.Length <= limit).ToArray();
    }
}
