namespace Lotties.Domain.Predictions;

/// <summary>Whether a resolved prediction was right: the judgement stored with its outcome so accuracy can be learned from.</summary>
public enum PredictionVerdict
{
    /// <summary>The actual next start fell inside the predicted window (earliest to latest).</summary>
    Hit,

    /// <summary>The actual next start fell outside the predicted window.</summary>
    Miss,

    /// <summary>Measured but not judged: the gap to the next entry is so long that an entry was most likely never logged.</summary>
    NotScored,
}

/// <summary>
/// Pure judgement of a resolved prediction (docs/design/54-prediction-verdicts.md). A prediction is a window (earliest to latest
/// next start), not an instant: the entry inside the window is a hit with error 0; outside it the error is the distance in
/// minutes to the nearest bound, negative when the entry came before the window and positive when it came after (window
/// 13:00 to 16:00: an entry at 17:00 is +60, at 12:00 is -60). An entry later than <see cref="LoggingGapFactor"/> times the
/// longest predicted interval (anchor to latest) and more than <see cref="LoggingGapSlackMinutes"/> past it is a logging gap
/// (the same factor the engine uses to drop outlier samples): measured, not judged.
/// </summary>
public static class PredictionVerdicts
{
    public const double LoggingGapFactor = 3.0;
    public const double LoggingGapSlackMinutes = 180;

    /// <summary>The stored text of a verdict (<c>hit</c>, <c>miss</c>, <c>not_scored</c>).</summary>
    public static string Label(PredictionVerdict verdict) => verdict switch
    {
        PredictionVerdict.Hit => "hit",
        PredictionVerdict.Miss => "miss",
        _ => "not_scored",
    };

    /// <summary>Reads a stored verdict; <c>null</c> for no text or an unknown one.</summary>
    public static PredictionVerdict? Parse(string? label) => label switch
    {
        "hit" => PredictionVerdict.Hit,
        "miss" => PredictionVerdict.Miss,
        "not_scored" => PredictionVerdict.NotScored,
        _ => null,
    };

    /// <summary>Signed minutes from the window to the actual next start: 0 inside, negative before the earliest, positive after the latest.</summary>
    public static double WindowErrorMinutes(DateTimeOffset earliest, DateTimeOffset latest, DateTimeOffset actualNextStart) =>
        actualNextStart < earliest ? (actualNextStart - earliest).TotalMinutes
        : actualNextStart > latest ? (actualNextStart - latest).TotalMinutes
        : 0;

    /// <summary>
    /// Signed millilitres from the predicted amount range to what the baby drank: 0 inside, negative below the lowest, positive
    /// above the highest (range 60 to 90 ml: a 45 ml bottle is -15).
    /// </summary>
    public static double AmountErrorMl(double lowestMl, double highestMl, double actualMl) =>
        actualMl < lowestMl ? actualMl - lowestMl
        : actualMl > highestMl ? actualMl - highestMl
        : 0;

    /// <summary>Judges the drunk amount against the predicted range: a hit inside it, a miss outside.</summary>
    public static PredictionVerdict JudgeAmount(double lowestMl, double highestMl, double actualMl) =>
        AmountErrorMl(lowestMl, highestMl, actualMl) == 0 ? PredictionVerdict.Hit : PredictionVerdict.Miss;

    /// <summary>Judges a prediction anchored at <paramref name="anchorAt"/> with the given window against the actual next start.</summary>
    public static PredictionVerdict Judge(DateTimeOffset anchorAt, DateTimeOffset earliest, DateTimeOffset latest, DateTimeOffset actualNextStart)
    {
        var longest = (latest - anchorAt).TotalMinutes;
        var actual = (actualNextStart - anchorAt).TotalMinutes;
        if (actual > longest * LoggingGapFactor && actual > longest + LoggingGapSlackMinutes)
        {
            return PredictionVerdict.NotScored;
        }

        return WindowErrorMinutes(earliest, latest, actualNextStart) == 0 ? PredictionVerdict.Hit : PredictionVerdict.Miss;
    }
}
