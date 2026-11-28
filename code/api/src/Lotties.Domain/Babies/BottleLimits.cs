using Lotties.Domain.Exceptions;

namespace Lotties.Domain.Babies;

/// <summary>
/// How long a running bottle of one baby may still be used, as the family set it (docs/design/50-bottle-limit.md): minutes
/// after the feeding started for formula, minutes after the baby finished for breast milk. <c>null</c> = the default
/// (<see cref="DefaultFormulaMinutes"/>, <see cref="DefaultBreastMilkMinutes"/>, from CDC guidance), which only the
/// clients apply. Facts the family chose, never advice; the server stores and serves them, nothing else.
/// </summary>
public sealed record BottleLimits
{
    public const int MinMinutes = 30;
    public const int MaxMinutes = 240;
    public const int DefaultFormulaMinutes = 60;
    public const int DefaultBreastMilkMinutes = 120;
    public const string FormulaField = "formulaLimitMinutes";
    public const string BreastMilkField = "breastMilkLimitMinutes";

    private BottleLimits(int? formulaMinutes, int? breastMilkMinutes)
    {
        FormulaMinutes = formulaMinutes;
        BreastMilkMinutes = breastMilkMinutes;
    }

    /// <summary>Nothing set: the clients use the defaults.</summary>
    public static BottleLimits Default { get; } = new(null, null);

    /// <summary>Minutes after the start of a formula bottle; <c>null</c> = default.</summary>
    public int? FormulaMinutes { get; }

    /// <summary>Minutes after the baby finished a breast milk bottle; <c>null</c> = default.</summary>
    public int? BreastMilkMinutes { get; }

    /// <summary>Validates; throws <see cref="DomainValidationException"/> naming the field.</summary>
    public static BottleLimits Create(int? formulaMinutes, int? breastMilkMinutes) =>
        new(EnsureMinutes(formulaMinutes, FormulaField), EnsureMinutes(breastMilkMinutes, BreastMilkField));

    /// <summary>
    /// <paramref name="minutes"/> when it is <c>null</c> or between <see cref="MinMinutes"/> and <see cref="MaxMinutes"/>;
    /// else a <see cref="DomainValidationException"/> on <paramref name="field"/>. Also the rule of a formula's label value.
    /// </summary>
    public static int? EnsureMinutes(int? minutes, string field)
    {
        if (minutes is < MinMinutes or > MaxMinutes)
        {
            throw new DomainValidationException(field, $"{field} must be between {MinMinutes} and {MaxMinutes} minutes.");
        }

        return minutes;
    }
}
