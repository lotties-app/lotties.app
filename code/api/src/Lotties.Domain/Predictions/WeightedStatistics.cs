namespace Lotties.Domain.Predictions;

/// <summary>Recency-weighted quantiles, plain medians and interpolated quantiles. Pure and order independent.</summary>
internal static class WeightedStatistics
{
    private const double Half = 0.5;
    private const double Median = 0.5;

    /// <summary>
    /// The smallest sample length whose cumulative recency weight reaches <paramref name="quantile"/> of the total.
    /// A sample <paramref name="halfLife"/> older than <paramref name="now"/> weighs half as much as a current one.
    /// </summary>
    /// <param name="clock">When given, a sample also weighs by how close its clock time is to the kernel's reference.</param>
    public static TimeSpan Quantile(IReadOnlyList<TimedSample> samples, double quantile, DateTimeOffset now, TimeSpan halfLife, ClockKernel? clock = null)
    {
        EnsureNotEmpty(samples);
        var ordered = samples.OrderBy(sample => sample.Length).ThenBy(sample => sample.At).ToArray();
        var cumulative = CumulativeWeights(ordered, now, halfLife, clock);
        var target = cumulative[^1] * quantile;
        var index = Array.FindIndex(cumulative, weight => weight >= target);
        return ordered[index < 0 ? ordered.Length - 1 : index].Length;
    }

    /// <summary>
    /// Heuristic v1.2: the weighted quantile a new sample is expected to fall under with probability
    /// <paramref name="quantile"/>. Sample <c>i</c> (ordered by value) sits at the cumulative weight up to it divided by the
    /// total weight times <c>1 + 1/n</c>, where <c>n</c> is the effective number of samples (with equal weights: <c>i/(n+1)</c>);
    /// values in between are interpolated and the ends are the smallest and the largest sample. Unlike
    /// <see cref="Quantile"/> it does not lean to the smaller side, and with few samples it reaches further out, so a
    /// 25th to 75th percentile window is not too narrow.
    /// </summary>
    /// <param name="ordered">Values with their weights, ordered by value.</param>
    public static double CalibratedQuantile(IReadOnlyList<(double Value, double Weight)> ordered, double quantile)
    {
        if (ordered.Count == 0)
        {
            throw new ArgumentException("At least one sample is required.", nameof(ordered));
        }

        var total = ordered.Sum(item => item.Weight);
        var squares = ordered.Sum(item => item.Weight * item.Weight);
        if (total <= 0 || squares <= 0)
        {
            return ordered[(ordered.Count - 1) / 2].Value;
        }

        var scale = total * (1 + (squares / (total * total)));
        var previousPosition = 0.0;
        var running = 0.0;
        for (var index = 0; index < ordered.Count; index++)
        {
            running += ordered[index].Weight;
            var position = running / scale;
            if (quantile <= position)
            {
                return index == 0 || position <= previousPosition
                    ? ordered[index].Value
                    : ordered[index - 1].Value + ((ordered[index].Value - ordered[index - 1].Value) * (quantile - previousPosition) / (position - previousPosition));
            }

            previousPosition = position;
        }

        return ordered[^1].Value;
    }

    /// <summary><see cref="CalibratedQuantile(IReadOnlyList{ValueTuple{double, double}}, double)"/> of sample lengths, weighted by recency and, when given, time of day.</summary>
    public static TimeSpan CalibratedQuantile(IReadOnlyList<TimedSample> samples, double quantile, DateTimeOffset now, TimeSpan halfLife, ClockKernel? clock = null)
    {
        EnsureNotEmpty(samples);
        var ordered = samples
            .OrderBy(sample => sample.Length)
            .ThenBy(sample => sample.At)
            .Select(sample => ((double)sample.Length.Ticks, RecencyWeight(sample.At, now, halfLife) * (clock?.Weight(sample.At) ?? 1)))
            .ToArray();
        return TimeSpan.FromTicks((long)Math.Round(CalibratedQuantile(ordered, quantile), MidpointRounding.AwayFromZero));
    }

    public static TimeSpan WeightedMedian(IReadOnlyList<TimedSample> samples, DateTimeOffset now, TimeSpan halfLife) =>
        Quantile(samples, Median, now, halfLife);

    /// <summary>
    /// Unweighted quantile with linear interpolation between the two closest ranks (the numpy default), used for
    /// clock times where recency weighting is not wanted.
    /// </summary>
    public static TimeSpan InterpolatedQuantile(IReadOnlyList<TimeSpan> values, double quantile)
    {
        if (values.Count == 0)
        {
            throw new ArgumentException("At least one value is required.", nameof(values));
        }

        var ordered = values.Order().ToArray();
        var position = quantile * (ordered.Length - 1);
        var lower = (int)Math.Floor(position);
        var upper = Math.Min(lower + 1, ordered.Length - 1);
        var fraction = position - lower;
        var ticks = ordered[lower].Ticks + ((ordered[upper].Ticks - ordered[lower].Ticks) * fraction);
        return TimeSpan.FromTicks((long)Math.Round(ticks, MidpointRounding.AwayFromZero));
    }

    /// <summary>Rounds to the whole minute, midpoint away from zero.</summary>
    public static TimeSpan RoundToMinute(TimeSpan value) =>
        TimeSpan.FromMinutes(Math.Round(value.TotalMinutes, MidpointRounding.AwayFromZero));

    /// <summary>The lower middle sample length, without weights.</summary>
    public static TimeSpan PlainMedian(IReadOnlyList<TimedSample> samples)
    {
        EnsureNotEmpty(samples);
        var ordered = samples.Select(sample => sample.Length).Order().ToArray();
        return ordered[(ordered.Length - 1) / 2];
    }

    public static double RecencyWeight(DateTimeOffset at, DateTimeOffset now, TimeSpan halfLife) =>
        Math.Pow(Half, Math.Max(0, (now - at).TotalDays) / halfLife.TotalDays);

    private static double[] CumulativeWeights(IReadOnlyList<TimedSample> ordered, DateTimeOffset now, TimeSpan halfLife, ClockKernel? clock)
    {
        var cumulative = new double[ordered.Count];
        var running = 0.0;
        for (var index = 0; index < ordered.Count; index++)
        {
            running += RecencyWeight(ordered[index].At, now, halfLife) * (clock?.Weight(ordered[index].At) ?? 1);
            cumulative[index] = running;
        }

        return cumulative;
    }

    private static void EnsureNotEmpty(IReadOnlyList<TimedSample> samples)
    {
        if (samples.Count == 0)
        {
            throw new ArgumentException("At least one sample is required.", nameof(samples));
        }
    }
}
