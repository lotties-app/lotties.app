namespace Lotties.Domain.Predictions;

/// <summary>
/// Weighs a sample by how close its time of day is to a reference instant's (heuristic v1.2): a Gaussian of the distance
/// around the 24 hour clock, 1 at the same time of day and about 0.6 one <see cref="Bandwidth"/> away. A constant UTC
/// offset does not change a clock distance, so no local time is needed.
/// </summary>
internal readonly record struct ClockKernel(DateTimeOffset Reference, TimeSpan Bandwidth)
{
    private const double MinutesPerDay = 24 * 60;

    public double Weight(DateTimeOffset at)
    {
        var distance = Math.Abs((at.UtcDateTime.TimeOfDay - Reference.UtcDateTime.TimeOfDay).TotalMinutes);
        var around = Math.Min(distance, MinutesPerDay - distance) / Bandwidth.TotalMinutes;
        return Math.Exp(-0.5 * around * around);
    }

    /// <summary>Kish effective sample size under this kernel: how many equally weighted samples the given instants are worth.</summary>
    public double EffectiveCount(IEnumerable<DateTimeOffset> instants)
    {
        var sum = 0.0;
        var squares = 0.0;
        foreach (var at in instants)
        {
            var weight = Weight(at);
            sum += weight;
            squares += weight * weight;
        }

        return squares == 0 ? 0 : sum * sum / squares;
    }

    /// <summary>
    /// The kernel for <paramref name="reference"/> with <paramref name="bandwidth"/>, or twice that when the instants near
    /// that time of day are worth fewer than <paramref name="minimumCount"/> samples, or <c>null</c> (no time-of-day
    /// weighting) when they still are.
    /// </summary>
    public static ClockKernel? For(DateTimeOffset reference, TimeSpan bandwidth, IReadOnlyCollection<DateTimeOffset> instants, int minimumCount)
    {
        if (bandwidth <= TimeSpan.Zero)
        {
            return null;
        }

        foreach (var factor in new[] { 1, 2 })
        {
            var clock = new ClockKernel(reference, bandwidth * factor);
            if (clock.EffectiveCount(instants) >= minimumCount)
            {
                return clock;
            }
        }

        return null;
    }
}
