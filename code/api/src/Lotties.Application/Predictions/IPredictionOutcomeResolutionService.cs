using Lotties.Domain.EventTypes;
using Lotties.Domain.Predictions;

namespace Lotties.Application.Predictions;

/// <summary>Records and resolves prediction outcomes for accuracy tracking and user feedback.</summary>
public interface IPredictionOutcomeResolutionService
{
    /// <summary>
    /// Records a prediction as a pending outcome for later resolution against the actual next event.
    /// When <paramref name="createdAt"/> is provided, the outcome is flagged as retrospective if the event
    /// was logged significantly after its own start time (see <see cref="FeedingPatternAnalyzer.IsRetrospectiveEntry"/>).
    /// <paramref name="feedingAmount"/> is the bottle amount range predicted with a feeding prediction, kept to be judged too.
    /// </summary>
    Task RecordPredictionAsync(
        Prediction prediction,
        Guid babyId,
        string engineVersion,
        DateTimeOffset? createdAt = null,
        FeedingVolumePrediction? feedingAmount = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Records user feedback on whether a prediction was accurate. <paramref name="predictionId"/> is <c>typeKey:instant</c>,
    /// the instant an ISO 8601 UTC date and time (the expected next start the web shows) or, the older form, UTC ticks.
    /// </summary>
    Task RecordFeedbackAsync(Guid babyId, string predictionId, bool accurate, CancellationToken cancellationToken = default);

    /// <summary>
    /// Resolves, when an event of a type is written, every outcome of that baby and type the event is the actual next start
    /// of: anchored before the event, and pending or resolved by a later event (the first event after the anchor by event
    /// time wins, whatever the order of arrival). Computes the error between predicted and actual start times. Called from
    /// the event ingestion path so predictions learn from real logged events without manual feedback.
    /// <paramref name="actualAmountMl"/> is what the baby drank in that event (a finished bottle): it is stored and judged on the
    /// outcomes this event is the actual next start of, also when the amount arrives or changes after the start was recorded.
    /// <paramref name="startsTheNextOne"/> is false for an entry of the type that is not a start of the predicted thing (a sleep
    /// "woke up" or night waking marker): the outcome is closed as <c>not_scored</c>, with no error.
    /// </summary>
    Task ResolvePendingAsync(
        Guid babyId, EventTypeKey typeKey, DateTimeOffset actualNextStart, double? actualAmountMl = null, bool startsTheNextOne = true, CancellationToken cancellationToken = default);

    /// <summary>
    /// Removes any resolved prediction outcome anchored at <paramref name="oldAnchorAt"/> for the given baby and event
    /// type. Called before <see cref="ResolvePendingAsync"/> when a parent retrospectively corrects an event's start
    /// time so the stale outcome (scored against the wrong timestamp) does not pollute accuracy metrics.
    /// </summary>
    Task InvalidateStaleOutcomeAsync(Guid babyId, EventTypeKey typeKey, DateTimeOffset oldAnchorAt, CancellationToken cancellationToken = default);
}