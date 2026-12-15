using Lotties.Domain.EventTypes;
using Lotties.Domain.Predictions;

namespace Lotties.Domain.Tests.Predictions;

public sealed class PredictionVerdictsTests
{
    private static readonly DateTimeOffset Anchor = new(2026, 1, 10, 10, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Earliest = Anchor.AddHours(3);
    private static readonly DateTimeOffset Latest = Anchor.AddHours(6);

    [Theory]
    [InlineData(180, 0)]
    [InlineData(270, 0)]
    [InlineData(360, 0)]
    [InlineData(420, 60)]
    [InlineData(120, -60)]
    public void WindowErrorIsZeroInsideAndSignedOutside(int actualMinutesAfterAnchor, double expectedError)
    {
        var error = PredictionVerdicts.WindowErrorMinutes(Earliest, Latest, Anchor.AddMinutes(actualMinutesAfterAnchor));

        Assert.Equal(expectedError, error);
    }

    [Theory]
    [InlineData(270, PredictionVerdict.Hit)]
    [InlineData(420, PredictionVerdict.Miss)]
    [InlineData(120, PredictionVerdict.Miss)]
    [InlineData(1080, PredictionVerdict.Miss)]
    [InlineData(1081, PredictionVerdict.NotScored)]
    public void JudgesAgainstTheWindow(int actualMinutesAfterAnchor, PredictionVerdict expected)
    {
        var verdict = PredictionVerdicts.Judge(Anchor, Earliest, Latest, Anchor.AddMinutes(actualMinutesAfterAnchor));

        Assert.Equal(expected, verdict);
    }

    [Fact]
    public void AShortWindowNeedsTheSlackBeforeAnEntryIsALoggingGap()
    {
        // Latest is 30 min after the anchor: three times that is 90 min, but a gap also needs to be 180 min past the window.
        var latest = Anchor.AddMinutes(30);

        Assert.Equal(PredictionVerdict.Miss, PredictionVerdicts.Judge(Anchor, Anchor.AddMinutes(20), latest, Anchor.AddMinutes(200)));
        Assert.Equal(PredictionVerdict.NotScored, PredictionVerdicts.Judge(Anchor, Anchor.AddMinutes(20), latest, Anchor.AddMinutes(211)));
    }

    [Theory]
    [InlineData(PredictionVerdict.Hit)]
    [InlineData(PredictionVerdict.Miss)]
    [InlineData(PredictionVerdict.NotScored)]
    public void LabelsRoundTrip(PredictionVerdict verdict) =>
        Assert.Equal(verdict, PredictionVerdicts.Parse(PredictionVerdicts.Label(verdict)));

    [Fact]
    public void ResolvingAnOutcomeWithAWindowStoresTheErrorAndTheVerdict()
    {
        var outcome = Outcome() with { EarliestNextStart = Earliest, LatestNextStart = Latest };

        var resolved = outcome.Resolve(Latest.AddMinutes(60));

        Assert.Equal(PredictionVerdict.Miss, resolved.Verdict);
        Assert.Equal(60, resolved.WindowErrorMinutes);
    }

    [Fact]
    public void ResolvingAnOutcomeWithoutAWindowLeavesItUnjudged()
    {
        var resolved = Outcome().Resolve(Latest);

        Assert.Null(resolved.Verdict);
        Assert.Null(resolved.WindowErrorMinutes);
        Assert.NotNull(resolved.ErrorMinutes);
    }

    private static PredictionOutcome Outcome() => new(
        Guid.NewGuid(), Guid.NewGuid(), BuiltInEventTypes.Diaper.Key, Anchor, Anchor, Anchor.AddHours(4), null, null, "test", 10, null, null);
}
