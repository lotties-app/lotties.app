using Lotties.Application.AgeNorms;
using Lotties.Domain.EventTypes;
using Lotties.Domain.Predictions;
using Microsoft.Extensions.Logging;

namespace Lotties.Application.Predictions;

/// <summary>
/// The one way the server runs the prediction engine for a baby's history: the registered prior providers, the age norms and,
/// behind <see cref="PredictionOptions.BlendingEnabled"/>, the accuracy adjustments. The predictions answer and the capture on a
/// logged entry (<see cref="PredictionCaptureService"/>) both use it, so the estimate recorded for accuracy is the estimate shown.
/// </summary>
internal sealed class PredictionComputation(
    IAgeNormsProvider ageNorms,
    IEnumerable<IPriorProvider> priorProviders,
    PredictionAccuracyAdjustmentService accuracyAdjustment,
    PredictionOptions options,
    ILogger logger)
{
    /// <summary>The predictions for <paramref name="history"/> at <paramref name="now"/> (its offset is the family's local offset).</summary>
    public async Task<PredictionSet> ComputeAsync(Guid babyId, PredictionHistory history, DateTimeOffset now, CancellationToken cancellationToken)
    {
        // The registered providers (today only CommunityStatic). PredictionEngine uses the age norms only when this chain is
        // empty: with a non-empty chain the published norms are not a cold-start fallback.
        IReadOnlyList<IPriorProvider> priors = [.. priorProviders];
        var adjustments = await AccuracyAdjustmentsAsync(babyId, history, cancellationToken);
        return PredictionEngine.Predict(history.Events, new PredictionContext(history.BirthDate, now), options, ageNorms.Norms, priors, adjustments);
    }

    /// <summary>
    /// Per-type accuracy adjustments from the stored outcomes: high MAE reduces trust in the prior, low MAE increases it.
    /// <c>null</c> unless both accuracy tracking and blending are on, or when none can be computed.
    /// </summary>
    private async Task<IReadOnlyDictionary<EventTypeKey, double>?> AccuracyAdjustmentsAsync(
        Guid babyId, PredictionHistory history, CancellationToken cancellationToken)
    {
        if (!options.AccuracyTrackingEnabled || !options.BlendingEnabled)
        {
            return null;
        }

        try
        {
            var adjustments = new Dictionary<EventTypeKey, double>();
            foreach (var typeKey in history.Events.Select(e => e.TypeKey).Distinct().ToList())
            {
                var adjustment = await accuracyAdjustment.GetAccuracyAdjustmentAsync(babyId, typeKey, ageBand: null, phase: null, cancellationToken);
                if (adjustment.HasValue)
                {
                    adjustments[typeKey] = adjustment.Value;
                }
            }

            return adjustments.Count > 0 ? adjustments : null;
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Failed to compute accuracy adjustments for baby {BabyId}; proceeding without", babyId);
            return null;
        }
    }
}
