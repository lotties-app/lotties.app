using Lotties.Domain.Users;
using Lotties.Domain.VoicePhrases;
using Lotties.Infrastructure.Persistence.Converters;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Lotties.Infrastructure.Persistence.Configurations;

/// <remarks>
/// The voice phrases draft (docs/design/53-voice-synonym-catalog.md section 3.1; control plane, global, never baby data):
/// one row per entry, no user id. <c>phrase_key</c> is unique per language; <c>version</c> is an application-managed
/// concurrency token (the entry's ETag), as <c>board_items.version</c>.
/// </remarks>
internal sealed class VoicePhraseEntryConfiguration : IEntityTypeConfiguration<VoicePhraseEntry>
{
    public void Configure(EntityTypeBuilder<VoicePhraseEntry> builder)
    {
        builder.ToTable("voice_phrase_entries");
        builder.HasKey(entry => entry.Id);
        builder.Property(entry => entry.Id).ValueGeneratedNever();
        builder.Property(entry => entry.Language).HasMaxLength(VoicePhraseEntry.LanguageMaxLength).IsRequired();
        builder.Property(entry => entry.Phrase).HasMaxLength(VoicePhraseEntry.PhraseMaxLength).IsRequired();
        builder.Property(entry => entry.PhraseKey).HasMaxLength(VoicePhraseEntry.PhraseMaxLength).IsRequired();
        builder.Property(entry => entry.Intent).HasMaxLength(VoicePhraseEntry.IntentMaxLength).IsRequired();
        builder.Property(entry => entry.Slots)
            .HasConversion(VoicePhraseConverters.Slots, VoicePhraseConverters.SlotsComparer)
            .HasColumnType("jsonb")
            .IsRequired();
        builder.Property(entry => entry.Trusted).IsRequired();
        builder.Property(entry => entry.CreatedAt).IsRequired();
        builder.Property(entry => entry.UpdatedAt).IsRequired();
        builder.Property(entry => entry.Version).IsConcurrencyToken().IsRequired();
        builder.Ignore(entry => entry.Content);
        builder.Ignore(entry => entry.Item);
        builder.HasIndex(entry => new { entry.Language, entry.PhraseKey }).IsUnique();
    }
}

/// <remarks>
/// The published versions: append only, keyed by the version number (never generated: the next number is the current one
/// plus one, so two publishes racing for it cannot both be saved). <c>document</c> holds the exact bytes served.
/// </remarks>
internal sealed class VoicePhraseVersionConfiguration : IEntityTypeConfiguration<VoicePhraseVersion>
{
    public void Configure(EntityTypeBuilder<VoicePhraseVersion> builder)
    {
        builder.ToTable("voice_phrase_versions");
        builder.HasKey(version => version.Version);
        builder.Property(version => version.Version).ValueGeneratedNever();
        builder.Property(version => version.Schema).IsRequired();
        builder.Property(version => version.Document).IsRequired();
        builder.Property(version => version.Sha256).HasMaxLength(VoicePhraseVersion.Sha256Length).IsRequired();
        builder.Property(version => version.EntryCount).IsRequired();
        builder.Property(version => version.PublishedAt).IsRequired();
        builder.Property(version => version.RepublishedFrom);
        builder.Property(version => version.Checks)
            .HasConversion(VoicePhraseConverters.Checks, VoicePhraseConverters.ChecksComparer)
            .HasColumnType("jsonb")
            .IsRequired();
        builder.Ignore(version => version.ETag);
        builder.HasOne<User>().WithMany().HasForeignKey(version => version.PublishedByUserId).OnDelete(DeleteBehavior.Restrict);
    }
}

/// <remarks>The change log: append only, read newest first (the pattern of <c>board_item_events</c>).</remarks>
internal sealed class VoicePhraseChangeConfiguration : IEntityTypeConfiguration<VoicePhraseChange>
{
    public void Configure(EntityTypeBuilder<VoicePhraseChange> builder)
    {
        builder.ToTable("voice_phrase_changes");
        builder.HasKey(change => change.Id);
        builder.Property(change => change.Id).ValueGeneratedNever();
        builder.Property(change => change.At).IsRequired();
        builder.Property(change => change.Action).HasConversion(VoicePhraseConverters.Action).HasMaxLength(VoicePhraseActions.MaxLength).IsRequired();
        builder.Property(change => change.EntryId);
        builder.Property(change => change.Version);
        builder.Property(change => change.Before)
            .HasConversion(VoicePhraseConverters.Snapshot, VoicePhraseConverters.SnapshotComparer)
            .HasColumnType("jsonb");
        builder.Property(change => change.After)
            .HasConversion(VoicePhraseConverters.Snapshot, VoicePhraseConverters.SnapshotComparer)
            .HasColumnType("jsonb");
        builder.HasIndex(change => change.At);
        builder.HasOne<User>().WithMany().HasForeignKey(change => change.ActorUserId).OnDelete(DeleteBehavior.Restrict);
    }
}
