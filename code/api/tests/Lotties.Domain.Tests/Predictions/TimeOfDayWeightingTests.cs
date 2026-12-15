using Lotties.Domain.Predictions;
using static Lotties.Domain.Tests.Predictions.PredictionFixtures;

namespace Lotties.Domain.Tests.Predictions;

/// <summary>Heuristic v1.2 (docs/design/55-prediction-learning.md): time-of-day weighting and calibrated quantiles.</summary>
public sealed class TimeOfDayWeightingTests
{
    private static readonly DateTimeOffset Reference = new(2026, 1, 10, 18, 30, 0, TimeSpan.Zero);
    private static readonly TimeSpan TwoHours = TimeSpan.FromHours(2);

    /// <summary>Heuristic v1.1: the day/night cut and the lower-rank quantiles.</summary>
    private static readonly PredictionOptions Version11 = PredictionOptions.Default with
    {
        TimeOfDayBandwidth = TimeSpan.Zero,
        CalibratedQuantiles = false,
    };

    [Theory]
    [InlineData(0, 1.0)]
    [InlineData(120, 0.6065)]
    [InlineData(-120, 0.6065)]
    [InlineData(240, 0.1353)]
    public void ClockKernelWeight_DistanceInMinutes_IsGaussianOfBandwidths(int minutesAway, double expected)
    {
        var kernel = new ClockKernel(Reference, TwoHours);

        Assert.Equal(expected, kernel.Weight(Reference.AddMinutes(minutesAway)), 4);
    }

    [Fact]
    public void ClockKernelWeight_OtherDayAndAcrossMidnight_UsesTheClockDistanceOnly()
    {
        var lateEvening = new ClockKernel(new DateTimeOffset(2026, 1, 10, 23, 30, 0, TimeSpan.Zero), TwoHours);

        var sameClockDaysBefore = lateEvening.Weight(new DateTimeOffset(2026, 1, 3, 23, 30, 0, TimeSpan.Zero));
        var oneHourLaterAfterMidnight = lateEvening.Weight(new DateTimeOffset(2026, 1, 5, 0, 30, 0, TimeSpan.Zero));

        Assert.Equal(1.0, sameClockDaysBefore, 6);
        Assert.Equal(Math.Exp(-0.125), oneHourLaterAfterMidnight, 6);
    }

    [Fact]
    public void ClockKernelWeight_SameInstantInAnotherOffset_IsTheSame()
    {
        var kernel = new ClockKernel(Reference, TwoHours);
        var instant = Reference.AddDays(-2).AddMinutes(45);

        Assert.Equal(kernel.Weight(instant), kernel.Weight(instant.ToOffset(BrasiliaOffset)), 9);
    }

    [Fact]
    public void ClockKernelFor_EnoughSamplesNearTheTimeOfDay_KeepsTheBandwidth()
    {
        var instants = Enumerable.Range(1, 6).Select(day => Reference.AddDays(-day)).ToArray();

        var kernel = ClockKernel.For(Reference, TwoHours, instants, minimumCount: 5);

        Assert.Equal(TwoHours, kernel!.Value.Bandwidth);
    }

    [Fact]
    public void ClockKernelFor_FewSamplesNearTheTimeOfDay_DoublesTheBandwidthThenGivesUp()
    {
        // Four hours away: worth one sample at 30 minutes, three at 60 minutes.
        var instants = new[] { Reference.AddDays(-1), Reference.AddDays(-1).AddHours(4), Reference.AddDays(-2).AddHours(4), Reference.AddDays(-3).AddHours(4) };

        var doubled = ClockKernel.For(Reference, TimeSpan.FromHours(2), instants, minimumCount: 2);
        var none = ClockKernel.For(Reference, TimeSpan.FromMinutes(30), instants, minimumCount: 3);
        var off = ClockKernel.For(Reference, TimeSpan.Zero, instants, minimumCount: 1);

        Assert.Equal(TimeSpan.FromHours(4), doubled!.Value.Bandwidth);
        Assert.Null(none);
        Assert.Null(off);
    }

    [Theory]
    [InlineData(0.10, 10)]
    [InlineData(0.25, 10)]
    [InlineData(0.375, 15)]
    [InlineData(0.50, 20)]
    [InlineData(0.75, 30)]
    [InlineData(0.90, 30)]
    public void CalibratedQuantile_EqualWeights_PlacesSampleIAtIOverNPlusOne(double quantile, double expected)
    {
        (double, double)[] ordered = [(10, 1), (20, 1), (30, 1)];

        Assert.Equal(expected, WeightedStatistics.CalibratedQuantile(ordered, quantile), 6);
    }

    [Fact]
    public void CalibratedQuantile_UnequalWeights_UsesTheEffectiveSampleCount()
    {
        // Total 4, squares 10: effective count 1.6, positions 1/6.5 and 4/6.5.
        (double, double)[] ordered = [(10, 1), (20, 3)];

        Assert.Equal(17.5, WeightedStatistics.CalibratedQuantile(ordered, 0.5), 6);
    }

    [Fact]
    public void CalibratedQuantile_WindowOfFewSamples_IsWiderThanTheLowerRankQuantile()
    {
        var samples = new[] { 60, 90, 100, 110, 180 }
            .Select((minutes, index) => new TimedSample(TimeSpan.FromMinutes(minutes), Reference.AddHours(-index)))
            .ToArray();
        var halfLife = TimeSpan.FromDays(400);

        var lowerRank = WeightedStatistics.Quantile(samples, 0.75, Reference, halfLife) - WeightedStatistics.Quantile(samples, 0.25, Reference, halfLife);
        var calibrated = WeightedStatistics.CalibratedQuantile(samples, 0.75, Reference, halfLife) - WeightedStatistics.CalibratedQuantile(samples, 0.25, Reference, halfLife);

        Assert.Equal(TimeSpan.FromMinutes(20), lowerRank);
        Assert.True(calibrated > lowerRank);
    }

    [Fact]
    public void Predict_EveningFeedBeforeTheLongNightStretch_ExpectsTheNextFeedInTheMorning()
    {
        var lastFeed = new DateTimeOffset(2026, 1, 9, 18, 30, 0, BrasiliaOffset);
        var context = Context(lastFeed.AddMinutes(20));
        var events = DailyAt(Feeding, lastFeed, days: 14, [6.5, 9.5, 12.5, 15.5, 18.5]);

        var before = Assert.Single(PredictionEngine.Predict(events, context, Version11).Predictions);
        var after = Assert.Single(PredictionEngine.Predict(events, context, PredictionOptions.Default).Predictions);

        // v1.1 calls 18:30 day, where the 12 hour stretch is an outlier of the 3 hour rhythm.
        Assert.Equal(lastFeed.AddHours(3), before.NextStart.Expected);
        Assert.Equal(lastFeed.AddHours(12), after.NextStart.Expected);
        Assert.Equal(DayPhase.Day, after.Reason.Phase);
    }

    [Fact]
    public void Predict_MiddayFeedOfTheSameBaby_KeepsTheDayRhythm()
    {
        var lastFeed = new DateTimeOffset(2026, 1, 9, 12, 30, 0, BrasiliaOffset);
        var context = Context(lastFeed.AddMinutes(20));
        var events = DailyAt(Feeding, lastFeed, days: 14, [6.5, 9.5, 12.5, 15.5, 18.5]);

        var prediction = Assert.Single(PredictionEngine.Predict(events, context, PredictionOptions.Default).Predictions);

        Assert.Equal(lastFeed.AddHours(3), prediction.NextStart.Expected);
        Assert.Equal(lastFeed.AddHours(3), prediction.NextStart.Earliest);
        Assert.Equal(lastFeed.AddHours(3), prediction.NextStart.Latest);
    }

    [Fact]
    public void Predict_DiaperInTheEvening_IsWeightedByTimeOfDayToo()
    {
        // A diaper is not a day/night type in v1.1: every interval counts the same there.
        var lastDiaper = new DateTimeOffset(2026, 1, 9, 19, 0, 0, BrasiliaOffset);
        var context = Context(lastDiaper.AddMinutes(5));
        var events = DailyAt(Diaper, lastDiaper, days: 14, [7, 10, 13, 16, 19]);

        var before = Assert.Single(PredictionEngine.Predict(events, context, Version11).Predictions);
        var after = Assert.Single(PredictionEngine.Predict(events, context, PredictionOptions.Default).Predictions);

        Assert.Equal(lastDiaper.AddHours(3), before.NextStart.Expected);
        Assert.Equal(lastDiaper.AddHours(12), after.NextStart.Expected);
        Assert.Null(after.Reason.Phase);
    }

    [Fact]
    public void Predict_TooFewIntervalsForTheTimeOfDay_FallsBackToRecencyOnly()
    {
        var events = Every(TummyTime, TimeSpan.FromHours(4), TestClock.Now.AddHours(-13), TestClock.Now.AddHours(-1));

        var prediction = Assert.Single(Predict(events).Predictions);

        Assert.Equal(TestClock.Now.AddHours(3), prediction.NextStart.Expected);
        Assert.Null(prediction.Reason.Phase);
    }

    [Fact]
    public void Predict_TimePassedSinceTheAnchor_ReadsTheWindowFromTheGapsStillPossible()
    {
        // Gaps of 2, 3 and 4 hours, ten of each, the last event 3 hours and 10 minutes ago.
        var last = TestClock.Now.AddMinutes(-190);
        var events = GapsEndingAt(last, [2, 3, 4], rounds: 10);
        var atTheAnchor = Context(last);

        var first = Assert.Single(PredictionEngine.Predict(events, atTheAnchor, PredictionOptions.Default).Predictions);
        var later = Assert.Single(Predict(events).Predictions);
        var fixedWindow = Assert.Single(PredictionEngine.Predict(events, Context(), PredictionOptions.Default with { ConditionOnElapsed = false }).Predictions);

        Assert.Equal(last.AddHours(3), first.NextStart.Expected);
        Assert.Equal(last.AddHours(3), fixedWindow.NextStart.Expected);
        Assert.Equal(last.AddHours(4), later.NextStart.Earliest);
        Assert.Equal(last.AddHours(4), later.NextStart.Expected);
        Assert.Equal(last.AddHours(4), later.NextStart.Latest);
        // The reason still tells the rhythm, and the count every gap read.
        Assert.Equal(TimeSpan.FromHours(3), later.Reason.MedianGap);
        Assert.Equal(first.SampleCount, later.SampleCount);
    }

    [Fact]
    public void Predict_LaterThanNearlyEveryPastGap_KeepsTheWindowWhereItWas()
    {
        var last = TestClock.Now.AddHours(-5);
        var events = GapsEndingAt(last, [2, 3, 4], rounds: 10);

        var prediction = Assert.Single(Predict(events).Predictions);

        Assert.Equal(last.AddHours(3), prediction.NextStart.Expected);
        Assert.True(prediction.NextStart.Latest < TestClock.Now);
    }

    [Fact]
    public void Predict_ShuffledEvents_GivesTheSameWindow()
    {
        var history = RealisticHistory(TestClock.Now, BrasiliaOffset);

        var ordered = Predict(history).Predictions.Select(prediction => prediction.NextStart).ToArray();
        var shuffled = Predict(Shuffle(history, seed: 7)).Predictions.Select(prediction => prediction.NextStart).ToArray();

        Assert.Equal(ordered, shuffled);
    }

    /// <summary>Tummy times whose gaps cycle through <paramref name="hours"/>, the last one at <paramref name="last"/>.</summary>
    private static List<ObservedEvent> GapsEndingAt(DateTimeOffset last, int[] hours, int rounds)
    {
        var events = new List<ObservedEvent> { new(TummyTime, last, last) };
        var at = last;
        for (var index = 0; index < rounds * hours.Length; index++)
        {
            at = at.AddHours(-hours[index % hours.Length]);
            events.Add(new ObservedEvent(TummyTime, at, at));
        }

        return events;
    }

    /// <summary>Instant events at the given local hours of each of the <paramref name="days"/> days that end with <paramref name="last"/>.</summary>
    private static List<ObservedEvent> DailyAt(Lotties.Domain.EventTypes.EventTypeKey key, DateTimeOffset last, int days, double[] localHours)
    {
        var midnight = new DateTimeOffset(last.Date, last.Offset);
        return Enumerable.Range(0, days)
            .SelectMany(day => localHours.Select(hour => midnight.AddDays(-day).AddHours(hour)))
            .Where(start => start <= last)
            .Select(start => new ObservedEvent(key, start, start))
            .ToList();
    }
}
