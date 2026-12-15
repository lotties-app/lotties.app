using Lotties.Domain.EventTypes;

namespace Lotties.Domain.Predictions;

/// <summary>A prediction that was made and may later be compared against the actual next event of the same type.</summary>
/// <param name="BabyId">The baby this prediction belongs to.</param>
/// <param name="TypeKey">The event type predicted.</param>
/// <param name="PredictedAt">When (UTC) the prediction was computed.</param>
/// <param name="AnchorAt">The anchor instant (UTC) the prediction measured from.</param>
/// <param name="ExpectedNextStart">The median predicted next start (UTC).</param>
/// <param name="ActualNextStart">The actual next start (UTC), or <c>null</c> until resolved (and for an expired outcome).</param>
/// <param name="ErrorMinutes">Absolute error in minutes between expected and actual, or <c>null</c> until resolved (and for an expired outcome).</param>
/// <param name="EngineVersion">The prediction engine version that produced this outcome.</param>
/// <param name="SampleCount">Number of samples behind the prediction.</param>
/// <param name="AgeBand">The age band bucket at prediction time, if narrowed.</param>
/// <param name="Phase">The day/night phase bucket at prediction time, if narrowed.</param>
/// <param name="Expired">
/// Closed without a measurement (dropped past <see cref="PredictionOptions.MaxPendingOutcomes"/>): no longer pending, never
/// scored, so it never counts in an accuracy average.
/// </param>
/// <param name="Verdict">
/// Whether the prediction was right (<see cref="PredictionVerdicts.Judge"/>), set when it is resolved; <c>null</c> while
/// pending, for an expired outcome and for an outcome with no stored window.
/// </param>
/// <param name="EarliestNextStart">Start of the predicted window (UTC); <c>null</c> for rows recorded before windows were stored.</param>
/// <param name="LatestNextStart">End of the predicted window (UTC); <c>null</c> for rows recorded before windows were stored.</param>
/// <param name="WindowErrorMinutes">
/// Signed minutes from the window to the actual next start (<see cref="PredictionVerdicts.WindowErrorMinutes"/>): 0 inside,
/// negative before it, positive after it; <c>null</c> until resolved or with no stored window.
/// </param>
/// <param name="AmountLowMl">Lowest predicted bottle amount (ml) of a feeding outcome; <c>null</c> when none was predicted.</param>
/// <param name="AmountHighMl">Highest predicted bottle amount (ml) of a feeding outcome; <c>null</c> when none was predicted.</param>
/// <param name="ActualAmountMl">What the baby drank (ml) in the feed that resolved this outcome; <c>null</c> without a finished bottle amount.</param>
/// <param name="AmountErrorMl">Signed ml from the predicted range to the drunk amount (<see cref="PredictionVerdicts.AmountErrorMl"/>).</param>
/// <param name="AmountVerdict">Whether the amount was right (inside the range); independent of the time <see cref="Verdict"/>.</param>
internal sealed record PredictionOutcome(
    Guid Id,
    Guid BabyId,
    EventTypeKey TypeKey,
    DateTimeOffset PredictedAt,
    DateTimeOffset AnchorAt,
    DateTimeOffset ExpectedNextStart,
    DateTimeOffset? ActualNextStart,
    double? ErrorMinutes,
    string EngineVersion,
    int SampleCount,
    AgeBand? AgeBand,
    DayPhase? Phase,
    bool? IsRetrospective = null,
    bool? IsTopUp = null,
    bool Expired = false,
    PredictionVerdict? Verdict = null,
    DateTimeOffset? EarliestNextStart = null,
    DateTimeOffset? LatestNextStart = null,
    double? WindowErrorMinutes = null,
    double? AmountLowMl = null,
    double? AmountHighMl = null,
    double? ActualAmountMl = null,
    double? AmountErrorMl = null,
    PredictionVerdict? AmountVerdict = null)
{
    /// <summary>Neither resolved nor expired: still waiting for the next actual event.</summary>
    public bool IsPending => ActualNextStart is null && !Expired;

    /// <summary>Returns a copy of this outcome with the actual next start and absolute error populated, preserving the same Id.</summary>
    public PredictionOutcome Resolve(DateTimeOffset actualNextStart)
    {
        var error = Math.Abs((actualNextStart - ExpectedNextStart).TotalMinutes);
        return this with
        {
            ActualAmountMl = null,
            AmountErrorMl = null,
            AmountVerdict = null,
            ActualNextStart = actualNextStart,
            ErrorMinutes = error,
            Expired = false,
            Verdict = EarliestNextStart is { } earliest && LatestNextStart is { } latest
                ? PredictionVerdicts.Judge(AnchorAt, earliest, latest, actualNextStart)
                : null,
            WindowErrorMinutes = EarliestNextStart is { } from && LatestNextStart is { } to
                ? PredictionVerdicts.WindowErrorMinutes(from, to, actualNextStart)
                : null,
        };
    }

    /// <summary>
    /// Returns a copy resolved by an entry of the type that is not a start of the predicted thing (a sleep estimate met by a
    /// "woke up" or a night waking marker): the time is kept, nothing is judged and no error is measured.
    /// </summary>
    public PredictionOutcome ResolveNotScored(DateTimeOffset actualNextStart) =>
        Resolve(actualNextStart) with { ErrorMinutes = null, Verdict = PredictionVerdict.NotScored, WindowErrorMinutes = null };

    /// <summary>Returns a copy closed without a measurement (no actual time, no error), preserving the same Id.</summary>
    public PredictionOutcome Expire() => this with { ActualNextStart = null, ErrorMinutes = null, Expired = true, Verdict = null, WindowErrorMinutes = null, ActualAmountMl = null, AmountErrorMl = null, AmountVerdict = null };

    /// <summary>
    /// Returns a copy with what the baby drank in the feed that resolved this outcome, judged against the predicted range; the
    /// same outcome when no range was predicted.
    /// </summary>
    public PredictionOutcome WithActualAmount(double actualMl) =>
        AmountLowMl is { } low && AmountHighMl is { } high
            ? this with
            {
                ActualAmountMl = actualMl,
                AmountErrorMl = PredictionVerdicts.AmountErrorMl(low, high, actualMl),
                AmountVerdict = PredictionVerdicts.JudgeAmount(low, high, actualMl),
            }
            : this;

    /// <summary>Returns a copy with no drunk amount: the feed that resolved this outcome no longer has one (edited, reopened).</summary>
    public PredictionOutcome WithoutActualAmount() => this with { ActualAmountMl = null, AmountErrorMl = null, AmountVerdict = null };

    /// <summary>
    /// Whether an event of this type starting at <paramref name="eventStart"/> is a better actual next start for this outcome
    /// than the one it holds: the event comes after the anchor, and the outcome is pending or was resolved by a later event
    /// (events written out of order). The first event after the anchor, by event time, is the actual next start.
    /// </summary>
    public bool IsResolvableBy(DateTimeOffset eventStart) =>
        !Expired && eventStart > AnchorAt && (ActualNextStart is null || ActualNextStart.Value > eventStart);
}
