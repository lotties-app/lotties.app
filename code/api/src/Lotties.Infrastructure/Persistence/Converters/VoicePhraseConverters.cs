using System.Text.Json;
using System.Text.Json.Serialization;
using Lotties.Domain.VoicePhrases;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;

namespace Lotties.Infrastructure.Persistence.Converters;

/// <summary>
/// Storage forms of the voice phrases' values (docs/design/53-voice-synonym-catalog.md section 3.1): an entry's slots as a
/// JSON object (<c>{"content":null}</c>, nulls kept), the change action as its snake_case code, and the gate report and the
/// change snapshots as JSON objects without their unset members.
/// </summary>
internal static class VoicePhraseConverters
{
    private static readonly JsonSerializerOptions SlotsJson = new(JsonSerializerDefaults.Web);

    private static readonly JsonSerializerOptions DocumentJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static readonly ValueConverter<IReadOnlyDictionary<string, string?>, string> Slots =
        new(slots => JsonSerializer.Serialize(slots, SlotsJson), json => DeserializeSlots(json));

    public static readonly ValueComparer<IReadOnlyDictionary<string, string?>> SlotsComparer =
        new(
            (left, right) => SameSlots(left, right),
            slots => slots.OrderBy(slot => slot.Key, StringComparer.Ordinal).Aggregate(0, (hash, slot) => HashCode.Combine(hash, slot.Key, slot.Value)),
            slots => new Dictionary<string, string?>(slots, StringComparer.Ordinal));

    public static readonly ValueConverter<VoicePhraseAction, string> Action =
        new(action => VoicePhraseActions.ToCode(action), code => VoicePhraseActions.Parse(code));

    public static readonly ValueConverter<VoicePhrasePublishChecks, string> Checks =
        new(checks => JsonSerializer.Serialize(checks, DocumentJson), json => JsonSerializer.Deserialize<VoicePhrasePublishChecks>(json, DocumentJson) ?? VoicePhrasePublishChecks.None);

    public static readonly ValueComparer<VoicePhrasePublishChecks> ChecksComparer =
        new((left, right) => Serialized(left) == Serialized(right), checks => Serialized(checks).GetHashCode(StringComparison.Ordinal), checks => checks);

    /// <summary>A change's before or after (the column is null when there is none; EF never passes a null to the converter).</summary>
    public static readonly ValueConverter<VoicePhraseSnapshot?, string> Snapshot =
        new(snapshot => JsonSerializer.Serialize(snapshot, DocumentJson), json => JsonSerializer.Deserialize<VoicePhraseSnapshot>(json, DocumentJson));

    public static readonly ValueComparer<VoicePhraseSnapshot?> SnapshotComparer =
        new((left, right) => Serialized(left) == Serialized(right), snapshot => Serialized(snapshot).GetHashCode(StringComparison.Ordinal), snapshot => snapshot);

    private static IReadOnlyDictionary<string, string?> DeserializeSlots(string json) =>
        JsonSerializer.Deserialize<Dictionary<string, string?>>(json, SlotsJson) is { } slots
            ? new Dictionary<string, string?>(slots, StringComparer.Ordinal)
            : new Dictionary<string, string?>(StringComparer.Ordinal);

    private static bool SameSlots(IReadOnlyDictionary<string, string?>? left, IReadOnlyDictionary<string, string?>? right) =>
        ReferenceEquals(left, right)
        || (left is not null && right is not null && left.Count == right.Count && left.All(slot => right.TryGetValue(slot.Key, out var value) && value == slot.Value));

    private static string Serialized<T>(T? value) => value is null ? string.Empty : JsonSerializer.Serialize(value, DocumentJson);
}
