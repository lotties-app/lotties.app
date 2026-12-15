namespace Lotties.Infrastructure.Persistence.Entities;

/// <summary>Persistence entity for prediction accuracy tracking outcomes.</summary>
public sealed class PredictionOutcomeEntity
{
    public Guid Id { get; set; }

    public Guid BabyId { get; set; }

    public string TypeKey { get; set; } = string.Empty;

    public DateTimeOffset PredictedAt { get; set; }

    public DateTimeOffset AnchorAt { get; set; }

    public DateTimeOffset ExpectedNextStart { get; set; }

    public DateTimeOffset? ActualNextStart { get; set; }

    public double? ErrorMinutes { get; set; }

    public string EngineVersion { get; set; } = string.Empty;

    public int SampleCount { get; set; }

    public string? AgeBand { get; set; }

    public string? Phase { get; set; }

    public bool Resolved { get; set; }

    /// <summary>Whether the event that resolved this outcome was logged retrospectively (null = unknown).</summary>
    public bool? IsRetrospective { get; set; }

    /// <summary>Whether the resolving event was a top-up feed following closely after another (null = unknown).</summary>
    public bool? IsTopUp { get; set; }

    /// <summary>Whether the prediction was right: <c>hit</c>, <c>miss</c> or <c>not_scored</c> (null = not judged).</summary>
    public string? Verdict { get; set; }

    /// <summary>Start of the predicted window (null = recorded before windows were stored).</summary>
    public DateTimeOffset? EarliestNextStart { get; set; }

    /// <summary>End of the predicted window (null = recorded before windows were stored).</summary>
    public DateTimeOffset? LatestNextStart { get; set; }

    /// <summary>Signed minutes from the window to the actual next start: 0 inside, negative before, positive after (null = not measured).</summary>
    public double? WindowErrorMinutes { get; set; }

    /// <summary>Lowest predicted bottle amount in ml (feeding only; null = none predicted).</summary>
    public double? AmountLowMl { get; set; }

    /// <summary>Highest predicted bottle amount in ml (feeding only; null = none predicted).</summary>
    public double? AmountHighMl { get; set; }

    /// <summary>What the baby drank (ml) in the feed that resolved this outcome (null = no finished bottle amount).</summary>
    public double? ActualAmountMl { get; set; }

    /// <summary>Signed ml from the predicted range to the drunk amount: 0 inside, negative below, positive above.</summary>
    public double? AmountErrorMl { get; set; }

    /// <summary>Whether the amount was right: <c>hit</c> or <c>miss</c> (null = not judged).</summary>
    public string? AmountVerdict { get; set; }
}