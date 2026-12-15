using Lotties.Application.AgeNorms;
using Lotties.Application.Notifications;
using Lotties.Domain.Babies;
using Lotties.Domain.Notifications;
using Lotties.Domain.Predictions;
using Microsoft.Extensions.Logging;

namespace Lotties.Application.Predictions;

/// <summary>
/// Records the baby's current predictions as pending outcomes when an entry is logged, so accuracy tracking does not depend on
/// someone opening the estimates in the app (docs/design/54-prediction-verdicts.md section 7): an entry from Alexa, a widget, a
/// shortcut or hands-free counts the same as one typed in the app.
/// </summary>
public interface IPredictionCaptureService
{
    /// <summary>
    /// Computes the predictions of <paramref name="babyId"/> now, as the predictions answer would for the family's time zone, and
    /// records them (once per type and anchor). The caller has entered the baby's store. It never throws: a failure is logged.
    /// </summary>
    Task CaptureAsync(Guid babyId, Guid writerUserId, CancellationToken cancellationToken = default);
}

/// <summary>
/// The engine reads day and night and the baby's age in local time, and a logged entry carries no time zone. The zone is the one
/// the writer saved in her notification settings, else the single zone the baby's family members (not her doctors) saved. With
/// none, or with members in different zones, nothing is recorded: an estimate computed in a guessed zone would not be the one
/// the app shows, and judging it would measure the wrong thing.
/// </summary>
internal sealed class PredictionCaptureService(
    IPredictionHistoryRepository history,
    IBabyRepository babies,
    IUserNotificationSettingsRepository notificationSettings,
    IAgeNormsProvider ageNorms,
    IEnumerable<IPriorProvider> priorProviders,
    PredictionAccuracyAdjustmentService accuracyAdjustment,
    IPredictionOutcomeResolutionService outcomes,
    PredictionOptions options,
    TimeProvider time,
    ILogger<PredictionCaptureService> logger) : IPredictionCaptureService
{
    public async Task CaptureAsync(Guid babyId, Guid writerUserId, CancellationToken cancellationToken = default)
    {
        if (!options.AccuracyTrackingEnabled)
        {
            return;
        }

        try
        {
            if (await LocalOffsetAsync(babyId, writerUserId, cancellationToken) is not { } offset)
            {
                logger.LogDebug("No single time zone known for baby {BabyId}; predictions not captured on this entry", babyId);
                return;
            }

            var now = time.GetUtcNow().ToOffset(offset);
            var stored = await history.LoadAsync(babyId, now - options.LookBack, cancellationToken);
            if (stored is null)
            {
                return;
            }

            var computation = new PredictionComputation(ageNorms, priorProviders, accuracyAdjustment, options, logger);
            var predictions = await computation.ComputeAsync(babyId, stored, now, cancellationToken);
            var feedingAmount = predictions.FeedingVolumes?.FirstOrDefault();
            foreach (var prediction in predictions.Predictions)
            {
                await outcomes.RecordPredictionAsync(
                    prediction, babyId, PredictionEngine.Version, feedingAmount: feedingAmount, cancellationToken: cancellationToken);
            }
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "Capturing predictions on a logged entry failed for baby {BabyId}", babyId);
        }
    }

    /// <summary>The family's UTC offset now: the writer's saved zone, else the only zone her family members saved; <c>null</c> otherwise.</summary>
    private async Task<TimeSpan?> LocalOffsetAsync(Guid babyId, Guid writerUserId, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        if (await ZoneOfAsync(writerUserId, cancellationToken) is { } own)
        {
            return own.OffsetAt(now);
        }

        var baby = await babies.FindAsync(babyId, cancellationToken);
        if (baby is null)
        {
            return null;
        }

        var zones = new HashSet<string>(StringComparer.Ordinal);
        foreach (var member in baby.Members.Where(member => member.Role != BabyRole.Doctor && member.UserId != writerUserId))
        {
            if (await ZoneOfAsync(member.UserId, cancellationToken) is { } zone)
            {
                zones.Add(zone.Value);
            }
        }

        return zones.Count == 1 ? NotificationTimeZone.From(zones.Single()).OffsetAt(now) : null;
    }

    private async Task<NotificationTimeZone?> ZoneOfAsync(Guid userId, CancellationToken cancellationToken)
    {
        var settings = await notificationSettings.FindAsync(userId, cancellationToken);
        return settings is not null && !string.IsNullOrEmpty(settings.TimeZone.Value) ? settings.TimeZone : null;
    }
}
