using Lotties.Application.Babies;
using Lotties.Application.Events;
using Lotties.Application.EventTypes;
using Lotties.Application.Measurements;
using Lotties.Application.Medications;
using Lotties.Application.SilentPush;
using Lotties.Application.Users;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Lotties.Application;

public static class ApplicationServiceCollectionExtensions
{
    /// <summary>
    /// Registers the application services and <see cref="TimeProvider.System"/>. The host must register
    /// <see cref="ICurrentUser"/> and the Domain repositories.
    /// </summary>
    public static IServiceCollection AddApplication(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddSingleton(TimeProvider.System);
        services.AddScoped<IUserProvisioningService, UserProvisioningService>();
        services.AddScoped<OwnDatabaseWiper>();
        services.AddScoped<IAccountDeletionService, AccountDeletionService>();
        services.AddScoped<IUserProfileService, UserProfileService>();
        services.AddScoped<IBabyAccessService, BabyAccessService>();
        services.AddScoped<IEventService, EventService>();
        services.AddSilentPushApplication();
        services.AddScoped<IBabyService, BabyService>();
        services.AddScoped<IMemberService, MemberService>();
        services.AddScoped<IInviteService, InviteService>();
        services.AddScoped<IEventTypeService, EventTypeService>();
        services.AddScoped<IMedicationService, MedicationService>();
        services.AddScoped<IMeasurementService, MeasurementService>();
        services.AddScoped<Catalog.ICatalogService, Catalog.CatalogService>();
        services.AddScoped<Prescriptions.IPrescriptionService, Prescriptions.PrescriptionService>();
        services.AddScoped<Formulas.IFormulaService, Formulas.FormulaService>();
        services.AddScoped<Appointments.IAppointmentService, Appointments.AppointmentService>();
        services.AddScoped<CareProviders.ICareProviderService, CareProviders.CareProviderService>();
        services.AddScoped<AddressLookup.IAddressLookupService, AddressLookup.AddressLookupService>();
        services.AddScoped<Vaccinations.IVaccinationService, Vaccinations.VaccinationService>();
        services.TryAddSingleton<Vaccinations.IVaccineScheduleProvider, Vaccinations.EmbeddedVaccineScheduleProvider>();
        services.TryAddSingleton<AgeNorms.IAgeNormsProvider, AgeNorms.EmbeddedAgeNormsProvider>();
        services.TryAddSingleton<CommunityInsights.ICommunityStatisticsCatalogProvider, CommunityInsights.EmbeddedCommunityStatisticsCatalogProvider>();
        services.AddScoped<Professionals.IPersonDirectory, Professionals.PersonDirectory>();
        services.AddScoped<Professionals.IProfessionalProfileService, Professionals.ProfessionalProfileService>();
        services.AddScoped<Notes.INoteService, Notes.NoteService>();
        services.AddScoped<Proposals.IPrescriptionProposalService, Proposals.PrescriptionProposalService>();
        services.AddScoped<AccessLogs.IAccessLogService, AccessLogs.AccessLogService>();
        services.AddScoped<Prescriptions.IMedicationStatusService, Prescriptions.MedicationStatusService>();
        services.AddScoped<Imports.INapperImportService, Imports.NapperImportService>();
        services.AddScoped<Backups.IBackupExportService, Backups.BackupExportService>();
        services.AddScoped<Backups.BackupApplier>();
        services.AddScoped<Backups.IBackupImportService, Backups.BackupImportService>();
        services.TryAddSingleton(sp => sp.GetRequiredService<Microsoft.Extensions.Options.IOptions<Lotties.Domain.Predictions.PredictionOptions>>().Value);
        services.AddScoped<Lotties.Domain.Predictions.IPriorProvider, Predictions.CommunityStaticPriorProvider>();
        services.AddScoped<Predictions.IPredictionOutcomeResolutionService, Predictions.PredictionOutcomeResolutionService>();
        services.TryAddSingleton<Predictions.IPredictionOutcomeRecorder, Predictions.PredictionOutcomeRecorder>();
        services.AddScoped<Predictions.PredictionAccuracyAdjustmentService>();
        services.AddScoped<Predictions.IPredictionService, Predictions.PredictionService>();
        services.AddScoped<Predictions.IPredictionCaptureService, Predictions.PredictionCaptureService>();
        services.AddScoped<Rhythm.IRhythmService, Rhythm.RhythmService>();
        services.AddScoped<CommunityInsights.ICommunityConsentService, CommunityInsights.CommunityConsentService>();
        services.AddScoped<CommunityInsights.ICommunityStatisticsService, CommunityInsights.CommunityStatisticsService>();
        services.AddScoped<CommunityInsights.CommunityObservationLoader>();
        services.AddScoped<CommunityInsights.CommunityAggregationRunner>();
        services.AddScoped<Clinical.DailyObservationReader>();
        services.AddScoped<Clinical.VaccineOverviewReader>();
        services.AddScoped<Clinical.IClinicalSummaryService, Clinical.ClinicalSummaryService>();
        services.AddScoped<Clinical.ITimelineService, Clinical.TimelineService>();
        services.AddScoped<Clinical.IDoctorPatientsService, Clinical.DoctorPatientsService>();
        services.AddScoped<Assistants.AssistantSubjects>();
        services.AddScoped<Assistants.AssistantForecasts>();
        services.AddScoped<Assistants.AssistantCryReasons>();
        services.AddScoped<Assistants.IAssistantService, Assistants.AssistantService>();
        services.AddScoped<Assistants.IAssistantSettingsService, Assistants.AssistantSettingsService>();
        services.AddScoped<Units.IUnitSettingsService, Units.UnitSettingsService>();
        services.AddScoped<FeedingPreferences.IFeedingSettingsService, FeedingPreferences.FeedingSettingsService>();
        services.AddScoped<Rest.IRestSettingsService, Rest.RestSettingsService>();
        services.AddScoped<Rest.IRestEstimateService, Rest.RestEstimateService>();
        services.AddScoped<Rest.IRestHistoryService, Rest.RestHistoryService>();
        services.AddScoped<Rest.RestEventReader>();
        services.AddScoped<Consents.IConsentService, Consents.ConsentService>();
        services.AddScoped<Stores.IDataStoreService, Stores.DataStoreService>();
        services.AddScoped<Stores.DataStoreMoves>();
        services.AddScoped<Stores.IDataStoreMoveRunner, Stores.DataStoreMoveRunner>();
        services.AddScoped<Units.IUnitPreferences, Units.UnitPreferences>();
        services.AddScoped<Board.IBoardService, Board.BoardService>();
        services.AddScoped<Board.IBoardApiKeyService, Board.BoardApiKeyService>();
        services.AddScoped<Users.ActingUserOverride>();
        services.AddScoped<Demo.IDemoService, Demo.DemoService>();
        services.AddScoped<Demo.IDemoCleanup, Demo.DemoCleanup>();
        services.TryAddSingleton<VoicePhrases.IVoicePhraseRulesProvider, VoicePhrases.EmbeddedVoicePhraseRulesProvider>();
        services.AddScoped<VoicePhrases.IVoicePhraseFeed, VoicePhrases.VoicePhraseFeed>();
        services.AddScoped<VoicePhrases.IVoicePhraseAdminService, VoicePhrases.VoicePhraseAdminService>();
        return services;
    }
}
