using Lotties.Domain.Exceptions;
using Lotties.Domain.VoicePhrases;
using Lotties.Infrastructure.Persistence.Errors;
using Microsoft.EntityFrameworkCore;

namespace Lotties.Infrastructure.Persistence.Repositories;

/// <remarks>
/// The voice phrases tables of the Lotties database (docs/design/53-voice-synonym-catalog.md section 3.1; control plane).
/// A lost optimistic concurrency race on an entry, the same phrase key saved twice, or two publishes of one version number
/// become <see cref="ConcurrentModificationException"/>: nothing was saved and a retry sees the winner. Names come from the
/// users table (left join): none once the account is deleted.
/// </remarks>
internal sealed class EfVoicePhraseRepository(LottiesDbContext context, UniqueViolations uniqueViolations) : IVoicePhraseRepository
{
    private const string Resource = "voice phrases";

    public async Task<IReadOnlyList<VoicePhraseEntry>> ListEntriesAsync(CancellationToken cancellationToken = default) =>
        await context.VoicePhraseEntries.AsNoTracking().ToListAsync(cancellationToken);

    public Task<VoicePhraseEntry?> FindEntryAsync(Guid id, CancellationToken cancellationToken = default) =>
        context.VoicePhraseEntries.FirstOrDefaultAsync(entry => entry.Id == id, cancellationToken);

    public void AddEntry(VoicePhraseEntry entry)
    {
        ArgumentNullException.ThrowIfNull(entry);
        context.VoicePhraseEntries.Add(entry);
    }

    public void RemoveEntry(VoicePhraseEntry entry)
    {
        ArgumentNullException.ThrowIfNull(entry);
        context.VoicePhraseEntries.Remove(entry);
    }

    public Task<VoicePhraseVersion?> FindCurrentVersionAsync(CancellationToken cancellationToken = default) =>
        context.VoicePhraseVersions.AsNoTracking().OrderByDescending(version => version.Version).FirstOrDefaultAsync(cancellationToken);

    public Task<VoicePhraseVersion?> FindVersionAsync(int version, CancellationToken cancellationToken = default) =>
        context.VoicePhraseVersions.AsNoTracking().FirstOrDefaultAsync(row => row.Version == version, cancellationToken);

    public async Task<IReadOnlyList<VoicePhraseVersionSummary>> ListVersionsAsync(CancellationToken cancellationToken = default) =>
        await (from version in context.VoicePhraseVersions.AsNoTracking()
               join user in context.Users.AsNoTracking() on version.PublishedByUserId equals user.Id into publishers
               from publisher in publishers.DefaultIfEmpty()
               orderby version.Version descending
               select new VoicePhraseVersionSummary(
                   version.Version,
                   version.Schema,
                   version.Sha256,
                   version.EntryCount,
                   version.PublishedAt,
                   version.PublishedByUserId,
                   publisher == null ? null : publisher.DisplayName,
                   version.RepublishedFrom))
            .ToListAsync(cancellationToken);

    public void AddVersion(VoicePhraseVersion version)
    {
        ArgumentNullException.ThrowIfNull(version);
        context.VoicePhraseVersions.Add(version);
    }

    public void AddChange(VoicePhraseChange change)
    {
        ArgumentNullException.ThrowIfNull(change);
        context.VoicePhraseChanges.Add(change);
    }

    public async Task<IReadOnlyList<VoicePhraseChangeSummary>> ListChangesAsync(int limit, DateTimeOffset? before, CancellationToken cancellationToken = default)
    {
        var changes = context.VoicePhraseChanges.AsNoTracking();
        if (before is { } cursor)
        {
            changes = changes.Where(change => change.At < cursor);
        }

        return await (from change in changes
                      join user in context.Users.AsNoTracking() on change.ActorUserId equals user.Id into actors
                      from actor in actors.DefaultIfEmpty()
                      orderby change.At descending, change.Id descending
                      select new VoicePhraseChangeSummary(change, actor == null ? null : actor.DisplayName))
            .Take(limit)
            .ToListAsync(cancellationToken);
    }

    public async Task ReplaceEntriesAsync(IReadOnlyList<VoicePhraseEntry> entries, VoicePhraseChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(entries);
        ArgumentNullException.ThrowIfNull(change);
        await using var transaction = await context.Database.BeginTransactionAsync(cancellationToken);
        try
        {
            await context.VoicePhraseEntries.ExecuteDeleteAsync(cancellationToken);
            context.VoicePhraseEntries.AddRange(entries);
            context.VoicePhraseChanges.Add(change);
            await SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }
        catch
        {
            await transaction.RollbackAsync(CancellationToken.None);
            context.ChangeTracker.Clear();
            throw;
        }
    }

    public async Task SaveChangesAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            await context.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException exception)
        {
            throw new ConcurrentModificationException(Resource, exception);
        }
        catch (DbUpdateException exception) when (uniqueViolations.IsUniqueViolation(exception))
        {
            throw new ConcurrentModificationException(Resource, exception);
        }
    }
}
